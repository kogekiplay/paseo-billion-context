import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  access, lstat, mkdir, mkdtemp, readdir, readFile, readlink, realpath, rename, rm, writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import type { BiliInstallState } from "../shared/bili-install.ts";
import manifest from "./bili-runtime/package.json" with { type: "json" };
import runtimeLock from "./bili-runtime/package-lock.json" with { type: "json" };
import { windowsNode } from "./windows.ts";

export type BiliRelease = { version: string; url: string; sha256: string; size: number };
type ErrorCode = NonNullable<BiliInstallState["error"]>;

export class BiliInstallError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(code);
    this.code = code;
  }
}

const repo = "kogekiplay/billion-context";
const maxPackageBytes = 32 * 1024 * 1024;
const packageKey = "node_modules/billion-context";
const lockedBili = runtimeLock.packages[packageKey];
const windows = process.platform === "win32";
const entry = "node_modules/billion-context/dist/index.js";
const binary = windows ? entry : "node_modules/.bin/bili";
const receipt = ".paseo-bili.json";

function validVersion(version: string) {
  return typeof version === "string" && version.length <= 80
    && /^\d+\.\d+\.\d+-\d+$/.test(version) && !/(^|[.-])0\d/.test(version);
}

export function compareBiliVersions(a: string, b: string): number {
  if (!validVersion(a) || !validVersion(b)) throw new BiliInstallError("release");
  const left = a.split(/[.-]/);
  const right = b.split(/[.-]/);
  for (let i = 0; i < left.length; i++) {
    if (left[i].length !== right[i].length) return left[i].length - right[i].length;
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

// Reading a setting must never execute or even open an arbitrary configured path.
export function configuredBiliVersion(binary: string): string | null {
  if (/[\0\r\n]|(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(binary)) return null;
  const path = binary.replaceAll("\\", "/");
  const prefix = /^[a-z]:\//i.test(path)
    ? /^[a-z]:\/(?:.*\/)?PaseoBili\/(?:plugin\/)?([^/]+)\/node_modules\/(?:billion-context\/dist\/index\.js|\.bin\/bili(?:\.cmd)?)$/i
    : /^~?\/(?:.*\/)?\.local\/share\/paseo-bili\/(?:plugin\/)?([^/]+)\/node_modules\/(?:\.bin\/bili|billion-context\/dist\/index\.js)$/;
  const version = prefix.exec(path)?.[1];
  return version && validVersion(version) ? version : null;
}

function assetName(version: string) {
  if (!validVersion(version)) throw new BiliInstallError("release");
  const [base, build] = version.split("-");
  return "billion-context-" + base + "-paseo." + build + ".tgz";
}

function validateRelease(release: BiliRelease) {
  const name = assetName(release.version);
  if (release.url !== "https://github.com/" + repo + "/releases/download/paseo-" + release.version + "/" + name) {
    throw new BiliInstallError("release");
  }
  if (!/^[a-f0-9]{64}$/.test(release.sha256) || !Number.isSafeInteger(release.size)
      || release.size < 1 || release.size > maxPackageBytes) throw new BiliInstallError("integrity");
  return release;
}

function failure(signal: AbortSignal, error: unknown, fallback: ErrorCode) {
  if (signal.aborted) {
    return signal.reason instanceof BiliInstallError ? signal.reason : new BiliInstallError("cancelled");
  }
  return error instanceof BiliInstallError ? error : new BiliInstallError(fallback);
}

// The API never redirects. Only a canonical release URL may hand off to GitHub's asset CDN.
async function getBytes(url: string, signal: AbortSignal, size?: number) {
  const limit = size ?? 2 * 1024 * 1024;
  const invalid = size ? "integrity" : "release";
  try {
    for (let redirects = 0; redirects <= 3; redirects++) {
      signal.throwIfAborted();
      const response = await fetch(url, {
        redirect: "manual", signal, credentials: "omit",
        headers: {
          "User-Agent": "paseo-billion-context", "Accept-Encoding": "identity",
          Accept: size ? "application/octet-stream" : "application/vnd.github+json",
        },
      });
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        if (!size || ![301, 302, 303, 307, 308].includes(response.status)) throw new BiliInstallError("network");
        const next = URL.parse(response.headers.get("location") ?? "");
        if (!next || next.protocol !== "https:" || next.username || next.password || ![
          "https://release-assets.githubusercontent.com", "https://objects.githubusercontent.com",
        ].includes(next.origin)) throw new BiliInstallError("release");
        url = next.href;
        continue;
      }
      const reader = response.body.getReader();
      try {
        const length = response.headers.get("content-length");
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > limit || (size && Number(length) !== size))) {
          throw new BiliInstallError(invalid);
        }
        const bytes = Buffer.allocUnsafe(limit);
        let offset = 0;
        while (true) {
          const { done, value } = await reader.read();
          signal.throwIfAborted();
          if (done) break;
          if (offset + value.length > limit) throw new BiliInstallError(invalid);
          bytes.set(value, offset);
          offset += value.length;
        }
        if (size && offset !== size) throw new BiliInstallError("integrity");
        return bytes.subarray(0, offset);
      } finally {
        await reader.cancel().catch(() => {});
      }
    }
    throw new BiliInstallError("release");
  } catch (error) {
    throw failure(signal, error, "network");
  }
}

const releases = z.array(z.object({
  tag_name: z.string(), draft: z.boolean(), prerelease: z.boolean(),
  published_at: z.iso.datetime().nullable(), assets: z.unknown(),
})).max(100);
const assets = z.array(z.object({
  name: z.string(), state: z.string(), browser_download_url: z.string(),
  digest: z.string().nullable().optional(), size: z.number(),
}));

export async function readLatestBili(signal: AbortSignal): Promise<BiliRelease> {
  const timed = AbortSignal.any([signal, AbortSignal.timeout(7500)]);
  let latest: { version: string; assets: unknown } | undefined;
  try {
    for (let page = 1; page <= 5; page++) {
      const url = "https://api.github.com/repos/" + repo + "/releases?per_page=100&page=" + page;
      const bytes = await getBytes(url, timed);
      const items = releases.parse(JSON.parse(bytes.toString("utf8")));
      for (const item of items) {
        if (item.draft || item.prerelease || !item.published_at || !item.tag_name.startsWith("paseo-")) continue;
        const version = item.tag_name.slice("paseo-".length);
        if (validVersion(version) && (!latest || compareBiliVersions(version, latest.version) > 0)) {
          latest = { version, assets: item.assets };
        }
      }
      if (items.length < 100) break;
      if (page === 5) throw new BiliInstallError("release");
    }
    // Validate *after* selection. A broken newest build must never select an older one.
    if (!latest) throw new BiliInstallError("release");
    const { version } = latest;
    const matches = assets.parse(latest.assets).filter(asset => asset.name === assetName(version));
    if (matches.length !== 1 || matches[0].state !== "uploaded") throw new BiliInstallError("release");
    const { browser_download_url: url, digest, size } = matches[0];
    if (!digest?.startsWith("sha256:")) throw new BiliInstallError("integrity");
    return validateRelease({ version, url, size, sha256: digest.slice("sha256:".length) });
  } catch (error) {
    if (timed.aborted && !signal.aborted) throw new BiliInstallError("network");
    throw failure(signal, error, "release");
  }
}

async function installRoot() {
  const data = windows ? process.env.LOCALAPPDATA : homedir();
  if (!data || !isAbsolute(data) || (windows && !/^[a-z]:[\\/]/i.test(data))) {
    throw new BiliInstallError("filesystem");
  }
  let root = data;
  for (const part of windows ? ["PaseoBili", "plugin"] : [".local", "share", "paseo-bili", "plugin"]) {
    root = join(root, part);
    await mkdir(root, { mode: 0o700 }).catch(error => {
      if (error.code !== "EEXIST") throw error;
    });
    const stat = await lstat(root);
    if (!stat.isDirectory() || (!windows && (stat.uid !== process.getuid!()
        || (stat.mode & (part === "plugin" ? 0o077 : 0o022)) !== 0))) {
      throw new BiliInstallError("filesystem");
    }
  }
  return root;
}

function childEnv(home: string): NodeJS.ProcessEnv {
  const paths = (process.env.PATH ?? "").split(delimiter)
    .filter(path => isAbsolute(path) && resolve(path) !== process.cwd());
  if (!windows) paths.push(join(homedir(), ".local", "bin"));
  const env: NodeJS.ProcessEnv = {
    PATH: paths.join(delimiter), HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home,
    APPDATA: home, LOCALAPPDATA: home, npm_config_cache: join(home, "cache"),
  };
  for (const key of ["SystemRoot", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "NODE_EXTRA_CA_CERTS"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

// Wait for the child to exit before removing its cwd, including when the plugin is disposed.
function run(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv,
    signal: AbortSignal, timeout: number, code: "npm" | "verify") {
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    const child = execFile(command, args, {
      cwd, env, timeout, shell: false, windowsHide: true, killSignal: "SIGKILL", maxBuffer: 256 * 1024,
    }, (error, stdout) => {
      signal.removeEventListener("abort", abort);
      if (error || signal.aborted) reject(failure(signal, error, code));
      else resolve(stdout.trimEnd());
    });
    const abort = () => child.kill("SIGKILL");
    signal.addEventListener("abort", abort, { once: true });
  });
}

async function tools(cwd: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  try {
    const node = windows ? windowsNode() : "node";
    const npm = windows ? node : "npm";
    const prefix = windows ? [join(dirname(node), "node_modules", "npm", "bin", "npm-cli.js")] : [];
    const version = await run(node, ["--version"], cwd, env, signal, 5000, "npm");
    const match = /^v(\d+)\.(\d+)\.\d+$/.exec(version);
    if (!match || +match[1] < 22 || (+match[1] === 22 && +match[2] < 18)) throw new BiliInstallError("npm");
    const npmVersion = await run(npm, [...prefix, "--version"], cwd, env, signal, 5000, "npm");
    if (!/^\d+\.\d+\.\d+$/.test(npmVersion)) throw new BiliInstallError("npm");
    return { node, npm, prefix };
  } catch (error) {
    throw failure(signal, error, "npm");
  }
}

async function download(release: BiliRelease, signal: AbortSignal) {
  const timed = AbortSignal.any([signal, AbortSignal.timeout(30_000)]);
  const bytes = await getBytes(release.url, timed, release.size).catch(error => {
    if (timed.aborted && !signal.aborted) throw new BiliInstallError("network");
    throw error;
  });
  if (createHash("sha256").update(bytes).digest("hex") !== release.sha256) throw new BiliInstallError("integrity");
  const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
  if (release.version === "0.1.219-8" && integrity !== lockedBili.integrity) throw new BiliInstallError("integrity");
  return { bytes, integrity };
}

async function verifyPackage(dir: string, version: string) {
  const pkg = join(dir, packageKey);
  const file = join(dir, entry);
  try {
    for (const path of [join(dir, "node_modules"), pkg, join(pkg, "dist")]) {
      if (!(await lstat(path)).isDirectory()) throw new BiliInstallError("verify");
    }
    const meta = join(pkg, "package.json");
    const stat = await lstat(meta);
    if (!stat.isFile() || stat.size > 128 * 1024 || !(await lstat(file)).isFile()) throw new BiliInstallError("verify");
    const installed = JSON.parse(await readFile(meta, "utf8"));
    const bin = Object.fromEntries(Object.entries(installed.bin).map(([key, target]) =>
      [key, typeof target === "string" ? target.replace(/^\.\//, "") : null]));
    if (installed.name !== "billion-context" || installed.version !== version.split("-")[0]
        || !isDeepStrictEqual(bin, lockedBili.bin)
        || !isDeepStrictEqual(installed.dependencies, lockedBili.dependencies)
        || !isDeepStrictEqual(installed.optionalDependencies, lockedBili.optionalDependencies)
        || installed.peerDependencies || installed.bundleDependencies || installed.bundledDependencies) {
      throw new BiliInstallError("verify");
    }
    if (!windows) {
      if (!(await lstat(join(dir, "node_modules/.bin"))).isDirectory()
          || await readlink(join(dir, binary)) !== "../billion-context/dist/index.js") {
        throw new BiliInstallError("verify");
      }
      await access(file, constants.X_OK);
    }
  } catch {
    throw new BiliInstallError("verify");
  }
}

// Bili imports chunks and transitive dependencies. Cover the complete tree, including bin
// link targets, so an existing entry point alone can never qualify a directory for reuse.
async function treeHash(root: string, signal: AbortSignal) {
  const hash = createHash("sha256");
  const launcher = join(root, entry);
  let remaining = 384 * 1024 * 1024;
  let count = 0;
  async function visit(dir: string) {
    const names = await readdir(dir);
    for (const name of names.sort()) {
      signal.throwIfAborted();
      if (dir === root && name === receipt) continue;
      if (++count > 50_000) throw new BiliInstallError("verify");
      const path = join(dir, name);
      const stat = await lstat(path);
      hash.update(name + "\0");
      if (stat.isDirectory()) {
        hash.update("directory\0");
        await visit(path);
        hash.update("end\0");
      } else if (stat.isSymbolicLink() && basename(dir) === ".bin") {
        const target = await readlink(path);
        if (isAbsolute(target) || !resolve(dir, target).startsWith(join(root, "node_modules") + sep)) {
          throw new BiliInstallError("verify");
        }
        hash.update("link\0" + target + "\0");
      } else {
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > remaining) throw new BiliInstallError("verify");
        remaining -= stat.size;
        const bytes = await readFile(path, { signal });
        // POSIX managed launches execute the npm symlink directly, unlike the Node probe.
        if (!windows && path === launcher && !bytes.subarray(0, 32).toString().startsWith("#!/usr/bin/env node\n")) {
          throw new BiliInstallError("verify");
        }
        hash.update("file\0" + bytes.length + "\0");
        hash.update(bytes);
      }
    }
  }
  await visit(root);
  return hash.digest("hex");
}

function proof(release: BiliRelease, hash: string) {
  const lock = createHash("sha256").update(JSON.stringify(runtimeLock)).digest("hex");
  return JSON.stringify({ version: release.version, sha256: release.sha256, size: release.size, lock, hash });
}

async function reuse(dir: string, release: BiliRelease, signal: AbortSignal) {
  const existing = await lstat(dir).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!existing) return false;
  if (!existing.isDirectory() || (!windows && (existing.uid !== process.getuid!() || existing.mode & 0o077))) {
    throw new BiliInstallError("filesystem");
  }
  const file = join(dir, receipt);
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 1024
      || (!windows && (stat.uid !== process.getuid!() || stat.mode & 0o077))) throw new BiliInstallError("verify");
  const saved = await readFile(file, "utf8");
  await verifyPackage(dir, release.version);
  if (saved !== proof(release, await treeHash(dir, signal))) throw new BiliInstallError("integrity");
  return true;
}

export async function installBili(release: BiliRelease, signal: AbortSignal): Promise<string> {
  let work: string | undefined;
  try {
    signal.throwIfAborted();
    release = validateRelease({ ...release });
    const root = await installRoot();
    const target = join(root, release.version);
    const result = join(target, binary);
    if (await reuse(target, release, signal)) return result;
    // npm ci compares the physical cwd with --prefix. Resolve aliases such as /var on macOS
    // before staging, or npm may treat the project itself as a missing lockfile dependency.
    work = await mkdtemp(join(await realpath(root), ".install-"));
    const dir = join(work, "runtime");
    await mkdir(dir, { mode: 0o700 });
    const env = childEnv(work);
    const { node, npm, prefix } = await tools(dir, env, signal);
    const { bytes, integrity } = await download(release, signal);
    // Only the authenticated local tarball may change. Keep the registry dependency graph
    // identical to the reviewed runtime lock for all compatible maintenance builds.
    const lock = structuredClone(runtimeLock);
    lock.packages[packageKey].version = release.version.split("-")[0];
    lock.packages[packageKey].integrity = integrity;
    await writeFile(join(dir, "bili.tgz"), bytes, { mode: 0o600, signal });
    await writeFile(join(dir, "package.json"), JSON.stringify(manifest), { mode: 0o600, signal });
    await writeFile(join(dir, "package-lock.json"), JSON.stringify(lock), { mode: 0o600, signal });
    await run(npm, [...prefix, "ci", "--prefix", dir, "--ignore-scripts", "--no-audit", "--no-fund",
      "--global=false", "--workspaces=false", "--include=prod", "--include=optional",
      "--registry=https://registry.npmjs.org", "--replace-registry-host=never",
    ], dir, env, signal, 100_000, "npm");
    await verifyPackage(dir, release.version);
    const hash = await treeHash(dir, signal);
    const output = await run(node, [join(dir, entry), "--version"], dir, env, signal, 10_000, "verify");
    const banner = /^(\d+\.\d+\.\d+) \(([a-f0-9]{8})\)$/.exec(output.split(/\r?\n/, 1)[0]);
    if (!banner || banner[1] !== release.version.split("-")[0]
        || (release.version === "0.1.219-8" && banner[2] !== "b5f65254")) throw new BiliInstallError("verify");
    await writeFile(join(dir, receipt), proof(release, hash), { mode: 0o600, flag: "wx", signal });
    if (!await reuse(target, release, signal)) {
      signal.throwIfAborted();
      await rename(dir, target);
    }
    return result;
  } catch (error) {
    throw failure(signal, error, "filesystem");
  } finally {
    if (work) await rm(work, { recursive: true, force: true, maxRetries: 3 }).catch(error => {
      throw failure(signal, error, "filesystem");
    });
  }
}
