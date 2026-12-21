import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type RequestListener, type ServerResponse } from "node:http";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server.ts";
import { health } from "../server/metrics.ts";
import { ProxyManager } from "../server/proxy.ts";
import { DEFAULT_SETTINGS } from "../shared/settings.ts";

const settings = {
  ...DEFAULT_SETTINGS,
  binary: fileURLToPath(new URL("./fixtures/bili.mjs", import.meta.url)),
  upstreamMode: "direct" as const,
};

function manager(t: TestContext) {
  const proxy = new ProxyManager();
  t.after(() => proxy.dispose());
  return proxy;
}

async function serve(t: TestContext, listener: RequestListener) {
  const server = createServer(listener);
  t.after(() => { server.close(); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

// Keep health and status independently controllable without a real child.
function simulated(t: TestContext, intervalMs = 60_000) {
  const proxy = new ProxyManager({ intervalMs, healthTimeoutMs: 200, drainMs: 0 });
  const fixture = {
    mode: "ok",
    probe: Promise.withResolvers<void>(),
    status: Promise.withResolvers<ServerResponse>(),
    pid: 1000,
    closeListener: () => {},
    exit: () => {},
  };
  const spawn = t.mock.method(childProcess, "spawn", (_command: string, args: string[]) => {
    const pid = ++fixture.pid;
    const server = createServer((req, res) => {
      if (req.url === "/__bili/status") return fixture.status.resolve(res);
      if (fixture.mode === "timeout") return fixture.probe.resolve();
      if (fixture.mode === "network") return res.destroy();
      if (fixture.mode === "invalid") return res.end("{}");
      res.end(JSON.stringify({
        ok: true, version: "test", pid: fixture.mode === "pid" ? 42 : pid,
        instanceId: fixture.mode === "instance" ? "other" : "verified",
      }));
    });
    server.listen(Number(args[args.indexOf("--port") + 1]), "127.0.0.1");
    const child = new EventEmitter();
    fixture.closeListener = () => server.close();
    fixture.exit = () => {
      server.close();
      child.emit("exit", 0, null);
    };
    return Object.assign(child, {
      pid, exitCode: null, signalCode: null, kill: fixture.exit,
    });
  });
  syncBuiltinESMExports();
  t.after(async () => {
    await proxy.dispose();
    spawn.mock.restore();
    syncBuiltinESMExports();
  });
  return { proxy, fixture };
}

test("open route survives direct timeout without changing strict ensure or refreshing its age", async t => {
  const { proxy, fixture } = simulated(t);
  await proxy.configure(settings);
  const url = await proxy.ensure();
  fixture.mode = "timeout";
  const open = proxy.routeForOpen(true);
  const strict = proxy.ensure();
  assert.equal(strict, proxy.ensure());
  await assert.rejects(strict, /health check failed/);
  const route = await open;
  assert.equal(route.baseUrl, url);
  assert.equal(proxy.snapshot().running, false);
  assert.equal(proxy.snapshot().error, "bili health check failed");
  await assert.rejects(proxy.routeForOpen(false));
  assert.equal((await proxy.routeForOpen(true)).baseUrl, url);
  const later = performance.now() + 60_001;
  t.mock.method(performance, "now", () => later);
  assert.equal(route.isCurrent(), false);
  await assert.rejects(proxy.routeForOpen(true));
});

test("open route joins a heartbeat and returns on timeout before the watchdog receives status",
  { timeout: 4000 }, async t => {
    const { proxy, fixture } = simulated(t, 50);
    await proxy.configure(settings);
    const url = await proxy.ensure();
    fixture.mode = "timeout";
    await fixture.probe.promise;
    const joined = proxy.routeForOpen(true);
    let finished = false;
    const strict = assert.rejects(proxy.ensure(), /health check failed/).finally(() => { finished = true; });
    const status = await fixture.status.promise;
    assert.equal((await joined).baseUrl, url);
    assert.equal((await proxy.routeForOpen(true)).baseUrl, url);
    assert.equal(finished, false);
    assert.equal(proxy.snapshot().running, false);
    status.end('{"inFlight":1}');
    await strict;
    assert.equal((await proxy.routeForOpen(true)).baseUrl, url);
    await proxy.configure({ ...settings, failOpen: false });
    await assert.rejects(proxy.routeForOpen(true));
  });

for (const mode of ["pid", "instance", "invalid", "network", "refused"]) {
  test("open route rejects " + mode + " failure and revokes earlier verification", async t => {
    const { proxy, fixture } = simulated(t);
    await proxy.configure(settings);
    const route = await proxy.routeForOpen(true);
    if (mode === "refused") fixture.closeListener();
    fixture.mode = mode;
    await assert.rejects(proxy.routeForOpen(true));
    assert.equal(route.isCurrent(), false);
    fixture.mode = "timeout";
    await assert.rejects(proxy.control("start"));
    await assert.rejects(proxy.routeForOpen(true));
  });
}

test("open route rejects a first timeout, an exited child and a previously healthy external proxy", async t => {
  const { proxy, fixture } = simulated(t);
  fixture.mode = "timeout";
  await proxy.configure(settings);
  await assert.rejects(proxy.routeForOpen(true));
  fixture.mode = "ok";
  await proxy.control("start");
  fixture.mode = "timeout";
  const managed = await proxy.routeForOpen(true);
  fixture.exit();
  assert.equal(managed.isCurrent(), false);
  await assert.rejects(proxy.routeForOpen(true));

  let timeout = false;
  const externalUrl = await serve(t, (_, res) => {
    if (!timeout) res.end(JSON.stringify({ ok: true, version: "test", pid: 1, instanceId: "external" }));
  });
  await proxy.configure({ ...settings, mode: "external", externalUrl });
  const external = await proxy.routeForOpen(true);
  timeout = true;
  await assert.rejects(proxy.routeForOpen(true));
  assert.equal(external.isCurrent(), false);
});

test("open route cannot survive replacement on the same port, stop or disable", async t => {
  const { proxy, fixture } = simulated(t);
  await proxy.configure(settings);
  const first = await proxy.ensure();
  fixture.mode = "timeout";
  const route = await proxy.routeForOpen(true);
  fixture.mode = "ok";
  const restart = proxy.control("restart");
  assert.equal(route.isCurrent(), false);
  await restart;
  const next = await proxy.routeForOpen(true);
  assert.equal(next.baseUrl, first);
  assert.equal(route.isCurrent(), false);
  await proxy.control("stop");
  assert.equal(next.isCurrent(), false);
  await assert.rejects(proxy.routeForOpen(true), /stopped/);
  await proxy.configure({ ...settings, enabled: false });
  await assert.rejects(proxy.routeForOpen(true), /disabled/);
});

test("open route cancellation cannot silently bypass failOpen=false", { timeout: 4000 }, async t => {
  const externalUrl = await serve(t, (_, res) => {
    res.end(JSON.stringify({ ok: true, version: "test", pid: 1, instanceId: "external" }));
  });
  const values = { ...settings, mode: "external" as const, externalUrl, codex: true, failOpen: false };
  type Hook = (event: unknown, context: unknown) => Promise<unknown>;
  for (const reason of ["abort", "close", "disable", "dispose", "deadline"]) {
    const hooks = new Map<string, Hook>();
    let change!: (state: { status: string; values: typeof values }) => Promise<void>;
    const dispose = contribute({
      registerSettings: () => ({
        subscribe: (fn: typeof change) => { change = fn; return () => {}; },
        read: async () => ({ status: "ready", values }),
      }),
      addHook: (name: string, handler: Hook) => {
        hooks.set(name, handler);
        return () => hooks.delete(name);
      },
      handle: () => {},
    } as unknown as PluginServerContext);
    const controller = new AbortController();
    const started = Promise.withResolvers<void>();
    const config = Promise.withResolvers<unknown>();
    const context = {
      signal: controller.signal,
      paseo: { config: { get() { started.resolve(); return config.promise; } } },
    };
    const request = { provider: "codex", purpose: "interactive", agentId: "test", env: {} };
    const original = structuredClone(request);
    if (reason === "deadline") t.mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const pending = hooks.get("agent.open.before")!({ request }, context);
      const rejected = assert.rejects(pending, /Billion Context is unavailable/, reason);
      await started.promise;
      if (reason === "abort") controller.abort();
      if (reason === "close") await hooks.get("agent.close.after")!({ agent: { id: "test" } }, context);
      if (reason === "disable") await change({ status: "ready", values: { ...values, enabled: false, failOpen: true } });
      if (reason === "dispose") await dispose();
      if (reason === "deadline") t.mock.timers.tick(8000);
      await rejected;
      config.resolve({ config: { providers: {} } });
      await new Promise<void>(resolve => setImmediate(resolve));
      assert.deepEqual(request, original);
    } finally {
      if (reason === "deadline") t.mock.timers.reset();
      if (reason !== "dispose") await dispose();
    }
  }
});

test("managed starts once for concurrent opens, keeps the port and respects manual stop", async (t) => {
  const proxy = manager(t);
  const config = proxy.configure(settings);
  const urls = await Promise.all(Array.from({ length: 8 }, () => proxy.ensure()));
  await config;
  const url = urls[0];
  assert.equal(new Set(urls).size, 1);
  const first = await health(url);
  assert.ok(first);
  await proxy.configure({ ...settings, workspaces: "wks_A" });
  assert.deepEqual(await health(url), first);
  const modelWindows = '{"example":128000}';
  const modelMaxOutputs = '{"example":8192}';
  await proxy.configure({ ...settings, modelWindows, modelMaxOutputs });
  assert.equal(await proxy.ensure(), url);
  const updated = await (await fetch(url + "/__bili/health")).json();
  assert.notEqual(updated.instanceId, first.instanceId);
  assert.equal(updated.direct, true);
  assert.equal(updated.windows, modelWindows);
  assert.equal(updated.outputs, modelMaxOutputs);
  await proxy.control("restart");
  assert.notEqual((await health(url))?.instanceId, updated.instanceId);
  await proxy.control("stop");
  assert.equal(await health(url), null);
  await proxy.configure({ ...settings, failOpen: false });
  await assert.rejects(proxy.ensure(), /Proxy stopped/);
  assert.equal(proxy.snapshot().paused, true);
  await proxy.control("start");
  assert.equal(await proxy.ensure(), url);
  await proxy.configure({ ...settings, enabled: false });
  assert.equal(await health(url), null);
  await assert.rejects(proxy.ensure(), /Proxy disabled/);
});

test("unexpected exit triggers recovery on the same URL, disposal closes the listener", async (t) => {
  const proxy = manager(t);
  await proxy.configure(settings);
  const url = await proxy.ensure();
  const info = await health(url);
  assert.ok(info);
  process.kill(info.pid, "SIGTERM");
  const limit = Date.now() + 5000;
  let next;
  while (Date.now() < limit) {
    await delay(75);
    next = await health(url);
    if (next && next.instanceId !== info.instanceId) break;
  }
  assert.ok(next && next.instanceId !== info.instanceId);
  await proxy.dispose();
  assert.equal(await health(url), null);
  await assert.rejects(proxy.ensure(), /Proxy disabled/);
});

test("occupied managed port stays untouched, valid external instance is read-only", async (t) => {
  const url = await serve(t, (_, res) => res.end(JSON.stringify({
    ok: true, instanceId: "external", version: "test", pid: process.pid,
  })));
  const proxy = manager(t);
  await proxy.configure({ ...settings, port: Number(new URL(url).port) });
  await assert.rejects(proxy.ensure(), /Port unavailable/);
  await proxy.configure({ ...settings, mode: "external", externalUrl: url });
  assert.equal(await proxy.ensure(), url);
  await assert.rejects(proxy.control("stop"), /read-only/);
  await proxy.dispose();
  assert.equal((await health(url))?.instanceId, "external");
});

test("rejects external credentials, remote addresses, redirects and unrelated services", async (t) => {
  const proxy = manager(t);
  const url = await serve(t, (_, res) => res.end('{"ok":true}'));
  const redirect = await serve(t, (_, res) => { res.writeHead(302, { location: url }); res.end(); });
  for (const externalUrl of ["http://example.org", "http://user@localhost", "http://127.0.0.1/path", url, redirect]) {
    await proxy.configure({ ...settings, mode: "external", externalUrl });
    await assert.rejects(proxy.ensure(), /Invalid external URL|health check failed/);
    assert.equal(proxy.snapshot().running, false);
  }
});

test("startup failure hides executable paths and does not block recovery", async (t) => {
  const proxy = manager(t);
  await proxy.configure({ ...settings, binary: join(tmpdir(), randomUUID()) });
  await assert.rejects(proxy.ensure(), { message: "Cannot launch bili" });
  assert.equal(proxy.snapshot().error, "Cannot launch bili");
  await proxy.configure(settings);
  assert.ok(await health(await proxy.ensure()));
});

test("disposal interrupts a stalled startup within Paseo's shutdown grace period", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "paseo-bili-test-"));
  const marker = join(root, "started");
  const proxy = manager(t);
  const env = process.env;
  process.env = { ...env, PBC_TEST_STALLED_CHILD: marker };
  t.after(async () => {
    process.env = env;
    await rm(root, { recursive: true, force: true });
  });
  const config = proxy.configure(settings);
  const deadline = Date.now() + 3500;
  let pid = 0;
  while (!pid && Date.now() < deadline) {
    await delay(25);
    pid = Number(await readFile(marker, "utf8").catch(() => ""));
  }
  assert.ok(pid > 0);
  const start = Date.now();
  await Promise.all([proxy.dispose(), config]);
  assert.ok(Date.now() - start < 2000);
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
});

test("real bili applies both model overrides on v1internal", { skip: !process.env.BILI_TEST_BINARY }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "paseo-bili-"));
  const env = process.env;
  process.env = {
    HOME: root, PATH: env.PATH, XDG_CONFIG_HOME: join(root, "config"),
    XDG_CACHE_HOME: join(root, "cache"), XDG_DATA_HOME: join(root, "data"),
    XDG_STATE_HOME: join(root, "state"), BILI_SESSIONS_DIR: join(root, "sessions"),
  };
  const proxy = new ProxyManager();
  t.after(async () => {
    await proxy.dispose();
    process.env = env;
    await rm(root, { recursive: true, force: true });
  });
  let received;
  const model = "gemini-4-test";
  const upstream = await serve(t, async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received = JSON.parse(Buffer.concat(chunks).toString()).request.generationConfig.maxOutputTokens;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ response: {
      candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
      modelVersion: model, usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 1, totalTokenCount: 21 },
    } }));
  });
  await proxy.configure({
    ...settings, binary: env.BILI_TEST_BINARY!,
    modelWindows: JSON.stringify({ [model]: 987654 }), modelMaxOutputs: JSON.stringify({ [model]: 45678 }),
  });
  const base = await proxy.ensure();
  const text = `<user_information>Conversation ID: ${randomUUID()}</user_information>\ntest`;
  const response = await fetch(`${base}/bili/${upstream}/v1internal:generateContent`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, project: "test", request: {
      contents: [{ role: "user", parts: [{ text }] }], generationConfig: { maxOutputTokens: 262144 },
    } }),
  });
  await response.text();
  assert.equal(response.status, 200);
  assert.equal(received, 45678);
  const stats = await (await fetch(base + "/__bili/stats")).json();
  assert.equal(stats.sessions[0].contextWindow, 987654);
});
