import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { health, readInFlight } from "../server/metrics.ts";
import { ProxyManager } from "../server/proxy.ts";
import { defaults, Watchdog } from "../server/supervision.ts";
import { DEFAULT_SETTINGS } from "../shared/settings.ts";

const timing = {
  healthTimeoutMs: 1000, intervalMs: 60, startupGraceMs: 1100, stallMs: 600,
  drainMs: 250, termMs: 150, backoffMs: 100, stableMs: 2200,
  windowMs: 5000, maxRestarts: 3, cooldownMs: 1200,
};

// Only tests that intentionally suppress probes need a deadline below stallMs.
const shortProbe = { healthTimeoutMs: 160 };

async function until(description: string, check: () => boolean | Promise<boolean>, limit = 6000) {
  const deadline = Date.now() + limit;
  while (!await check()) {
    if (Date.now() >= deadline) assert.fail("Timed out waiting for " + description);
    await delay(20);
  }
}

type Entry = { event: string; pid: number; at: number; inFlight: number };

function fixture(t: TestContext, overrides: Partial<typeof timing> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "supervision-"));
  const binary = join(dir, "bili.mjs");
  const settings = { ...DEFAULT_SETTINGS, binary, upstreamMode: "direct" as const };
  const proxy = new ProxyManager({ ...timing, ...overrides });
  t.after(async () => {
    await proxy.dispose();
    rmSync(dir, { recursive: true, force: true });
  });
  copyFileSync(new URL("./fixtures/supervised-bili.mjs", import.meta.url), binary);
  chmodSync(binary, 0o700);
  const mode = (value: string) => writeFileSync(join(dir, "mode"), value);
  mode("ok");
  const path = join(dir, "events");
  writeFileSync(path, "");
  const events = (name: string): Entry[] => readFileSync(path, "utf8").split("\n").slice(0, -1)
    .map(line => JSON.parse(line)).filter(entry => entry.event === name);
  return { proxy, settings, events, mode };
}

async function running(t: TestContext, overrides?: Partial<typeof timing>) {
  const setup = fixture(t, overrides);
  await setup.proxy.configure(setup.settings);
  const url = await setup.proxy.ensure();
  const initial = await health(url);
  assert.ok(initial);
  // Windows terminates the process without running its SIGTERM handler.
  // Observe the supervisor's signal and pair it with the child's status log.
  const signals: Entry[] = [];
  if (process.platform === "win32") {
    t.mock.method(console, "info", (line: string) => {
      const entry = JSON.parse(line);
      if (entry.event === "signal" && entry.signal === "SIGTERM") {
        signals.push({ ...entry, at: Date.parse(entry.time) });
      }
    });
  }
  const events = (name: string) => name === "term" && process.platform === "win32"
    ? signals : setup.events(name);
  return { ...setup, url, initial, events };
}

async function streams(t: TestContext, url: string) {
  const counts = [0, 0, 0];
  const ws = new WebSocket(url.replace(/^http/, "ws"));
  ws.onmessage = event => { if (event.data === "tick") counts[0]++; };
  t.after(() => ws.close());
  for (const [index, path] of ["/sse", "/http"].entries()) {
    const response = await fetch(url + path, { signal: AbortSignal.timeout(10000) });
    const reader = response.body!.getReader();
    t.after(() => reader.cancel().catch(() => {}));
    void (async () => {
      const decoder = new TextDecoder();
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) return;
        if (decoder.decode(chunk.value).includes("tick")) counts[index + 1]++;
      }
    })().catch(() => {}); // A broken connection stops the counter.
  }
  await until("all three streams", () => counts.every(n => n >= 2));
  return counts;
}

test("first concurrent ensure survives a brief 503 without waiting for the 10s heartbeat", async t => {
  const { proxy, settings, events, mode } = fixture(t, { intervalMs: 10_000 });
  mode("starting");
  const started = performance.now();
  const pending = Promise.allSettled([proxy.configure(settings), proxy.ensure()]);
  await until("first 503 probe", () => events("health").length > 0, 2000);
  await delay(200);
  mode("ok");
  const result = await Promise.race([
    pending,
    delay(Math.max(0, 3000 - (performance.now() - started)), null, { ref: false }),
  ]);
  assert.ok(result, "first ensure did not complete within 3s");
  const [configured, ensured] = result;
  if (configured.status === "rejected") throw configured.reason;
  if (ensured.status === "rejected") throw ensured.reason;
  assert.ok(performance.now() - started < 3000);
  assert.equal(events("spawn").length, 1);
  assert.equal((await health(ensured.value))?.pid, events("health")[0].pid);
});

test("cold history loading can exceed stall time within startup grace", async t => {
  const startupGraceMs = 2400;
  const { proxy, url, initial, events, mode } = await running(t, { startupGraceMs });
  // First use after readiness triggers a cold load, with no reported in-flight work.
  mode("starting");
  await assert.rejects(proxy.ensure());
  await until("cold health retries", () => {
    const checks = events("status").filter(e => e.pid === initial.pid && e.inFlight === 0);
    return checks.length >= 3 && checks.at(-1)!.at - checks[0].at > timing.stallMs;
  });
  assert.ok(Date.now() - events("spawn")[0].at < startupGraceMs);
  mode("ok");
  await until("ready", () => proxy.snapshot().running);
  assert.deepEqual(await health(url), initial);
  assert.equal(events("spawn").length, 1);
});

test("temporary event-loop block recovers without disconnecting active streams", async t => {
  const { proxy, mode, url, initial, events } = await running(t, shortProbe);
  const counts = await streams(t, url);
  mode("450");
  await (await fetch(url + "/block")).text();
  await until("blocked event loop", () => events("blocked").length === 1);
  const before = [...counts];
  const checks = Array.from({ length: 24 }, () => proxy.ensure());
  assert.equal(new Set(checks).size, 1);
  const outcomes = await Promise.allSettled(checks);
  assert.ok(outcomes.every(result => result.status === "rejected"));
  await until("stream recovery", () => counts.every((n, i) => n > before[i]));
  await until("healthy supervisor", () => proxy.snapshot().running);
  assert.deepEqual(await health(url), initial);
  assert.equal(events("term").length, 0);
});

test("repeated timeouts past stall threshold spare live WS, SSE and HTTP requests", async t => {
  const { proxy, mode, url, initial, events } = await running(t, shortProbe);
  const counts = await streams(t, url);
  assert.equal(await readInFlight(url, 500), 3);
  const born = events("spawn")[0].at;
  const baseline = events("status").length;
  mode("timeout");
  await until("three failed heartbeats beyond startup grace and stall thresholds", () => {
    // The supervisor reads status after each failed heartbeat. Exclude our own status request.
    const busy = events("status").slice(baseline).filter(e => e.inFlight === 3 && e.pid === initial.pid);
    return busy.filter(e => e.at - born > timing.startupGraceMs).length >= 3 &&
      busy.at(-1)!.at - busy[0].at > 2 * timing.stallMs;
  });
  const before = [...counts];
  await until("continued traffic", () => counts.every((n, i) => n > before[i]));
  mode("ok");
  await until("healthy after timeout", () => proxy.snapshot().running);
  assert.deepEqual(await health(url), initial);
  assert.equal(events("term").length, 0);
});

test("deadlock ignoring SIGTERM automatically recovers on the original port", async t => {
  const { proxy, mode, url, initial, events } = await running(t, shortProbe);
  mode("15000");
  await (await fetch(url + "/block")).text();
  await until("replacement", async () => {
    if (events("spawn").length !== 2 || !proxy.snapshot().running) return false;
    const next = await health(url);
    return !!next && next.instanceId !== initial.instanceId && next.pid !== initial.pid;
  });
  assert.ok(events("spawn")[1].at - events("blocked")[0].at >= 2 * timing.stallMs);
  assert.equal(events("resumed").length, 0);
  assert.equal(proxy.snapshot().baseUrl, url);
});

test("crash storm opens the circuit even under ensure pressure, then recovers unattended", async t => {
  const { proxy, mode, events, url } = await running(t);
  mode("storm");
  await (await fetch(url + "/crash")).text();
  await until("restart budget exhausted", () => events("spawn").length === timing.maxRestarts + 1);
  const last = events("spawn").at(-1)!;
  await until("cooldown observation", async () => {
    await Promise.allSettled(Array.from({ length: 12 }, () => proxy.ensure()));
    assert.equal(events("spawn").length, timing.maxRestarts + 1);
    return Date.now() - last.at >= timing.cooldownMs / 2;
  });
  mode("ok");
  await until("automatic half-open retry", () => proxy.snapshot().running);
  const recovered = events("spawn").at(-1)!;
  assert.ok(recovered.at - last.at >= timing.cooldownMs);
  assert.equal((await health(url))?.pid, recovered.pid);
});

test("manual restart and config change supersede a pending probe, disposal cancels recovery", async t => {
  const { proxy, settings, mode, events, url } = await running(t);
  mode("timeout");
  const count = events("health").length;
  const pending = Promise.allSettled([proxy.ensure()]);
  await until("outstanding probe", () => events("health").length > count);
  mode("ok");
  const restart = proxy.control("restart");
  const modelWindows = '{"example":128000}';
  const config = proxy.configure({ ...settings, modelWindows });
  await Promise.all([pending, restart, config]);
  const current = await health(url);
  assert.ok(current);
  assert.equal(current.pid, events("spawn").at(-1)!.pid);
  assert.equal(events("spawn").length, 2);
  assert.equal(await (await fetch(url + "/windows")).text(), modelWindows);
  mode("starting");
  const restarting = Promise.allSettled([proxy.control("restart")]);
  await until("restart in startup grace", () => events("health").some(e => e.pid === events("spawn")[2]?.pid));
  await Promise.all([proxy.dispose(), restarting]);
  assert.equal(await health(url), null);
  await assert.rejects(proxy.ensure());
  assert.equal(events("spawn").length, 3);
  assert.equal(proxy.snapshot().running, false);
});

test("managed ensure rejects a healthy response from the wrong PID", async t => {
  const { proxy, mode, url, initial } = await running(t);
  mode("mismatch");
  const foreign = await health(url);
  assert.ok(foreign && foreign.pid !== initial.pid);
  await assert.rejects(proxy.ensure());
  assert.equal(proxy.snapshot().running, false);
});

test("a stalled health endpoint is recycled only after the last active request goes idle", async t => {
  const { proxy, mode, events, url } = await running(t, shortProbe);
  const response = await fetch(url + "/http", { signal: AbortSignal.timeout(10000) });
  const reader = response.body!.getReader();
  assert.equal((await reader.read()).done, false);
  const start = Date.now();
  mode("timeout");
  await until("positive activity after stall", () =>
    events("status").some(e => e.inFlight === 1 && e.at > start + timing.stallMs));
  await reader.cancel();
  await until("confirmed idle and terminated", () => events("term").length > 0);
  const lastActive = events("status").filter(e => e.inFlight === 1).at(-1)!;
  const term = events("term")[0];
  assert.ok(events("status").some(e => e.inFlight === 0 && e.at >= lastActive.at && e.at <= term.at));
  assert.ok(term.at - lastActive.at >= timing.stallMs);
  mode("ok");
  await until("new healthy child", () => events("spawn").length === 2 && proxy.snapshot().running);
  assert.equal(proxy.snapshot().baseUrl, url);
});

test("concurrent manual restarts drain active requests before signaling and launch just once", async t => {
  const { proxy, events, initial, url } = await running(t, { drainMs: 1600 });
  const response = await fetch(url + "/http", { signal: AbortSignal.timeout(10000) });
  const reader = response.body!.getReader();
  assert.equal((await reader.read()).done, false);
  const restarts = Promise.all(Array.from({ length: 6 }, () => proxy.control("restart")));
  await until("drain polling while busy", () => events("status").filter(e => e.inFlight === 1).length >= 2);
  assert.equal(events("term").length, 0);
  assert.equal((await reader.read()).done, false);
  await reader.cancel();
  await restarts;
  const terms = events("term");
  assert.equal(terms.length, 1);
  assert.equal(terms[0].pid, initial.pid);
  assert.equal(terms[0].inFlight, 0);
  assert.ok(events("status").some(e => e.pid === initial.pid && !e.inFlight && e.at <= terms[0].at));
  assert.equal(events("spawn").length, 2);
  assert.equal((await health(url))?.pid, events("spawn")[1].pid);
});

test("brief stability resets backoff without erasing restarts inside the rolling window", async t => {
  const stableMs = 180;
  const { proxy, events, url } = await running(t, { stableMs, maxRestarts: 1 });
  const crash = async () => { await (await fetch(url + "/crash")).text(); };
  await crash();
  await until("healthy replacement past the stability threshold", () => {
    const replacement = events("spawn")[1];
    if (!replacement || !proxy.snapshot().running) return false;
    const checks = events("health").filter(e => e.pid === replacement.pid);
    return checks.length >= 3 && checks.at(-1)!.at - checks[0].at > stableMs + timing.intervalMs;
  });
  const secondCrash = Date.now();
  assert.ok(secondCrash - events("spawn")[0].at < timing.windowMs);
  await crash();
  await until("recovery after cooldown", () => events("spawn").length >= 3 && proxy.snapshot().running);
  assert.ok(events("spawn")[2].at - secondCrash >= timing.cooldownMs);
});

test("supervisor logs omit binary path, configuration values, URLs and instance IDs", async t => {
  const logs: string[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => logs.push(args.join(" ")));
  const { proxy, settings, mode } = fixture(t);
  await proxy.configure({ ...settings, modelWindows: '{"private-test-model":12345}' });
  const url = await proxy.ensure();
  const initial = await health(url);
  assert.ok(initial);
  mode("mismatch");
  await assert.rejects(proxy.ensure());
  await proxy.dispose();
  const entries = logs.map(line => JSON.parse(line));
  for (const event of ["spawn", "probe", "signal", "exit"]) {
    assert.ok(entries.some(e => e.event === event && e.pid === initial.pid));
  }
  for (const value of [settings.binary, "private-test-model", url, initial.instanceId]) {
    assert.ok(logs.every(line => !line.includes(value)));
  }
});

test("cold starts fit the 8s hook budget", { concurrency: true }, async t => {
  await Promise.all(["starting", "refused", "slow"].map(scenario => t.test(scenario, async child => {
    const { proxy, settings, mode, events } = fixture(child, defaults);
    mode(scenario);
    const started = performance.now();
    const configured = proxy.configure(settings);
    const first = scenario === "slow" ? configured.then(() => proxy.ensure()) : proxy.ensure();
    const hook = Promise.race([
      Promise.all([configured, first]),
      delay(8000, null, { ref: false }),
    ]);
    const ready = async () => {
      if (scenario === "starting") {
        await until("initial 503", () => events("health").length > 0, 2000);
        await delay(5500);
        mode("ok");
      }
    };
    const [completed, switched] = await Promise.allSettled([hook, ready()]);
    if (switched.status === "rejected") throw switched.reason;
    if (completed.status === "rejected") throw completed.reason;
    const result = completed.value;
    assert.ok(result, "8s hook expired");
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= (scenario === "slow" ? 4200 : 5500) && elapsed < 8000);
    assert.equal(events("spawn").length, 1);
    if (scenario === "slow") assert.equal(events("health").length, 1);
    mode("mismatch");
    await assert.rejects(proxy.ensure());
    assert.equal(proxy.snapshot().running, false);
  })));
});

test("manual launches share a slow health probe with a queued ensure within 8s", { concurrency: true }, async t => {
  await Promise.all((["start", "restart"] as const).map(action => t.test(action, async child => {
    const { proxy, settings, mode, events } = fixture(child, defaults);
    await proxy.configure(settings);
    assert.ok(proxy.snapshot().running);
    if (action === "start") await proxy.control("stop");
    mode("slow");
    const started = performance.now();
    const launch = proxy.control(action);
    const queued = async () => {
      await until("new child's outstanding health probe", () =>
        events("health").some(e => e.pid === events("spawn")[1]?.pid));
      return proxy.ensure();
    };
    const result = await Promise.race([
      Promise.all([launch, queued()]),
      delay(8000, null, { ref: false }),
    ]);
    assert.ok(result, "8s hook expired");
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 4200 && elapsed < 8000);
    assert.equal(events("spawn").length, 2);
    const replacement = events("spawn")[1];
    assert.equal(events("health").filter(e => e.pid === replacement.pid).length, 1);
    assert.equal(result[1], proxy.snapshot().baseUrl);
    mode("mismatch");
    await assert.rejects(proxy.ensure());
  })));
});

test("watchdog requires continuous explicit idle or twice as long without evidence of activity", () => {
  function timeline() {
    const watch = new Watchdog();
    const start = Math.ceil(watch.bornAt);
    return (ms: number, activity: number | null, expected: boolean) => {
      watch.scheduledFailures++;
      assert.equal(watch.stalled(start + ms, activity, defaults), expected, "at " + ms + "ms");
    };
  }
  const unknown = timeline();
  unknown(0, null, false);
  unknown(90_000, null, false);
  unknown(181_000, 0, false);
  unknown(359_999, 0, false);
  unknown(360_000, 0, true);

  const interrupted = timeline();
  interrupted(0, 0, false);
  interrupted(100_000, null, false);
  interrupted(110_000, 0, false);
  interrupted(289_999, 0, false);
  interrupted(290_000, 0, true);

  const active = timeline();
  active(0, null, false);
  active(175_000, 0, false);
  active(350_000, 2, false);
  active(360_000, 0, false);
  active(539_999, 0, false);
  active(540_000, 0, true);

  const silent = timeline();
  silent(0, null, false);
  silent(180_000, 1, false);
  silent(190_000, null, false);
  silent(539_999, null, false);
  silent(540_000, null, true);
});

for (const action of ["stop", "configure"]) {
  test("SSE drain: " + action + " supersedes restart before spawn", async t => {
    const { proxy, settings, events, initial, url } = await running(t, { drainMs: 2000 });
    const response = await fetch(url + "/sse", { signal: AbortSignal.timeout(8000) });
    const reader = response.body!.getReader();
    assert.match(new TextDecoder().decode((await reader.read()).value), /data: tick/);
    const restart = proxy.control("restart");
    await until("draining SSE", () => events("status").some(e => e.inFlight === 1));
    assert.equal(events("term").length, 0);
    const modelWindows = '{"example":256000}';
    const final = action === "stop" ? proxy.control("stop") : proxy.configure({ ...settings, modelWindows });
    await reader.cancel();
    await Promise.all([restart, final]);
    assert.deepEqual(events("term").map(e => [e.pid, e.inFlight]), [[initial.pid, 0]]);
    if (action === "stop") {
      assert.equal(events("spawn").length, 1);
      assert.ok(proxy.snapshot().paused);
      await assert.rejects(proxy.ensure());
      assert.equal(await health(url), null);
    } else {
      assert.equal(events("spawn").length, 2);
      assert.equal((await health(url))?.pid, events("spawn")[1].pid);
      assert.equal(await (await fetch(url + "/windows")).text(), modelWindows);
    }
  });
}

test("a restart invalidates the unconsumed startup result", async t => {
  const { proxy, settings, mode, events } = fixture(t, { intervalMs: 10_000 });
  await proxy.configure(settings);
  await proxy.control("restart");
  assert.equal(events("spawn").length, 2);
  mode("mismatch");
  const before = events("health").length;
  await assert.rejects(proxy.ensure());
  assert.equal(events("health").length, before + 1);
});

test("a child exit invalidates the unconsumed startup result", async t => {
  const { proxy, settings } = fixture(t, { intervalMs: 10_000, backoffMs: 2000 });
  await proxy.configure(settings);
  const url = proxy.snapshot().baseUrl;
  assert.ok(url);
  await (await fetch(url + "/crash")).text();
  await until("exit notification", () => !proxy.snapshot().running);
  await assert.rejects(proxy.ensure());
  assert.equal(proxy.snapshot().baseUrl, null);
});
