import { randomUUID } from "node:crypto";
import type { PluginSettings } from "@getpaseo/plugin/server";
import type { BiliInstallInput, BiliInstallState } from "../shared/bili-install.ts";
import type { settingsSchema } from "../shared/settings.ts";
import {
  BiliInstallError, compareBiliVersions, configuredBiliVersion, installBili, readLatestBili,
} from "./bili-release.ts";
import { readInFlight } from "./metrics.ts";
import type { ProxyManager } from "./proxy.ts";

const CHECK_MS = 8000;
const INSTALL_MS = 180_000;
const RETAIN_MS = 300_000;
type ErrorCode = NonNullable<BiliInstallState["error"]>;
type Versions = Pick<BiliInstallState, "current" | "latest" | "relation">;
const unknownVersions: Versions = { current: null, latest: null, relation: "unknown" };
type Job = { id: string; revision: string; expectedVersion?: string; state: BiliInstallState };

function versions(current: string | null, latest: string): Versions {
  if (!current) return { ...unknownVersions, latest };
  const order = compareBiliVersions(current, latest);
  return { current, latest, relation: order > 0 ? "ahead" : order < 0 ? "available" : "current" };
}

function failure(error: ErrorCode, { current, latest, relation } = unknownVersions): BiliInstallState {
  return { phase: "error", current, latest, relation, error };
}

function errorCode(error: unknown): ErrorCode {
  return error instanceof BiliInstallError ? error.code : "release";
}

// Host settings reads have no AbortSignal. Bound the caller even when a read
// stalls and pass the same cancellation through to the actual network/process work.
async function bounded<T>(parent: AbortSignal, ms: number, timeout: ErrorCode,
    run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  parent.throwIfAborted();
  const controller = new AbortController();
  const signal = AbortSignal.any([parent, controller.signal]);
  const timer = setTimeout(() => controller.abort(new BiliInstallError(timeout)), ms);
  const cancelled = Promise.withResolvers<never>();
  const abort = () => cancelled.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  try {
    return await Promise.race([run(signal), cancelled.promise]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abort);
  }
}

export function createBiliInstaller(
  settings: Pick<PluginSettings<typeof settingsSchema>, "read">,
  manager: Pick<ProxyManager, "snapshot">,
  opening: () => boolean,
  { latest = readLatestBili, install = installBili, inFlight = readInFlight } = {},
) {
  let generation = new AbortController();
  let job: Job | undefined;
  let expiry: NodeJS.Timeout | undefined;
  let starting = false;
  let installing: Promise<string> | undefined;

  async function readSettings(signal: AbortSignal, revision?: string) {
    const state = await bounded(signal, 2000, "settings", () => settings.read().catch(() => null));
    signal.throwIfAborted();
    if (state?.status !== "ready") throw new BiliInstallError("settings");
    if (state.values.mode !== "managed") throw new BiliInstallError("external");
    if (revision !== undefined && state.revision !== revision) throw new BiliInstallError("settings");
    return configuredBiliVersion(state.values.binary);
  }

  async function requireIdle(task: Job, signal: AbortSignal) {
    await readSettings(signal, task.revision);
    if (opening()) throw new BiliInstallError("busy");
    const before = manager.snapshot();
    if (!before.running && !before.baseUrl) return;
    // A health timeout can leave a live child serving existing connections.
    if (!before.running || !before.baseUrl) throw new BiliInstallError("busy");
    const count = await inFlight(before.baseUrl, 1600, signal);
    const after = manager.snapshot();
    if (count !== 0 || opening() || !after.running || before.baseUrl !== after.baseUrl) {
      throw new BiliInstallError("busy");
    }
  }

  async function run(task: Job, signal: AbortSignal) {
    const release = await latest(signal);
    signal.throwIfAborted();
    const info = versions(task.state.current, release.version);
    task.state = { ...task.state, ...info };
    if (task.expectedVersion !== undefined && release.version !== task.expectedVersion) {
      throw new BiliInstallError("changed");
    }
    if (info.relation === "ahead") throw new BiliInstallError("outdated");
    await requireIdle(task, signal);
    signal.throwIfAborted();
    // Keep the lock through installer cleanup even if the RPC already timed out.
    installing = install(release, signal);
    try {
      return await installing;
    } finally {
      installing = undefined;
    }
  }

  async function start(task: Job, signal: AbortSignal) {
    try {
      const binary = await bounded(signal, INSTALL_MS, "cancelled", s => run(task, s));
      signal.throwIfAborted();
      task.state = { ...task.state, phase: "installed", binary };
    } catch (error) {
      task.state = failure(errorCode(error), task.state);
    }
    if (job === task) {
      expiry = setTimeout(() => { job = undefined; }, RETAIN_MS);
      expiry.unref();
    }
  }

  async function status(id: string, signal: AbortSignal): Promise<BiliInstallState> {
    const task = job;
    if (!task || task.id !== id) return failure("cancelled");
    if (task.state.phase === "installed") {
      // Polling may resume long after installation. Revalidate at handoff,
      // before the client can save the new binary with its original revision.
      try {
        await bounded(signal, 4000, "busy", s => requireIdle(task, s));
        signal.throwIfAborted();
      } catch (error) {
        task.state = failure(errorCode(error), task.state);
      }
      if (job !== task) return failure("cancelled");
    }
    return { ...task.state, jobId: id };
  }

  async function handle(input: BiliInstallInput): Promise<BiliInstallState> {
    const { signal } = generation;
    if (signal.aborted) return failure("cancelled");
    if (input.action === "status") return status(input.jobId, signal);
    if (input.action !== "check") {
      if (input.action !== "install" || input.confirmed !== true || typeof input.revision !== "string") {
        return failure("cancelled");
      }
      if (starting || installing || job?.state.phase === "installing") return failure("busy");
      starting = true;
    }
    let current: string | null = null;
    try {
      current = await readSettings(signal, input.action === "install" ? input.revision : undefined);
      if (input.action === "check") {
        const release = await bounded(signal, CHECK_MS, "network", latest);
        return { phase: "ready", ...versions(current, release.version) };
      }
      signal.throwIfAborted();
      clearTimeout(expiry);
      const id = randomUUID();
      const state: BiliInstallState = { ...unknownVersions, current, phase: "installing", jobId: id };
      job = { id, revision: input.revision, expectedVersion: input.expectedVersion, state };
      void start(job, signal);
      return state;
    } catch (error) {
      return failure(errorCode(error), { ...unknownVersions, current });
    } finally {
      if (input.action === "install") starting = false;
    }
  }

  function settingsChanged() {
    if (generation.signal.aborted) return;
    generation.abort(new BiliInstallError("settings"));
    generation = new AbortController();
    if (job?.state.phase === "installed") job.state = failure("settings", job.state);
  }

  async function dispose() {
    generation.abort(new BiliInstallError("cancelled"));
    clearTimeout(expiry);
    job = undefined;
    const pending = installing;
    if (pending) {
      await bounded(new AbortController().signal, 2000, "cancelled", () => pending).catch(() => {});
    }
  }

  return { handle, settingsChanged, dispose };
}
