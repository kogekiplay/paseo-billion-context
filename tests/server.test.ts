import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import contribute from "../index.server.ts";
import { DEFAULT_SETTINGS, settingsSchema, type Settings } from "../shared/settings.ts";
import { controlRpc, statusRpc } from "../shared/contracts.ts";
import { enabledFor, inject, overrideField, providers } from "../server/providers.ts";
import { health, readMetrics } from "../server/metrics.ts";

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
  let timeout = false;
  const server = createServer((req, res) => {
    queries.push(req.url!);
    const endpoint = req.url?.split("?")[0].split("/").pop();
    if (endpoint === "health" && timeout) return;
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
    timeoutHealth: () => { timeout = true; },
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
    status: async (agentId = "a") => statusRpc.output.parse(await rpc.get(statusRpc.name)!({ agentId }, context)),
    stop: async () => controlRpc.output.parse(await rpc.get(controlRpc.name)!({ action: "stop" }, context)),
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

async function strictCodexHook(t: TestContext) {
  const { externalUrl, setHealthy } = await fixture(t);
  const home = await mkdtemp(join(tmpdir(), "codex-hook-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const settings: Settings = {
    ...DEFAULT_SETTINGS, mode: "external", externalUrl, codex: true, codexUpstream: "configured", failOpen: false,
  };
  const input = request({ provider: "codex", env: { CODEX_HOME: home } });
  return { app: register(t, settings), settings, input, file: join(home, "config.toml"), setHealthy };
}

test("strict Codex hook distinguishes redacted launch errors, wrap conflicts and proxy failures", async t => {
  const { app, input, file, settings, setHealthy } = await strictCodexHook(t);
  const configError = {
    message: "Billion Context cannot prepare the Codex launch configuration. Check read access and the selected provider's base URL.",
  };
  await mkdir(file);
  await assert.rejects(app.open(input), configError);
  await rm(file, { recursive: true });
  await writeFile(file, 'openai_base_url = "http://127.0.0.1:8901/v1?secret=fixture-token"\n');
  await assert.rejects(app.open(input), configError);
  assert.equal((await app.status()).route, "failed");

  const wrapped = request({ ...input, wrap: ["/private/fixture-wrapper", "fixture-token"] });
  await assert.rejects(app.open(wrapped), {
    message: "Billion Context cannot wrap Codex twice. Disable the other plugin wrapping the Codex launcher.",
  });
  assert.equal((await app.status()).route, "failed");
  await app.configure({ ...settings, failOpen: true });
  assert.equal(await app.open(input), undefined);
  assert.equal(await app.open(wrapped), undefined);
  assert.deepEqual(wrapped.wrap, ["/private/fixture-wrapper", "fixture-token"]);

  setHealthy(false);
  await app.configure(settings);
  await assert.rejects(app.open(input), { message: "Billion Context is unavailable. Check the proxy settings." });
  assert.equal((await app.status()).route, "failed");
});

test("strict Codex hook overrides only the selected custom provider base URL", async t => {
  const { app, input, file, settings } = await strictCodexHook(t);
  const config = [
    'model_provider = "test_gateway"',
    'openai_base_url = "http://127.0.0.1:8902/v1"',
    "[model_providers.test_gateway]",
    'name = "Test gateway"',
    'base_url = "http://127.0.0.1:8901/v1"',
    'wire_api = "responses"',
    'experimental_bearer_token = "fixture-token"',
    'http_headers = { "X-Fixture" = "fixture-header" }',
  ].join("\n");
  await writeFile(file, config);
  const result = await app.open(input);
  assert.ok(result?.wrap);
  assert.doesNotMatch(JSON.stringify(result), /fixture-token|fixture-header|X-Fixture/);
  const [command, ...prefix] = result.wrap;
  const output = execFileSync(command, [
    ...prefix, process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", "app-server",
  ], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(output), [
    "app-server", "-c", 'model_providers.test_gateway.base_url="' + settings.externalUrl + '/bili/http://127.0.0.1:8901/v1"',
  ]);
  assert.equal(await readFile(file, "utf8"), config);
  assert.equal((await app.status()).route, "injected");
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

async function managedHook(t: TestContext, failOpen: boolean, initial = "ok") {
  const dir = await mkdtemp(join(tmpdir(), "hook-bili-"));
  const binary = join(dir, "bili.mjs");
  await copyFile(new URL("./fixtures/supervised-bili.mjs", import.meta.url), binary);
  await chmod(binary, 0o700);
  const mode = (value: string) => writeFile(join(dir, "mode"), value);
  await mode(initial);
  const settings: Settings = {
    ...DEFAULT_SETTINGS, binary, upstreamMode: "direct", codex: true, codexUpstream: "chatgpt", failOpen,
  };
  const app = register(t, settings);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const inputs = (phase: string) => ["antigravity", "codex"].map(provider =>
    request({ provider, reason: "resume", agentId: phase + "-" + provider, env: { CODEX_HOME: dir } }));
  const waitFor = async (name: string, limit: number) => {
    const end = performance.now() + limit;
    do {
      const lines = (await readFile(join(dir, "events"), "utf8")).split("\n").slice(0, -1);
      const event = lines.map(line => JSON.parse(line)).find(entry => entry.event === name);
      if (event) return event;
      await delay(30);
    } while (performance.now() < end);
    assert.fail("Missing fixture event " + name);
  };
  return { ...app, mode, inputs, waitFor, settings };
}

test("managed history heartbeat timeout preserves open routes", { concurrency: true }, async t => {
  await Promise.all([false, true].map(failOpen => t.test("failOpen=" + failOpen, async child => {
    const app = await managedHook(child, failOpen);
    const { baseUrl, running } = await app.status();
    assert.ok(running && baseUrl);
    const identity = await health(baseUrl);
    assert.ok(identity?.instanceId);
    const history = await fetch(baseUrl + "/http", { signal: AbortSignal.timeout(35000) });
    const reader = history.body!.getReader();
    try {
      assert.equal((await reader.read()).done, false);
      await app.mode("timeout");
      const probe = await app.waitFor("timeout", 13000);
      const during = app.inputs("during");
      const pending = Promise.allSettled(during.map(app.open));
      // Only a failed scheduled heartbeat samples in-flight activity.
      const status = await app.waitFor("status", 8500);
      assert.equal(status.pid, identity.pid);
      assert.equal(status.inFlight, 1);
      assert.ok(status.at - probe.at >= 5800);
      assert.equal((await app.status()).running, false);
      const after = app.inputs("after");
      const results = [...await pending, ...await Promise.allSettled(after.map(app.open))];
      await app.mode("ok");
      assert.deepEqual(await health(baseUrl), identity);
      const inputs = [...during, ...after];
      const actual = await Promise.all(inputs.map(async ({ agentId, provider }, i) => {
        const result = results[i];
        const launch = result.status === "rejected" ? "rejected" : provider === "codex"
          ? result.value?.wrap?.at(-1) : result.value?.env.CLOUD_CODE_URL;
        return { agentId, launch, route: (await app.status(agentId)).route };
      }));
      assert.deepEqual(actual, inputs.map(({ agentId, provider }) => ({
        agentId, route: "injected",
        launch: provider === "codex"
          ? 'openai_base_url="' + baseUrl + '/bili/https://chatgpt.com/backend-api/codex"'
          : baseUrl + "/bili/" + app.settings.target,
      })));
    } finally {
      await reader.cancel();
    }
  })));
});

test("open rejects stale routes on proxy failure under both failOpen policies", { concurrency: true }, async t => {
  async function checkFailure(app: ReturnType<typeof register>, settings: Settings) {
    for (const provider of ["antigravity", "codex"]) {
      const input = request({ provider, agentId: provider });
      await assert.rejects(app.open(input), /Billion Context is unavailable/);
      assert.equal((await app.status(provider)).route, "failed");
    }
    await app.configure({ ...settings, failOpen: true });
    assert.equal(await app.open(request({ agentId: "fallback" })), undefined);
    assert.equal((await app.status("fallback")).route, "failed");
    const direct = await app.open(request({ provider: "codex", agentId: "direct" }));
    assert.equal(direct?.wrap?.at(-1), 'openai_base_url="https://chatgpt.com/backend-api/codex"');
    assert.equal((await app.status("direct")).route, "failed");
  }
  await Promise.all([
    t.test("previously healthy external proxy times out", async child => {
      const external = await fixture(child);
      const settings: Settings = {
        ...DEFAULT_SETTINGS, mode: "external", externalUrl: external.externalUrl,
        codex: true, codexUpstream: "chatgpt", failOpen: false,
      };
      const app = register(child, settings);
      assert.ok((await app.open(request()))?.env.CLOUD_CODE_URL);
      external.timeoutHealth();
      await checkFailure(app, settings);
    }),
    t.test("managed child never verified", async child => {
      const app = await managedHook(child, false, "timeout");
      assert.equal((await app.status()).running, false);
      await app.waitFor("timeout", 1000);
      await checkFailure(app, app.settings);
    }),
    ...["mismatch", "other-instance", "stop"].map(scenario => t.test(scenario, async child => {
      const app = await managedHook(child, false);
      assert.ok((await app.open(request()))?.env.CLOUD_CODE_URL);
      if (scenario === "stop") {
        assert.ok((await app.stop()).ok);
        assert.ok((await app.status()).paused);
      } else {
        await app.mode(scenario);
      }
      await checkFailure(app, app.settings);
    })),
  ]);
});
