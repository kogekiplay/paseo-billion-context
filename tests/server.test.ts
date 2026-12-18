import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import contribute from "../index.server.ts";
import { DEFAULT_SETTINGS, settingsSchema, type Settings } from "../shared/settings.ts";
import { statusRpc } from "../shared/contracts.ts";
import { enabledFor, inject, overrideField, providers } from "../server/providers.ts";
import { readMetrics } from "../server/metrics.ts";

function request(fields: Partial<PluginSessionOpenRequest> = {}) {
  return {
    provider: "antigravity", agentId: "a", workspaceId: "wks_a", cwd: "/sample",
    reason: "create", purpose: "interactive", title: null, background: false,
    metadata: {}, labels: {}, tools: [], env: {}, mcpServers: {}, ...fields,
  } as PluginSessionOpenRequest;
}
const adapter = providers.get("antigravity")!;

test("validates host settings, model budgets and origin boundaries", () => {
  assert.deepEqual(settingsSchema.parse({}), DEFAULT_SETTINGS);
  for (const invalid of [
    { port: 1 }, { port: 65536 }, { port: 1024.1 }, { binary: "bili start" }, { binary: "./local" },
    { target: "http://example.org" }, { target: "https://example.org:0" }, { target: "https://example.org/path" },
    { target: "https://user@example.org" }, { externalUrl: "http://localhost.example.org" },
    { externalUrl: "http://127.0.0.1:0" }, { externalUrl: "http://127.0.0.1?x=1" },
    { upstreamMode: "manual" }, { upstreamProxy: "http://user@proxy.example.org" },
    { modelWindows: "{" }, { modelWindows: "[]" }, { modelMaxOutputs: '{"x":1.5}' },
    { modelWindows: '{"x":0}' }, { modelWindows: '{"a":"1"}' },
  ]) assert.equal(settingsSchema.safeParse(invalid).success, false);
  const valid = settingsSchema.parse({
    upstreamMode: "manual", upstreamProxy: "https://proxy.example.org:3128/",
    externalUrl: "http://[::1]:8787", modelWindows: '{"gemini-4-test":1048576}', port: 1024,
  });
  assert.equal(valid.port, 1024);
});

test("session overrides outrank workspace defaults but never the global or history gate", () => {
  const onlyB = { ...DEFAULT_SETTINGS, workspaces: "wks_b, /demo\n/foo" };
  const yes = request({ metadata: { [overrideField]: true } });
  const no = request({ metadata: { [overrideField]: false } });
  assert.ok(enabledFor(yes, onlyB));
  assert.ok(!enabledFor(no, DEFAULT_SETTINGS));
  assert.ok(!enabledFor(yes, { ...onlyB, enabled: false }));
  assert.ok(!enabledFor({ ...yes, purpose: "history" }, onlyB));
  assert.ok(!enabledFor(request(), onlyB));
  assert.ok(enabledFor(request({ cwd: "/foo", workspaceId: null }), onlyB));
  assert.ok(enabledFor(request({ workspaceId: "wks_b" }), onlyB));
  assert.ok(!enabledFor(request({ cwd: "/foobar" }), onlyB));
});

test("injects the rewrite without touching command, wrap, tools, or provider secrets", () => {
  const original = request({ wrap: ["/wrapper"], env: { OTHER: "safe", NO_PROXY: "a,c", no_proxy: "d" } });
  const result = inject(original, adapter, "http://localhost:8787", DEFAULT_SETTINGS,
    { NO_PROXY: " a, b", no_proxy: "zone", PRIVATE: "hidden" }, { NO_PROXY: "host", no_proxy: "localhost" });
  const bypass = "host,localhost,a,b,zone,c,d,127.0.0.1,::1";
  assert.deepEqual(result, { ...original, env: {
    OTHER: "safe", NO_PROXY: bypass, no_proxy: bypass,
    CLOUD_CODE_URL: "http://localhost:8787/bili/https://daily-cloudcode-pa.googleapis.com",
  } });
  assert.equal(original.env.NO_PROXY, "a,c");
  assert.equal(original.env.CLOUD_CODE_URL, undefined);
});

test("ACP conversation identity uses plugin persistence or the older provider handle", () => {
  const handle = 'plugin:{"version":1,"data":{"conversationId":"legacy"}}';
  assert.equal(adapter.conversationId({ sessionId: handle }), "legacy");
  assert.equal(adapter.conversationId({ sessionId: handle, metadata: {
    pluginProviderPersistence: { data: { sessionId: "new" } },
  } }), "new");
  for (const sessionId of ["plugin:{", "unrelated", null]) {
    assert.equal(adapter.conversationId({ sessionId }), undefined);
  }
});

async function fixture(t: TestContext) {
  const queries: string[] = [];
  let healthy = true;
  const server = createServer((req, res) => {
    queries.push(req.url!);
    const endpoint = req.url?.split("?")[0].split("/").pop();
    if (endpoint === "health" && !healthy) return res.writeHead(500).end("private fixture detail");
    const reply = endpoint === "health" ? { ok: true, version: "0.1.219", pid: process.pid, instanceId: "test" }
      : endpoint === "stats" ? {
          sessions: Array.from({ length: 7 }, (_, n) => ({
            id: "s" + n, title: "do not forward", lastModel: "test", lastSeen: String(n),
            cacheHitPct: n ? 55 : null, blocks: n, contextTokens: 123, contextWindow: 456,
          })),
          blindTunnels: { total: 1 }, unrecognizedPaths: { total: 2 }, conflicts: { events: 3 },
        }
      : { reports: [{ id: "s0", report: "do not forward" }] };
    res.end(JSON.stringify(reply));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    externalUrl: "http://127.0.0.1:" + address.port, queries,
    setHealthy: (value: boolean) => { healthy = value; },
  };
}

test("metrics minimize the payload and select a session outside the five most recent", async (t) => {
  const { externalUrl, queries } = await fixture(t);
  const overview = await readMetrics(externalUrl);
  assert.equal(overview.sessions.length, 5);
  assert.equal(overview.sessions[0].id, "s6");
  assert.equal(overview.conflicts, 3);
  assert.equal(overview.blindTunnels, 1);
  assert.equal(overview.unrecognizedPaths, 2);
  assert.equal(overview.current, null);
  assert.ok(!JSON.stringify(overview).includes("do not forward"));
  const focused = await readMetrics(externalUrl, "s0");
  assert.deepEqual(focused.sessions, []);
  assert.equal(focused.current?.id, "s0");
  assert.equal(focused.current.cacheHitPct, null);
  assert.equal(focused.reportCount, 1);
  assert.ok(queries.includes("/__bili/cache-report?session=s0"));
  assert.equal((await readMetrics(externalUrl, "other")).current, null);
  const unmatched = await readMetrics(externalUrl, null);
  assert.deepEqual(unmatched.sessions, []);
  assert.equal(unmatched.reportCount, null);
});

function register(t: TestContext, initial: Settings, stall = false) {
  type Hook = (payload: unknown, context: unknown) =>
    Promise<PluginSessionOpenRequest | undefined>;
  const hooks = new Map<string, Hook>();
  type Handler = (input: unknown, context: unknown) => Promise<unknown>;
  const rpc = new Map<string, Handler>();
  let change!: (state: { status: string, values: Settings }) => Promise<void>;
  const close = contribute({
    registerSettings: () => ({
      subscribe: (fn: typeof change) => { change = fn; return () => {}; },
      read: async () => stall ? new Promise(() => {}) : { status: "ready", values: initial },
    }),
    addHook: (name: string, handler: Hook) => {
      hooks.set(name, handler);
      return () => hooks.delete(name);
    },
    handle: (contract: { name: string }, handler: Handler) =>
      rpc.set(contract.name, handler),
  } as unknown as PluginServerContext);
  let closing: Promise<void> | undefined;
  const dispose = () => closing ??= close();
  t.after(dispose);
  const context = {
    paseo: {
      config: { get: async () => ({ config: { providers: { antigravity: { env: { NO_PROXY: "service" } } } } }) },
      agents: { ref: () => ({ refresh: async () => ({ agent: {
        provider: "antigravity", persistence: { sessionId: 'plugin:{"data":{"sessionId":"s0"}}' },
      } }) }) },
    },
  };
  return {
    open: (input: PluginSessionOpenRequest) => hooks.get("agent.open.before")!({ request: input }, context),
    closeAgent: () => hooks.get("agent.close.after")!({ agent: { id: "a" } }, context),
    dispose,
    status: async () => statusRpc.output.parse(await rpc.get(statusRpc.name)!({ agentId: "a" }, context)),
    configure: (values: Settings) => change({ status: "ready", values }),
    context,
  };
}

test("real hook preserves the request, supports resume, and observes live policy changes", async (t) => {
  const { externalUrl } = await fixture(t);
  const settings = { ...DEFAULT_SETTINGS, mode: "external" as const, externalUrl };
  const app = register(t, settings);
  for (const provider of ["codex", "claude"]) {
    assert.equal(await app.open(request({ provider })), undefined);
  }
  for (const reason of ["create", "resume", "refresh", "import"] as const) {
    const result = await app.open(request({ reason }));
    assert.equal(result?.env.CLOUD_CODE_URL, externalUrl + "/bili/" + settings.target);
    assert.ok(result.env.no_proxy.includes("service"));
  }
  assert.equal(await app.open(request({ purpose: "history" })), undefined);
  const status = await app.status();
  assert.equal(status.route, "injected");
  assert.equal(status.current?.id, "s0");
  await app.configure({ ...settings, enabled: false });
  assert.equal(await app.open(request()), undefined);
  assert.equal((await app.status()).route, "skipped");
});

test("unhealthy proxy fails open by default and blocks only when explicitly configured", async (t) => {
  const { externalUrl, setHealthy } = await fixture(t);
  setHealthy(false);
  const settings = { ...DEFAULT_SETTINGS, mode: "external" as const, externalUrl };
  const app = register(t, settings);
  const input = request({ env: { CLOUD_CODE_URL: "original" } });
  assert.equal(await app.open(input), undefined);
  assert.deepEqual(input.env, { CLOUD_CODE_URL: "original" });
  assert.equal((await app.status()).route, "failed");
  await app.configure({ ...settings, failOpen: false });
  await assert.rejects(app.open(input), /Billion Context is unavailable/);
  assert.equal(await app.open(request({ provider: "codex" })), undefined);
});

test("stalled settings read cannot overrun the hook deadline", async (t) => {
  const app = register(t, DEFAULT_SETTINGS, true);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const result = app.open(request());
  t.mock.timers.tick(8001);
  assert.equal(await result, undefined);
});

function delayConfig(app: ReturnType<typeof register>) {
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const get = app.context.paseo.config.get;
  app.context.paseo.config.get = async () => {
    started.resolve();
    await finish.promise;
    return get();
  };
  return { started: started.promise, finish: finish.resolve };
}

test("a delayed config response cannot inject an address disabled during startup", async (t) => {
  const { externalUrl } = await fixture(t);
  const settings = { ...DEFAULT_SETTINGS, mode: "external" as const, externalUrl };
  const app = register(t, settings);
  const { started, finish } = delayConfig(app);
  const result = app.open(request());
  await started;
  await app.configure({ ...settings, enabled: false });
  finish();
  assert.equal(await result, undefined);
  assert.equal((await app.status()).running, false);
});

test("Codex retains explicit upstream on fail-open without replacing a pre-existing launcher", async (t) => {
  const { externalUrl, setHealthy } = await fixture(t);
  setHealthy(false);
  const app = register(t, {
    ...DEFAULT_SETTINGS, codex: true, codexUpstream: "chatgpt",
    mode: "external", externalUrl,
  });
  const result = await app.open(request({ provider: "codex" }));
  assert.equal(result?.wrap?.at(-1), 'openai_base_url="https://chatgpt.com/backend-api/codex"');
  const wrapped = request({ provider: "codex", wrap: ["/original"] });
  assert.equal(await app.open(wrapped), undefined);
  assert.deepEqual(wrapped.wrap, ["/original"]);
});

test("Windows fail-open retains the original Codex launch when Node is unavailable", async t => {
  const { externalUrl, setHealthy } = await fixture(t);
  setHealthy(false);
  const { platform, env, execPath } = process;
  const warn = t.mock.method(console, "warn", () => {});
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    process.execPath = "C:\\Paseo\\Paseo.exe";
    process.env = {};
    for (const codexUpstream of ["chatgpt", "api"] as const) {
      const app = register(t, {
        ...DEFAULT_SETTINGS, codex: true, codexUpstream, failOpen: true, mode: "external", externalUrl,
      });
      const input = request({ provider: "codex" });
      const original = structuredClone(input);
      const before = warn.mock.callCount();
      assert.equal(await app.open(input), undefined);
      assert.deepEqual(input, original);
      assert.equal(warn.mock.callCount(), before + 1);
      assert.match(String(warn.mock.calls[before].arguments[0]), /without Node/);
    }
  } finally {
    process.env = env;
    process.execPath = execPath;
    Object.defineProperty(process, "platform", { value: platform });
  }
});

test("panel reports a metrics failure without marking the external proxy offline", async (t) => {
  const { externalUrl, setHealthy } = await fixture(t);
  const app = register(t, { ...DEFAULT_SETTINGS, mode: "external", externalUrl });
  assert.equal((await app.status()).running, true);
  setHealthy(false);
  const status = await app.status();
  assert.equal(status.running, true);
  assert.equal(status.baseUrl, externalUrl);
  assert.equal(status.error, "bili health check failed");
  assert.ok(!JSON.stringify(status).includes("private fixture detail"));
  setHealthy(true);
  assert.equal((await app.status()).error, null);
});

test("configured Codex uses the original Magpie endpoint and leaves it untouched on failure", async (t) => {
  const { externalUrl, setHealthy } = await fixture(t);
  const settings = { ...DEFAULT_SETTINGS, codex: true, mode: "external" as const, externalUrl };
  const home = await mkdtemp(join(tmpdir(), "codex-fixture-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const target = "https://magpie.example/v1";
  await writeFile(join(home, "config.toml"), 'openai_base_url = "' + target + '"\n');
  const input = request({ provider: "codex", env: { CODEX_HOME: home, OPENAI_BASE_URL: "https://other.example/v1" } });
  const app = register(t, settings);
  const result = await app.open(input);
  assert.equal(result?.wrap?.at(-1), 'openai_base_url="' + externalUrl + '/bili/' + target + '"');
  setHealthy(false);
  const offline = register(t, settings);
  assert.equal(await offline.open(input), undefined);
  assert.equal(input.wrap, undefined);
  assert.equal(input.env.NO_PROXY, undefined);
});

for (const change of ["settings", "agent close", "plugin disposal"]) {
  test("pending Codex opens cannot inject or fall back after " + change, { timeout: 4000 }, async (t) => {
    const { externalUrl } = await fixture(t);
    const settings = {
      ...DEFAULT_SETTINGS, mode: "external" as const, externalUrl,
      codex: true, codexUpstream: "chatgpt" as const,
    };
    const app = register(t, settings);
    const { started, finish } = delayConfig(app);
    const input = request({ provider: "codex" });
    const result = app.open(input);
    await started;
    if (change === "settings") await app.configure({ ...settings, codexUpstream: "api" });
    if (change === "agent close") await app.closeAgent();
    if (change === "plugin disposal") await app.dispose();
    assert.equal(await result, undefined);
    finish();
    assert.equal(input.wrap, undefined);
    if (change !== "plugin disposal") assert.equal((await app.status()).route, "unknown");
  });
}

for (const failOpen of [true, false]) {
  test("the shared 8s hook deadline bounds host config with failOpen=" + failOpen, async (t) => {
    const { externalUrl } = await fixture(t);
    const app = register(t, { ...DEFAULT_SETTINGS, mode: "external", externalUrl, failOpen });
    assert.equal((await app.status()).running, true);
    const { started, finish } = delayConfig(app);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const input = request();
    let settled = false;
    const result = app.open(input).finally(() => { settled = true; });
    await started;
    t.mock.timers.tick(7999);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(settled, false);
    t.mock.timers.tick(1);
    if (failOpen) assert.equal(await result, undefined);
    else await assert.rejects(result, /Billion Context is unavailable/);
    t.mock.timers.reset();
    finish();
    assert.equal((await app.status()).route, "failed");
    assert.equal(input.env.CLOUD_CODE_URL, undefined);
  });
}
