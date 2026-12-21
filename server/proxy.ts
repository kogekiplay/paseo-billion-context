import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { Settings } from "../shared/settings.ts";
import { probeHealth, readInFlight } from "./metrics.ts";
import { defaults, RestartBudget, Watchdog, type Timing } from "./supervision.ts";
import { resolveUpstream } from "./upstream.ts";
import { windowsBili } from "./windows.ts";

const HOST = "127.0.0.1";
const UNHEALTHY = "bili health check failed";
const OPEN_GRACE_MS = 60_000;

function externalOrigin(raw: string): string {
  const url = URL.parse(raw);
  if (!url || url.protocol !== "http:" || ![HOST, "localhost", "[::1]"].includes(url.hostname)
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash || url.port === "0") {
    throw new Error("Invalid external URL");
  }
  // Avoid a second DNS lookup by the provider when the user entered localhost.
  if (url.hostname === "localhost") url.hostname = HOST;
  return url.origin;
}

// Probe even an explicitly configured port. Never attach to a listener we didn't spawn.
function availablePort(port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(port, HOST, () => {
      const address = probe.address();
      probe.close(() => {
        if (address && typeof address !== "string") resolve(address.port);
        else reject();
      });
    });
  });
}

function launchKey(s: Settings) {
  return JSON.stringify(s.mode === "external"
    ? [s.mode, s.externalUrl]
    : [s.mode, s.port, s.binary, s.upstreamMode, s.upstreamProxy, s.target, s.modelWindows, s.modelMaxOutputs]);
}

type Source = "configure" | "ensure" | "timer" | "start" | "stop" | "restart" | "dispose" | "stall";
type Managed = {
  child: ChildProcess;
  baseUrl: string;
  port: number;
  instanceId?: string;
  verified?: { pid: number; instanceId: string; at: number };
  watch: Watchdog;
  exited: AbortController;
  stopping?: Source;
};

const now = () => performance.now();
const pause = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }).catch(() => {});

export class ProxyManager {
  private readonly timing: Timing;
  private readonly shutdown = new AbortController();
  private budget: RestartBudget;
  private settings?: Settings;
  private requested?: Settings;
  private owned?: Managed;
  private port = 0;
  private timer?: NodeJS.Timeout;
  private probing?: AbortController;
  private queue = Promise.resolve();
  private checking?: {
    result: Promise<string>;
    failed: ReturnType<typeof Promise.withResolvers<Managed>>;
  };
  private restarting?: Promise<void>;
  private configuredAt?: number;
  private revision = 0;
  private state = {
    baseUrl: null as string | null,
    running: false,
    paused: false,
    upstreamSource: "direct",
    error: null as string | null,
  };

  constructor(options: Partial<Timing> = {}) {
    this.timing = { ...defaults, ...options };
    this.budget = new RestartBudget(this.timing);
  }

  snapshot() {
    return { ...this.state };
  }

  private get disposed() {
    return this.shutdown.signal.aborted;
  }

  private serial<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(() => {}, () => {});
    return result;
  }

  private interrupt() {
    this.revision++;
    this.configuredAt = undefined;
    if (this.owned) this.owned.verified = undefined;
    this.cancelTimer();
    this.restarting = undefined;
    this.checking = undefined;
    this.probing?.abort();
  }

  configure(settings: Settings): Promise<void> {
    const last = this.requested;
    this.requested = settings;
    // Policy-only changes must leave timers, manual pause and cooldown intact.
    if (last && last.enabled === settings.enabled && launchKey(last) === launchKey(settings)) {
      if (this.owned) this.owned.verified = undefined;
      this.configuredAt = undefined;
      return this.queue;
    }
    this.interrupt();
    const revision = this.revision;
    return this.serial(async () => {
      if (this.disposed) return;
      const previous = this.settings;
      await this.stop("configure");
      if (this.disposed) return;
      this.settings = settings;
      if (!previous || previous.mode !== settings.mode || !previous.enabled) this.state.paused = false;
      if (!previous || previous.port !== settings.port) this.port = settings.port;
      this.state.upstreamSource = settings.mode === "external" ? "external" : "direct";
      this.budget = new RestartBudget(this.timing);
      if (settings.enabled && !this.state.paused && revision === this.revision) {
        await this.check("configure").catch(() => {});
      }
    });
  }

  private share(result: Promise<string>) {
    const check = result.finally(() => {
      if (this.checking?.result === check) this.checking = undefined;
    });
    this.checking = { result: check, failed: Promise.withResolvers<Managed>() };
    return check;
  }

  ensure(): Promise<string> {
    const revision = this.revision;
    return this.checking?.result ?? this.share(this.serial(() => {
      if (revision !== this.revision) throw new Error("Proxy state changed");
      return this.check("ensure");
    }));
  }

  private live(owned: Managed) {
    return this.owned === owned && !owned.stopping && !owned.exited.signal.aborted
      && !owned.child.killed && owned.child.exitCode === null && owned.child.signalCode === null
      && this.port === owned.port && this.state.baseUrl === owned.baseUrl;
  }

  private canReuse(owned: Managed) {
    const verified = owned.verified;
    // Only a timeout leaves a verification attached to an unhealthy child.
    return !this.state.running && !!verified && this.live(owned)
      && verified.pid === owned.child.pid && verified.instanceId === owned.instanceId
      && now() - verified.at <= OPEN_GRACE_MS;
  }

  async routeForOpen(allowTimeout: boolean) {
    const revision = this.revision;
    const settings = this.requested;
    let result: string | Managed;
    // Join a newer probe even if the previous one timed out. It may already
    // have observed a different listener or a hard network error.
    if (allowTimeout && !this.probing && this.owned && this.canReuse(this.owned)) {
      result = this.owned;
    } else {
      const strict = this.ensure();
      result = allowTimeout && this.checking
        ? await Promise.race([strict, this.checking.failed.promise])
        : await strict;
    }
    // Recheck after the host config RPC and any asynchronous CLI setup. A
    // replacement child can listen on exactly the same pinned port.
    const owned = typeof result === "string" ? this.owned : result;
    const baseUrl = typeof result === "string" ? result : result.baseUrl;
    const isCurrent = () => revision === this.revision && settings === this.requested
      && !!settings?.enabled && !this.disposed && !this.state.paused && this.state.baseUrl === baseUrl
      && (settings.mode === "external" ? this.state.running
        : !!owned && this.live(owned) && (this.state.running || (allowTimeout && this.canReuse(owned))));
    if (!isCurrent()) throw new Error(UNHEALTHY);
    return { baseUrl, isCurrent };
  }

  control(action: "start" | "stop" | "restart"): Promise<void> {
    if (action === "restart" && this.restarting) return this.restarting;
    this.restarting = undefined;
    if (action !== "start" && this.requested?.mode === "managed") this.interrupt();
    const revision = this.revision;
    const result = this.serial(async () => {
      if (this.disposed || !this.settings?.enabled) throw new Error("Proxy disabled");
      if (this.settings.mode === "external") throw new Error("External proxy is read-only");
      this.state.paused = action === "stop";
      if (action !== "start") await this.stop(action);
      // A stop or launch change can arrive while the old child drains. Apply
      // pause state in order, but only the latest intent may spawn a child.
      if (action !== "stop" && revision === this.revision) {
        if (!this.owned) this.budget = new RestartBudget(this.timing);
        try {
          await this.check(action);
        } catch (error) {
          if (revision === this.revision) throw error;
        }
      }
    });
    if (action !== "restart") return result;
    const restart = result.finally(() => {
      if (this.restarting === restart) this.restarting = undefined;
    });
    this.restarting = restart;
    return restart;
  }

  private cancelTimer() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(ms: number) {
    this.cancelTimer();
    if (this.disposed || this.state.paused || !this.settings?.enabled) return;
    const timer = setTimeout(() => {
      void this.serial(async () => {
        // Publish a heartbeat only once it has the queue and is still current.
        // Never replace an ensure already queued behind this tick.
        if (this.timer !== timer) return;
        this.timer = undefined;
        const tick = this.check("timer");
        await (this.checking ? tick : this.share(tick));
      }).catch(() => {});
    }, ms);
    this.timer = timer;
    timer.unref();
  }

  private async check(source: Source): Promise<string> {
    const settings = this.settings;
    if (!settings?.enabled || this.disposed) throw new Error("Proxy disabled");
    if (this.state.paused) throw new Error("Proxy stopped");
    // Hand off the verified startup response once to the adjacent open hook.
    // Every intervening check, interruption or exit invalidates the handoff.
    const configuredAt = this.configuredAt;
    this.configuredAt = undefined;
    if (source === "ensure" && configuredAt !== undefined && now() - configuredAt <= 250
        && this.state.running && this.state.baseUrl
        && (settings.mode === "external" || (this.owned?.instanceId && !this.owned.stopping
          && this.owned.child.exitCode === null && this.owned.child.signalCode === null))) {
      return this.state.baseUrl;
    }
    // The timer owns retries. Hook traffic cannot spend the restart budget,
    // move the heartbeat, or manufacture consecutive failures.
    if (source === "ensure" && this.timer && !this.state.running) {
      throw new Error(this.state.error ?? UNHEALTHY);
    }
    const probe = this.probing = new AbortController();
    if (source !== "ensure") this.cancelTimer();
    try {
      if (settings.mode === "external") {
        const baseUrl = externalOrigin(settings.externalUrl);
        return await this.observe(source, baseUrl, undefined, probe.signal, false);
      }
      let owned = this.owned;
      const launching = !owned;
      if (!owned) {
        if (source === "timer") this.budget.restarting(now());
        try {
          owned = await this.launch(settings, probe.signal, source);
        } catch (error) {
          if (probe.signal.aborted) throw new Error("Proxy disabled");
          this.state.error = error instanceof Error ? error.message : "Cannot launch bili";
          this.retry(source, this.state.error === "Port unavailable" ? "port-unavailable"
            : this.state.error === "Invalid upstream proxy" ? "invalid-upstream" : "launch");
          throw new Error(this.state.error);
        }
      }
      const signal = AbortSignal.any([probe.signal, owned.exited.signal]);
      return await this.observe(source, owned.baseUrl, owned, signal, launching);
    } catch (error) {
      if (!this.disposed && !probe.signal.aborted && settings.mode === "external") {
        this.state.running = false;
        this.state.error = error instanceof Error ? error.message : UNHEALTHY;
      }
      throw error;
    } finally {
      this.probing = undefined;
    }
  }

  private async observe(source: Source, baseUrl: string, owned: Managed | undefined,
      signal: AbortSignal, launching: boolean): Promise<string> {
    const { healthTimeoutMs, intervalMs } = this.timing;
    // Give both bind and history loading a fast path. These retries neither
    // advance the watchdog nor truncate an individual health request. The
    // hook owns its 8s deadline and can detach while a cold start continues.
    const readyUntil = now() + 7200;
    const watch = owned?.watch;
    let confirming = false;
    for (;;) {
      const started = now();
      const result = await probeHealth(baseUrl, healthTimeoutMs, signal);
      if (signal.aborted) throw new Error(this.state.error ?? UNHEALTHY);
      const probeMs = Math.round(now() - started);
      if (watch) watch.probeMs = probeMs;
      if (launching && !result.ok && (result.kind === "refused" || result.kind === "starting")
          && now() < readyUntil) {
        await pause(80, signal);
        continue;
      }
      const kind = !result.ok ? result.kind
        : owned && result.pid !== owned.child.pid ? "pid-mismatch"
        : owned?.instanceId && owned.instanceId !== result.instanceId ? "instance-mismatch"
        : "healthy";
      if (result.ok && kind === "healthy") {
        const recovered = !this.state.running;
        if (owned) {
          owned.instanceId = result.instanceId;
          owned.verified = { pid: result.pid, instanceId: result.instanceId, at: now() };
          owned.watch.healthy();
          this.budget.healthy(now());
          // Pin only the first verified auto port. Live ACP clients retain it.
          this.port = owned.port;
        }
        this.state.baseUrl = baseUrl;
        this.state.running = true;
        this.state.error = null;
        if (source === "configure" || ((source === "start" || source === "restart") && this.checking)) {
          // Manual starts may hand off only to an already queued ensure.
          // Only the current promise chain may consume startup readiness.
          // The age check also covers a blocked event loop.
          const verified = this.configuredAt = now();
          setImmediate(() => {
            if (this.configuredAt === verified) this.configuredAt = undefined;
          }).unref();
        }
        if (recovered) this.log("ready", source, kind, owned, { probeMs });
        if (!this.timer) this.schedule(intervalMs);
        return baseUrl;
      }

      this.state.running = false;
      this.state.error = UNHEALTHY;
      this.budget.unhealthy();
      if (watch) watch.failures++;
      if (owned) {
        // A heartbeat can spend another full probe deadline reading /status.
        // Let opens decide now, leaving strict ensure and supervision intact.
        if (kind !== "timeout") owned.verified = undefined;
        this.checking?.failed.resolve(owned);
      }
      let stalled = false;
      if (watch && source === "timer") {
        if (!confirming) watch.scheduledFailures++;
        const count = await readInFlight(baseUrl, healthTimeoutMs, signal);
        if (signal.aborted) throw new Error(this.state.error ?? UNHEALTHY);
        stalled = watch.stalled(now(), count, this.timing);
      }
      const phase = stalled ? (confirming ? "stalled" : "confirming")
        : watch?.inFlight ? "busy" : owned && !owned.instanceId ? "starting" : "unhealthy";
      this.log("probe", source, kind, owned, { probeMs, phase });
      if (stalled && owned) {
        // The event loop may have resumed while /status was pending. Give
        // health a final veto and sample activity again before sending TERM.
        if (!confirming) {
          confirming = true;
          continue;
        }
        await this.terminate(owned, "stall");
        if (!this.disposed) this.retry("stall", kind, owned);
      } else if (!this.timer) {
        this.schedule(intervalMs);
      }
      throw new Error(UNHEALTHY);
    }
  }

  private retry(source: Source, reason: string, owned?: Managed) {
    const { delayMs, circuit } = this.budget.failed(now());
    this.log(circuit ? "cooldown" : "backoff", source, reason, owned, { delayMs });
    this.schedule(delayMs);
  }

  private async launch(settings: Settings, signal: AbortSignal, source: Source) {
    const upstream = await resolveUpstream(settings);
    if (signal.aborted) throw new Error("Proxy disabled");
    this.state.upstreamSource = upstream.source;
    const port = await availablePort(this.port).catch(() => { throw new Error("Port unavailable"); });
    if (signal.aborted || this.disposed) throw new Error("Proxy disabled");
    const baseUrl = `http://${HOST}:${port}`;
    const env = {
      ...process.env,
      ...(process.platform === "win32" ? {} : {
        PATH: [process.env.PATH, join(homedir(), ".local", "bin")].filter(Boolean).join(delimiter),
      }),
      BILI_PARENT_PID: String(process.pid),
      BILI_STRICT_PORT: "1",
      BILI_LAUNCHER_LANE: "paseo",
      BILI_LAUNCH_TOKEN: "",
      BILI_LAUNCHER_MODEL_WINDOWS: settings.modelWindows,
      BILI_LAUNCHER_MODEL_MAX_OUTPUTS: settings.modelMaxOutputs,
      BILI_UPSTREAM_PROXY: upstream.url ?? "",
      BILI_UPSTREAM_PROXY_MODE: upstream.url ? "manual" : "direct",
    };
    const args = ["start", "--host", HOST, "--port", String(port), "--no-auto-update", "--no-passthrough"];
    let child: ChildProcess;
    try {
      // Keep the health PID and our child handle on the same process.
      const [command, ...prefix] = process.platform === "win32" ? windowsBili(settings.binary) : [settings.binary];
      child = spawn(command, [...prefix, ...args], { env, stdio: "ignore", shell: false, windowsHide: true });
    } catch {
      throw new Error("Cannot launch bili");
    }
    child.on("error", () => {}); // spawn failures are also reported via absent PID
    if (!child.pid) throw new Error("Cannot launch bili");
    const owned: Managed = {
      child, baseUrl, port, watch: new Watchdog(), exited: new AbortController(),
    };
    this.owned = owned;
    this.log("spawn", source, "launch", owned);
    child.once("exit", (exitCode, signal) => {
      if (this.owned !== owned) return;
      this.owned = undefined;
      this.configuredAt = undefined;
      owned.exited.abort();
      this.state.baseUrl = null;
      this.state.running = false;
      this.log("exit", owned.stopping ?? source, owned.stopping ? "expected" : "crash", owned, { exitCode, signal });
      if (!owned.stopping && !this.disposed) {
        this.state.error = "bili exited";
        this.retry(source, "crash", owned);
      }
    });
    return owned;
  }

  private async stop(source: Source) {
    this.cancelTimer();
    this.state.baseUrl = null;
    this.state.running = false;
    this.state.error = null;
    if (this.owned) await this.terminate(this.owned, source);
  }

  private async drain(owned: Managed, source: Source) {
    const signal = AbortSignal.any([this.shutdown.signal, owned.exited.signal]);
    const end = now() + this.timing.drainMs;
    while (!signal.aborted && now() < end) {
      const remaining = Math.ceil(end - now());
      const count = await readInFlight(owned.baseUrl, Math.min(remaining, this.timing.healthTimeoutMs), signal);
      if (signal.aborted) return;
      owned.watch.inFlight = count;
      if (count === 0) break;
      await pause(Math.min(200, end - now()), signal);
    }
    if (!signal.aborted) this.log("drain", source, owned.watch.inFlight === 0 ? "idle" : "deadline", owned);
  }

  private async terminate(owned: Managed, source: Source) {
    owned.stopping = source;
    if (source !== "stall" && !this.disposed) await this.drain(owned, source);
    const exited = owned.exited.signal;
    if (exited.aborted) return;
    const send = (signal: NodeJS.Signals) => {
      this.log("signal", this.disposed ? "dispose" : source, source, owned, { signal });
      // Only a child handle from spawn can receive signals, never a probed PID.
      owned.child.kill(signal);
    };
    send("SIGTERM");
    const end = now() + this.timing.termMs;
    if (!this.disposed) {
      await pause(this.timing.termMs, AbortSignal.any([this.shutdown.signal, exited]));
    }
    if (this.disposed && !exited.aborted) {
      await pause(Math.min(1250, end - now()), exited);
    }
    if (!exited.aborted) {
      send("SIGKILL");
      await new Promise<void>(resolve => exited.addEventListener("abort", () => resolve(), { once: true }));
    }
  }

  async dispose() {
    if (!this.disposed) {
      this.shutdown.abort();
      this.interrupt();
      void this.serial(() => this.stop("dispose"));
    }
    const done = new AbortController();
    try {
      // Retain the child handle and exit listener even if the OS cannot
      // immediately reap a SIGKILLed process within the plugin's deadline.
      await Promise.race([this.queue, pause(1800, done.signal)]);
    } finally {
      done.abort();
    }
  }

  private log(event: string, source: Source, reason: string, owned?: Managed,
      details?: { phase?: string; probeMs?: number; signal?: NodeJS.Signals | null; exitCode?: number | null; delayMs?: number }) {
    // Log only fixed categories and numeric evidence. No argv, env, URLs,
    // instance identifiers, response bodies or raw exceptions.
    console.info(JSON.stringify({
      time: new Date().toISOString(), component: "bili", event, source, reason,
      pid: owned?.child.pid ?? null,
      uptimeMs: owned ? Math.round(now() - owned.watch.bornAt) : null,
      failures: owned?.watch.failures ?? 0, scheduledFailures: owned?.watch.scheduledFailures ?? 0,
      inFlight: owned?.watch.inFlight ?? null, probeMs: owned?.watch.probeMs ?? null,
      healthTimeoutMs: this.timing.healthTimeoutMs, stallMs: this.timing.stallMs,
      ...details,
    }));
  }
}
