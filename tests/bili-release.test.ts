import assert from "node:assert/strict";
import childProcess, { type ExecFileOptionsWithStringEncoding } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod, lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, win32 } from "node:path";
import test, { type TestContext } from "node:test";
import {
  BiliInstallError, compareBiliVersions, configuredBiliVersion, installBili, readLatestBili,
} from "../server/bili-release.ts";
import lock from "../server/bili-runtime/package-lock.json" with { type: "json" };
import manifest from "../server/bili-runtime/package.json" with { type: "json" };

const bytes = "synthetic maintenance package";
const sha256 = createHash("sha256").update(bytes).digest("hex");
const signal = new AbortController().signal;
const windows = process.platform === "win32";
const key = "node_modules/billion-context";
const version = "0.1.220-10";

function release(build = version) {
  const [base, revision] = build.split("-");
  const tag_name = "paseo-" + build;
  const name = "billion-context-" + base + "-paseo." + revision + ".tgz";
  const url = "https://github.com/kogekiplay/billion-context/releases/download/" + tag_name + "/" + name;
  return {
    draft: false, prerelease: false, published_at: "2026-12-01T00:00:00Z", tag_name,
    assets: [{ name, state: "uploaded", digest: "sha256:" + sha256, size: bytes.length, browser_download_url: url }],
  };
}

const pkg = { version, sha256, size: bytes.length, url: release().assets[0].browser_download_url };

test("configured builds come from documented manual or plugin paths, without running them", () => {
  const manual = "/Users/example/.local/share/paseo-bili/0.1.219-15/node_modules/.bin/bili";
  const win = "C:/Users/example/AppData/Local/PaseoBili/0.1.219-15/node_modules/billion-context/dist/index.js";
  for (const binary of [manual, win, win32.normalize(win), manual.replace("bili/0.", "bili/plugin/0.")]) {
    assert.equal(configuredBiliVersion(binary), "0.1.219-15");
  }
  for (const binary of ["bili", "/usr/local/bin/bili", manual + ".other", manual.replace("-15", "-15-rc"),
    manual.replace("-15", ""), manual.replace(".local/share/", ""), manual.replace("example", ".."),
    win.replace("PaseoBili", "other"), "relative/" + manual]) {
    assert.equal(configuredBiliVersion(binary), null);
  }
  assert.ok(compareBiliVersions("0.1.219-15", "0.1.219-8") > 0);
  assert.ok(compareBiliVersions("1.10.0-3", "1.9.100-20") > 0);
  assert.ok(compareBiliVersions("1.0.0-9007199254740993", "1.0.0-9007199254740992") > 0);
  assert.ok(compareBiliVersions("0.9.100-20", "1.0.0-1") < 0);
  assert.equal(compareBiliVersions(version, version), 0);
});

test("check reads only fixed GitHub API pages and orders published stable builds numerically", async t => {
  const first = [
    { ...release("9.1.1-4"), draft: true }, { ...release("9.1.1-5"), prerelease: true },
    { ...release("9.1.1-6"), published_at: null }, { ...release(), tag_name: "v9.1.1" },
    release("0.1.220-9"), release("0.1.219-99"), release("0.1.220-99-beta"), release("0.01.220-9"),
  ];
  const fetch = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(init.redirect, "manual");
    assert.match(url, /^https:\/\/api\.github\.com\/repos\/kogekiplay\/billion-context\/releases\?per_page=100&page=[12]$/);
    return Response.json(url.endsWith("1") ? [...first, ...Array(100 - first.length).fill(release("0.0.1-1"))] : [release()]);
  });
  assert.deepEqual(await readLatestBili(signal), pkg);
  assert.equal(fetch.mock.callCount(), 2);
});

test("a missing or ambiguous newest asset, API error or missing digest never selects an older build", async t => {
  const latest = release();
  const asset = latest.assets[0];
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  for (const assets of [[], [asset, asset], [{ ...asset, name: "wrong.tgz" }], [{ ...asset, state: "open" }],
    [{ ...asset, browser_download_url: pkg.url + "?redirect" }], [{ ...asset, browser_download_url: "https://example.org/" }],
    [{ ...asset, digest: null }], [{ ...asset, digest: "sha256:" }], [{ ...asset, size: 0 }], [{ ...asset, size: 2 ** 29 }]]) {
    fetch.mock.mockImplementationOnce(async () => Response.json([release("0.1.219-8"), { ...latest, assets }]));
    await assert.rejects(readLatestBili(signal), BiliInstallError);
  }
  for (const response of [Response.json([]), new Response("bad json"), new Response("a".repeat(2 ** 21 + 1))]) {
    fetch.mock.mockImplementationOnce(async () => response);
    await assert.rejects(readLatestBili(signal), { code: "release" });
  }
  fetch.mock.mockImplementationOnce(async () => new Response("private detail", { status: 403 }));
  await assert.rejects(readLatestBili(signal), { code: "network", message: "network" });
  await assert.rejects(readLatestBili(AbortSignal.abort()), { code: "cancelled" });
});

test("the standalone runtime lock pins all public dependencies and contains only a relative local tarball", () => {
  assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
  assert.deepEqual(manifest.dependencies, { "billion-context": "file:bili.tgz" });
  assert.equal(lock.packages[key].resolved, "file:bili.tgz");
  assert.equal(lock.packages[key].version, "0.1.219");
  assert.equal(Object.keys(lock.packages).length, 93);
  for (const [name, entry] of Object.entries(lock.packages)) {
    if (!name || !("resolved" in entry)) continue;
    if (name !== key) assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\/[^?#]+\.tgz$/);
    assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/);
  }
});

// Simulate npm only. Real isolated Node processes run the preflight and synthetic --version.
const npm = String.raw`
const fs = require("node:fs");
const [mode, command, ...args] = process.argv.slice(1);
if (command === "--version") {
  console.log("11.0.0");
  process.exit(0);
}
if (mode === "fail") process.exit(1);
if (mode === "wait") {
  setInterval(() => {}, 1000);
} else {
  const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
  const expected = lock.packages["node_modules/billion-context"];
  const dir = "node_modules/billion-context";
  fs.mkdirSync(dir + "/dist", { recursive: true });
  const pkg = {
    name: "billion-context", version: expected.version, bin: { ...expected.bin, bili: "./dist/index.js" },
    dependencies: expected.dependencies, optionalDependencies: expected.optionalDependencies,
  };
  if (mode === "name") pkg.name = "other";
  if (mode === "version") pkg.version = "0.0.0";
  if (mode === "bin") pkg.bin.bili = "../elsewhere.js";
  if (mode === "deps") pkg.dependencies.mysql2 = "*";
  fs.writeFileSync(dir + "/package.json", JSON.stringify(pkg));
  const banner = mode === "banner" ? "0.1.2200" : pkg.version;
  const shebang = mode === "shebang" ? "#!/bin/false" : "#!/usr/bin/env node";
  fs.writeFileSync(dir + "/dist/index.js", shebang + "\nconsole.log('" + banner + " (1234abcd)\\nbuilt today')\n",
    { mode: 0o755 });
  if (process.platform !== "win32") {
    fs.mkdirSync("node_modules/.bin");
    fs.symlinkSync(mode === "link" ? "/bin/false" : "../billion-context/dist/index.js", "node_modules/.bin/bili");
  }
}
`;

async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "bili tests & "));
  const saved = { HOME: process.env.HOME, LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.LOCALAPPDATA = process.env.USERPROFILE = home;
  const root = windows ? join(home, "PaseoBili") : join(home, ".local/share/paseo-bili");
  const managed = join(root, "plugin");
  const target = join(managed, version);
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(bytes));
  const state = { mode: "ok", started: Promise.withResolvers<void>() };
  const exec = childProcess.execFile;
  const calls: { command: string; args: string[]; options: ExecFileOptionsWithStringEncoding }[] = [];
  const mock = t.mock.method(childProcess, "execFile", (command: string, args: string[], options: ExecFileOptionsWithStringEncoding,
      callback: (error: Error | null, output: string) => void) => {
    calls.push({ command, args, options });
    const npmArgs = windows ? args.slice(1) : args;
    if (command === "npm" || basename(args[0]) === "npm-cli.js") {
      if (npmArgs[0] === "ci") state.started.resolve();
      return exec(process.execPath, ["-e", npm, "--", state.mode, ...npmArgs], options, callback);
    }
    return exec(command, args, options, callback);
  });
  syncBuiltinESMExports();
  t.after(async () => {
    mock.mock.restore();
    syncBuiltinESMExports();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(home, { recursive: true, force: true });
  });
  return { root, managed, target, fetch, state, calls };
}

test("a verified package is staged privately, installed with the locked graph and reused without executing old code", async t => {
  const { root, managed, target, calls, fetch } = await fixture(t);
  const manual = join(root, version);
  await mkdir(manual, { recursive: true, mode: 0o700 });
  await writeFile(join(manual, "keep"), "manual");
  fetch.mock.mockImplementationOnce(async () => Response.redirect("https://release-assets.githubusercontent.com/fixed"));
  const path = await installBili(pkg, signal);
  assert.equal(path, join(target, windows ? key + "/dist/index.js" : "node_modules/.bin/bili"));
  assert.equal(configuredBiliVersion(path), version);
  assert.equal(await readFile(join(manual, "keep"), "utf8"), "manual");
  assert.deepEqual(await readdir(managed), [version]);
  if (!windows) {
    assert.equal((await lstat(target)).mode & 0o777, 0o700);
    assert.equal((await lstat(join(target, "bili.tgz"))).mode & 0o777, 0o600);
  }
  const result = JSON.parse(await readFile(join(target, "package-lock.json"), "utf8"));
  const expected = structuredClone(lock);
  expected.packages[key].version = "0.1.220";
  expected.packages[key].integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");
  assert.deepEqual(result, expected);
  const ci = calls.find(call => call.args.includes("ci"));
  assert.ok(ci);
  const { command, args, options } = ci;
  if (windows) {
    assert.equal(command, process.execPath);
    assert.equal(args[0], join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js"));
  } else assert.equal(command, "npm");
  assert.equal(options.shell, false);
  const prefix = args[args.indexOf("--prefix") + 1];
  assert.equal(prefix, options.cwd);
  assert.equal(dirname(dirname(prefix)), await realpath(managed));
  for (const flag of ["--ignore-scripts", "--no-audit", "--no-fund", "--global=false"]) assert.ok(args.includes(flag));
  assert.equal(await installBili(pkg, signal), path);
  assert.equal(fetch.mock.callCount(), 2);
  assert.equal(calls.length, 4);
  await writeFile(join(target, key, "dist/extra.js"), "tampered");
  await assert.rejects(installBili(pkg, signal), { code: "integrity" });
  assert.equal(calls.length, 4);
});

test("disallowed sources, redirections, partial or oversized bodies and wrong hashes fail before npm ci", async t => {
  const { fetch, managed, calls } = await fixture(t);
  await assert.rejects(installBili({ ...pkg, url: "https://example.org" }, signal), { code: "release" });
  await assert.rejects(installBili({ ...pkg, version: "../elsewhere" }, signal), { code: "release" });
  assert.equal(fetch.mock.callCount(), 0);
  for (const url of ["http://release-assets.githubusercontent.com/x", "https://release-assets.githubusercontent.com.evil.org/x",
    "https://user@objects.githubusercontent.com/x", "https://github.com/other/artifact"]) {
    fetch.mock.mockImplementationOnce(async () => Response.redirect(url));
    await assert.rejects(installBili(pkg, signal), { code: "release" });
  }
  for (const body of [bytes.slice(1), bytes + "!", "z".repeat(bytes.length)]) {
    fetch.mock.mockImplementationOnce(async () => new Response(body));
    await assert.rejects(installBili(pkg, signal), { code: "integrity" });
  }
  // Even a matching GitHub response cannot substitute the reviewed -8 artifact.
  await assert.rejects(installBili({
    ...pkg, version: "0.1.219-8", url: release("0.1.219-8").assets[0].browser_download_url,
  }, signal), { code: "integrity" });
  assert.equal(calls.some(c => c.args.includes("ci")), false);
  assert.deepEqual(await readdir(managed), []);
});

test("bad installed metadata is rejected before running the entry, and version failures discard only staging", async t => {
  const { state, managed, calls } = await fixture(t);
  await mkdir(join(managed, ".install-other"), { recursive: true, mode: 0o700 });
  for (const mode of ["fail", "name", "version", "bin", "deps", ...(windows ? [] : ["link", "shebang"])]) {
    state.mode = mode;
    await assert.rejects(installBili(pkg, signal), { code: mode === "fail" ? "npm" : "verify" });
  }
  assert.ok(calls.every(call => !call.args.some(arg => arg.endsWith("index.js"))));
  state.mode = "banner";
  await assert.rejects(installBili(pkg, signal), { code: "verify" });
  assert.deepEqual(await readdir(managed), [".install-other"]);
});

test("cancellation terminates pending npm and preserves settings errors", async t => {
  const { state, managed, fetch } = await fixture(t);
  await assert.rejects(installBili(pkg, AbortSignal.abort()), { code: "cancelled" });
  assert.equal(fetch.mock.callCount(), 0);
  state.mode = "wait";
  const controller = new AbortController();
  const pending = installBili(pkg, controller.signal);
  await state.started.promise;
  controller.abort(new BiliInstallError("settings"));
  await assert.rejects(pending, { code: "settings" });
  assert.deepEqual(await readdir(managed), []);
});

test("a pre-existing version directory is never overwritten or executed", async t => {
  const { target, managed, fetch, calls } = await fixture(t);
  await mkdir(target, { recursive: true, mode: 0o700 });
  await writeFile(join(target, "keep"), "untouched");
  await assert.rejects(installBili(pkg, signal), BiliInstallError);
  assert.equal(await readFile(join(target, "keep"), "utf8"), "untouched");
  if (!windows) {
    await chmod(managed, 0o755);
    await assert.rejects(installBili(pkg, signal), { code: "filesystem" });
    await chmod(managed, 0o700);
    await rm(target, { recursive: true });
    await symlink(tmpdir(), target);
    await assert.rejects(installBili(pkg, signal), { code: "filesystem" });
  }
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(calls.length, 0);
});
