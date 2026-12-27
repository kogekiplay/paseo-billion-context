import assert from "node:assert/strict";
import { homedir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate as flush } from "node:timers/promises";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server.ts";
import { createBiliInstaller } from "../server/bili-install.ts";
import { BiliInstallError, type BiliRelease } from "../server/bili-release.ts";
import { biliInstallRpc, type BiliInstallInput, type BiliInstallState } from "../shared/bili-install.ts";
import { DEFAULT_SETTINGS, settingsSchema, type Settings } from "../shared/settings.ts";

const release: BiliRelease = {
  version: "0.1.219-8", url: "https://example.invalid/bili.tgz", sha256: "0".repeat(64), size: 42,
};
const request = { action: "install", confirmed: true, revision: "v1" } as const;
const check = { action: "check" } as const;

function binary(version: string) {
  return process.platform === "win32"
    ? join(process.env.LOCALAPPDATA!, "PaseoBili", version, "node_modules", "billion-context", "dist", "index.js")
    : join(homedir(), ".local", "share", "paseo-bili", version, "node_modules", ".bin", "bili");
}

function fixture(t: TestContext, overrides: Parameters<typeof createBiliInstaller>[3] = {}) {
  const values: Settings = { ...DEFAULT_SETTINGS, enabled: false };
  const state = { status: "ready" as const, revision: "v1", values };
  const proxy = {
    running: false, baseUrl: null as string | null, paused: false, upstreamSource: "direct", error: null,
  };
  const read = t.mock.fn(async () => state);
  const latest = t.mock.fn(overrides.latest ?? (async () => release));
  const install = t.mock.fn(overrides.install ?? (async () => binary(release.version)));
  const inFlight = t.mock.fn(overrides.inFlight ?? (async () => 0));
  const opening = t.mock.fn(() => false);
  const service = createBiliInstaller({ read }, { snapshot: () => ({ ...proxy }) }, opening,
    { latest, install, inFlight });
  t.after(service.dispose);
  async function call(input: BiliInstallInput) {
    return biliInstallRpc.output.parse(await service.handle(input));
  }
  async function start() {
    const result = await call(request);
    assert.equal(result.phase, "installing");
    assert.ok(result.jobId);
    const jobId = result.jobId;
    return () => call({ action: "status", jobId });
  }
  return { ...service, call, start, state, values, proxy, read, latest, install, inFlight, opening };
}

test("legacy settings opt out and the wire contract requires an explicit install confirmation", () => {
  assert.equal(settingsSchema.parse({ enabled: false }).biliCheckUpdates, false);
  assert.equal(settingsSchema.parse({ biliCheckUpdates: true }).biliCheckUpdates, true);
  assert.equal(biliInstallRpc.name, "bili.install");
  const pinned = { ...request, expectedVersion: release.version };
  assert.deepEqual(biliInstallRpc.input.parse(request), request);
  assert.deepEqual(biliInstallRpc.input.parse(pinned), pinned);
  for (const expectedVersion of [
    null, 8, "", "paseo-0.1.219-8", "0.1.219", "0.1.219-08", "0.01.219-8", "0.1.219-8 ",
    "0.1.219-" + "1".repeat(73),
  ]) assert.equal(biliInstallRpc.input.safeParse({ ...request, expectedVersion }).success, false);
  for (const invalid of [
    { action: "install" }, { action: "install", confirmed: true }, { ...request, confirmed: false },
    { ...request, confirmed: "true" }, { ...request, url: release.url }, { ...check, confirmed: true },
    { action: "status" }, { action: "status", jobId: "" }, { action: "status", jobId: "id", binary: "bili" },
    { ...check, expectedVersion: release.version },
    { action: "status", jobId: "id", expectedVersion: release.version },
  ]) assert.equal(biliInstallRpc.input.safeParse(invalid).success, false);
});

test("the registered handler checks only on demand and reads the live settings for each request", async t => {
  let rpc!: (input: BiliInstallInput) => Promise<BiliInstallState>;
  let unavailable = false;
  const values: Settings = {
    ...DEFAULT_SETTINGS, enabled: false, binary: binary("0.1.219-15"), biliCheckUpdates: true,
  };
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json([{
    tag_name: "paseo-0.1.219-8", draft: false, prerelease: false, published_at: "2026-12-01T00:00:00Z",
    assets: [{
      name: "billion-context-0.1.219-paseo.8.tgz", state: "uploaded", size: release.size,
      digest: "sha256:" + release.sha256,
      browser_download_url: "https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-8/billion-context-0.1.219-paseo.8.tgz",
    }],
  }]));
  const dispose = contribute({
    registerSettings: () => ({
      read: async () => {
        if (unavailable) throw new Error("private settings");
        return { status: "ready", revision: "v2", values: { ...values } };
      },
      subscribe: () => () => {},
    }),
    addHook: () => () => {},
    handle(contract: unknown, handler: typeof rpc) {
      if (contract === biliInstallRpc) rpc = handler;
    },
  } as unknown as PluginServerContext);
  try {
    await flush();
    assert.equal(fetch.mock.callCount(), 0);
    assert.equal((await rpc(request)).error, "settings");
    assert.deepEqual(await rpc(check), {
      phase: "ready", current: "0.1.219-15", latest: release.version, relation: "ahead",
    });
    const started = await rpc({ ...request, revision: "v2" });
    assert.equal(started.phase, "installing");
    assert.ok(started.jobId);
    await flush();
    assert.equal((await rpc({ action: "status", jobId: started.jobId })).error, "outdated");
    values.mode = "external";
    assert.equal((await rpc(check)).error, "external");
    assert.equal((await rpc({ ...request, revision: "v2" })).error, "external");
    unavailable = true;
    assert.equal((await rpc(check)).error, "settings");
    assert.equal(fetch.mock.callCount(), 2);
  } finally {
    await dispose();
  }
  assert.equal((await rpc(request)).error, "cancelled");
});

test("checks report the configured build and never run the installer", async t => {
  const app = fixture(t);
  assert.equal(app.latest.mock.callCount(), 0);
  for (const [current, relation] of [
    [null, "unknown"], ["0.1.219-7", "available"], [release.version, "current"], ["0.1.219-15", "ahead"],
  ] as const) {
    app.values.binary = current ? binary(current) : "bili";
    assert.deepEqual(await app.call(check), { phase: "ready", current, latest: release.version, relation });
  }
  assert.equal(app.install.mock.callCount(), 0);
});

test("a changed release reports the new version without downloading or returning a switch path", async t => {
  for (const [latest, relation] of [["0.1.219-9", "available"], ["0.1.219-6", "ahead"]] as const) {
    const app = fixture(t);
    const current = "0.1.219-7";
    app.values.binary = binary(current);
    const checked = await app.call(check);
    assert.equal(checked.latest, release.version);
    app.latest.mock.mockImplementation(async () => ({ ...release, version: latest }));
    const { jobId } = await app.call({ ...request, expectedVersion: checked.latest });
    assert.ok(jobId);
    await flush();
    const result = await app.call({ action: "status", jobId });
    assert.deepEqual(result, { phase: "error", error: "changed", current, latest, relation, jobId });
    assert.equal(app.latest.mock.callCount(), 2);
    assert.equal(app.install.mock.callCount(), 0);
    assert.equal(app.values.binary, binary(current));
  }
});

test("a matching confirmed version installs exactly the checked release", async t => {
  const app = fixture(t);
  const { jobId } = await app.call({ ...request, expectedVersion: release.version });
  assert.ok(jobId);
  await flush();
  const result = await app.call({ action: "status", jobId });
  assert.equal(result.phase, "installed");
  assert.equal(result.binary, binary(release.version));
  assert.equal(app.install.mock.callCount(), 1);
  assert.equal(app.install.mock.calls[0].arguments[0].version, release.version);
});

test("unknown activity on a running proxy prevents the download", async t => {
  const app = fixture(t, { inFlight: async () => null });
  app.proxy.running = true;
  app.proxy.baseUrl = "http://127.0.0.1:8787";
  const poll = await app.start();
  await flush();
  const result = await poll();
  assert.equal(result.error, "busy");
  assert.equal(result.binary, undefined);
  assert.equal(app.install.mock.callCount(), 0);
});

test("only the caller's job can return the binary, without changing a paused or disabled proxy", async t => {
  const deferred = Promise.withResolvers<string>();
  const app = fixture(t, { install: () => deferred.promise });
  app.proxy.paused = true;
  const first = app.start();
  assert.equal((await app.call(request)).error, "busy");
  const poll = await first;
  await flush();
  assert.equal((await poll()).phase, "installing");
  assert.equal((await app.call(request)).error, "busy");
  const other = await app.call({ action: "status", jobId: "other" });
  assert.equal(other.error, "cancelled");
  assert.equal(other.jobId, undefined);
  assert.equal(other.binary, undefined);
  deferred.resolve(binary(release.version));
  await flush();
  const done = await poll();
  assert.equal(done.phase, "installed");
  assert.equal(done.binary, binary(release.version));
  assert.equal(app.latest.mock.callCount(), 1);
  assert.equal(app.install.mock.callCount(), 1);
  assert.equal(app.inFlight.mock.callCount(), 0);
  assert.equal(app.proxy.paused, true);
  assert.deepEqual(app.values, { ...DEFAULT_SETTINGS, enabled: false });
});

test("a settings change during metadata lookup prevents download, even without a notification", async t => {
  const deferred = Promise.withResolvers<BiliRelease>();
  const app = fixture(t, { latest: () => deferred.promise });
  const poll = await app.start();
  app.state.revision = "v2";
  deferred.resolve(release);
  await flush();
  assert.equal((await poll()).error, "settings");
  assert.equal(app.install.mock.callCount(), 0);
});

test("status rechecks the revision and mode after installation, before returning a path", async t => {
  for (const error of ["external", "settings"]) {
    const app = fixture(t);
    const poll = await app.start();
    await flush();
    if (error === "external") app.values.mode = "external";
    else app.state.revision = "v2";
    const result = await poll();
    assert.equal(result.error, error);
    assert.equal(result.binary, undefined);
  }
});

test("pending opens, unhealthy live children and unknown or nonzero activity veto a switch", async t => {
  for (const condition of ["opening", "unhealthy", "unknown", "busy", "changed"]) {
    const app = fixture(t);
    app.proxy.running = true;
    app.proxy.baseUrl = "http://127.0.0.1:8787";
    const poll = await app.start();
    await flush();
    assert.equal(app.install.mock.callCount(), 1);
    app.opening.mock.mockImplementation(() => condition === "opening");
    if (condition === "unhealthy") app.proxy.running = false;
    app.inFlight.mock.mockImplementation(async () => {
      if (condition === "changed") app.proxy.baseUrl = "http://127.0.0.1:8989";
      if (condition === "unknown") return null;
      return condition === "busy" ? 1 : 0;
    });
    const result = await poll();
    assert.equal(result.error, "busy");
    assert.equal(result.binary, undefined);
  }
});

test("timeout bounds stalled reads, release checks and installs, including late completions", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const lookup = Promise.withResolvers<BiliRelease>();
  const app = fixture(t, { latest: () => lookup.promise });
  app.read.mock.mockImplementationOnce(() => new Promise(() => {}));
  const stalled = app.call(request);
  t.mock.timers.tick(2001);
  assert.equal((await stalled).error, "settings");
  const checking = app.call(check);
  await flush();
  t.mock.timers.tick(8001);
  assert.equal((await checking).error, "network");
  const poll = await app.start();
  t.mock.timers.tick(180_001);
  lookup.resolve(release);
  await flush();
  assert.equal((await poll()).error, "cancelled");
  assert.equal(app.install.mock.callCount(), 0);
  const retry = await app.start();
  await flush();
  assert.equal((await retry()).phase, "installed");
  assert.equal((await poll()).error, "cancelled");
  t.mock.timers.tick(300_001);
  const expired = await retry();
  assert.equal(expired.error, "cancelled");
  assert.equal(expired.binary, undefined);
});

test("settings notifications and unload abort the installer and suppress any late path", async t => {
  for (const change of ["settings", "dispose"]) {
    const started = Promise.withResolvers<AbortSignal>();
    const app = fixture(t, { install: async (_, signal) => {
      started.resolve(signal);
      await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
      return binary(release.version);
    } });
    const poll = await app.start();
    const signal = await started.promise;
    if (change === "settings") app.settingsChanged();
    else await app.dispose();
    assert.equal(signal.aborted, true);
    await flush();
    const result = await poll();
    assert.equal(result.error, change === "settings" ? "settings" : "cancelled");
    assert.equal(result.binary, undefined);
  }
});

test("a timed out installation stays exclusive through cleanup and its late path is discarded", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deferred = Promise.withResolvers<string>();
  const app = fixture(t, { install: () => deferred.promise });
  const poll = await app.start();
  await flush();
  assert.equal(app.install.mock.callCount(), 1);
  t.mock.timers.tick(180_001);
  await flush();
  assert.equal((await poll()).error, "cancelled");
  assert.equal((await app.call(request)).error, "busy");
  deferred.resolve(binary(release.version));
  await flush();
  assert.equal((await poll()).binary, undefined);
  const retry = await app.start();
  await flush();
  assert.equal((await retry()).phase, "installed");
});

test("only typed error codes cross the RPC and a failed installation can be retried", async t => {
  const app = fixture(t);
  app.latest.mock.mockImplementationOnce(async () => { throw new Error("private release URL"); });
  const failed = await app.call(check);
  assert.equal(failed.error, "release");
  assert.doesNotMatch(JSON.stringify(failed), /private/);
  app.install.mock.mockImplementationOnce(async () => { throw new BiliInstallError("integrity"); });
  const poll = await app.start();
  await flush();
  assert.equal((await poll()).error, "integrity");
  const retry = await app.start();
  await flush();
  assert.equal((await retry()).phase, "installed");
});
