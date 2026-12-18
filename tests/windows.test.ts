import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, win32 } from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import { claudeLaunch, cliLaunch, codexLaunch, directCodex } from "../server/launch.ts";
import { windowsBili, windowsNode, windowsProgram } from "../server/windows.ts";

const base = "http://127.0.0.1:8787";
const cwd = "D:\\项目\\workspace";
const prefix = "C:\\Users\\示例 用户\\AppData\\Roaming\\npm";
const node = "C:\\Program Files\\nodejs\\node.exe";
const index = win32.join(prefix, "node_modules/billion-context/dist/index.js");

function host(env: NodeJS.ProcessEnv, ...files: string[]) {
  const known = new Set(files.map(file => file.toLowerCase()));
  return {
    env, cwd, path: win32, execPath: "C:\\Paseo Desktop\\Paseo.exe",
    isFile: (file: string) => known.has(file.toLowerCase()),
  };
}

test("managed Windows launch owns bili.exe or the actual Node process, never cmd", () => {
  const shim = win32.join(prefix, "bili.cmd");
  const exe = win32.join(prefix, "bili.exe");
  const env = { Path: ';"' + prefix + '";' + win32.dirname(node) };
  assert.deepEqual(windowsBili("bili", host(env, exe, shim, index)), [exe]);
  const system = host(env, shim, index, node);
  for (const binary of ["bili", shim, index, index.replaceAll("\\", "/")]) {
    assert.deepEqual(windowsBili(binary, system), [node, index]);
  }
  const custom = "D:\\我的工具\\Local Bili.JS";
  assert.deepEqual(windowsBili(custom, host(env, custom, node)), [node, custom]);
  assert.throws(() => windowsBili(shim, host(env, shim, node)));
  assert.throws(() => windowsBili(shim, host(env, shim, index)));
});

test("private bili bin shim finds the prefix package only after checking the shim directory", () => {
  const bin = win32.join(prefix, "bin");
  const shim = win32.join(bin, "bili.cmd");
  const local = win32.join(bin, "node_modules/billion-context/dist/index.js");
  const env = { Path: bin + ";" + win32.dirname(node) };
  for (const binary of ["bili", shim, win32.join(bin, "bili")]) {
    assert.deepEqual(windowsBili(binary, host(env, shim, index, node)), [node, index]);
    assert.deepEqual(windowsBili(binary, host(env, shim, index, local, node)), [node, local]);
  }
  assert.throws(() => windowsBili(shim, host(env, index, node)));
  assert.throws(() => windowsBili("bili", { ...host(env, shim, index, node), cwd: prefix }));
  const other = win32.join(prefix, "scripts/bili.cmd");
  assert.throws(() => windowsBili(other, host(env, other, index, node)));
});

test("standard npm prefixes, host Node and mixed-case environment names", () => {
  const env = { AppData: win32.dirname(prefix), ProgramFiles: "C:\\Program Files" };
  assert.deepEqual(windowsBili("bili", host(env, index, node)), [node, index]);
  const global = win32.join(win32.dirname(node), "node_modules/billion-context/dist/index.js");
  assert.deepEqual(windowsBili("bili", host(env, node, global)), [node, global]);
  const runtime = "D:\\运行时\\NODE.EXE";
  assert.equal(windowsNode({ ...host(env, node), execPath: runtime }), runtime);
  assert.equal(windowsNode(host({ pAtH: win32.dirname(node) }, node)), node);
});

test("no cwd, relative PATH, drive-relative, shell or arbitrary script lookup", () => {
  const env = { PATH: ["", ".", "bin", "D:bin", "\\bin", cwd.toUpperCase() + "\\", "D:\\项目\\workspace\\."].join(";") };
  const unsafe = { ...host(env), isFile: () => true };
  assert.throws(() => windowsNode(unsafe));
  for (const command of ["bili", "bili.js", "./bili.exe", "C:foo.exe", "\\bili.exe",
    "C:\\bin\\unknown.cmd", "C:\\bin\\bili.ps1", "C:\\bin\\bili.bat", "C:\\bin\\bili.exe:other.js"]) {
    assert.throws(() => windowsBili(command, unsafe));
  }
  for (const command of ["codex", "codex.cmd", "C:\\bin\\other.cmd", "C:\\bin\\codex.js", "claude.cmd",
    "C:\\Windows\\System32\\cmd.exe"]) {
    assert.throws(() => windowsProgram("codex", command, unsafe));
  }
});

test("only known npm provider targets are resolved, including local .bin shims", () => {
  const dir = win32.join(prefix, "node_modules/.bin");
  const env = { PATH: dir };
  for (const [tool, entry] of [
    ["codex", "@openai/codex/bin/codex.js"],
    ["claude", "@anthropic-ai/claude-code/cli.js"],
    ["claude", "@anthropic-ai/claude-code/bin/claude.exe"],
  ] as const) {
    const shim = win32.join(dir, tool + ".cmd");
    const target = win32.join(prefix, "node_modules", entry);
    const system = host(env, shim, target);
    assert.equal(windowsProgram(tool, tool, system), target);
    assert.equal(windowsProgram(tool, shim, system), target);
    assert.throws(() => windowsProgram(tool, shim, host(env, shim)));
    const exe = win32.join(prefix, tool + ".exe");
    assert.equal(windowsProgram(tool, exe, host({}, exe)), exe);
  }
});

// Only switch platform while constructing the wrap. No host paths are read.
function onWindows<T>(build: () => T) {
  const platform = process.platform;
  const executable = process.execPath;
  try {
    Object.defineProperty(process, "platform", { value: "win32" });
    process.execPath = node;
    return build();
  } finally {
    process.execPath = executable;
    Object.defineProperty(process, "platform", { value: platform });
  }
}

function wrapForWindows(build: () => PluginLaunchWrap) {
  const wrap = onWindows(build);
  assert.equal(wrap[0], node);
  assert.ok(win32.isAbsolute(wrap[0]));
  assert.ok(!wrap[3].includes("execve"));
  return wrap;
}

test("relative Windows configuration directories cannot select a workspace gateway", async () => {
  const env = { Codex_Home: ".", Claude_Config_Dir: "C:relative" };
  for (const tool of ["codex", "claude"]) {
    await assert.rejects(onWindows(() => cliLaunch(tool, base, env)), /Unsupported Windows configuration/);
  }
});

// Run the exact -e payload with Paseo's [command, ...args] suffix and an
// anonymous Node child. Only the outer runtime is substituted on macOS.
function run(wrap: PluginLaunchWrap, ...args: string[]): string[] {
  const echo = `
    process.stdin.setEncoding("utf8");
    let input = "";
    process.stdin.on("data", chunk => input += chunk);
    process.stdin.on("end", () => {
      process.stderr.write(input);
      process.stdout.write(JSON.stringify(process.argv.slice(1)));
      process.exitCode = 17;
    });
  `;
  const result = spawnSync(process.execPath, [...wrap.slice(1), "node", "-e", echo, "--", ...args], {
    env: {}, encoding: "utf8", input: "匿名输入\n", timeout: 5000, windowsHide: true,
  });
  assert.equal(result.status, 17, result.stderr);
  assert.equal(result.stderr, "匿名输入\n");
  return JSON.parse(result.stdout);
}

const json = JSON.stringify({ mcpServers: { test: { args: ['"中文 路径"', "%X% !^ &|<>", "C:\\a b\\"] } } });

test("the shipped wrapper resolves npm shims and reaps its child when the host exits", (t) => {
  const wrap = wrapForWindows(() => directCodex("chatgpt"));
  const shim = win32.join(prefix, "codex.cmd");
  const entry = win32.join(prefix, "node_modules/@openai/codex/bin/codex.js");
  const system = host({}, shim, entry);
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), exitCode: null, kill: t.mock.fn() });
  const spawn = t.mock.fn((_file: string, _args: string[], _options: object) => child);
  let checkParent!: () => void;
  runInNewContext(wrap[3], {
    process: Object.assign(new EventEmitter(), {
      argv: [node, ...wrap.slice(5), shim, "app-server", json], env: {}, execPath: node, cwd: () => cwd,
      platform: "win32", ppid: 123, stdin: new PassThrough(),
      kill: () => { throw Object.assign(new Error(), { code: "ESRCH" }); },
    }),
    require: (name: string) => ({
      "node:path": { win32 }, "node:child_process": { spawn },
      "node:fs": { statSync: (file: string) => ({ isFile: () => system.isFile(file) }) },
    })[name],
    setInterval: (callback: () => void) => { checkParent = callback; return { unref() {} }; },
  });
  assert.equal(spawn.mock.callCount(), 1);
  const [runtime, args, options] = spawn.mock.calls[0].arguments;
  assert.equal(runtime, node);
  assert.deepEqual([...args], [entry, "app-server", json, "-c", wrap.at(-1)]);
  assert.deepEqual(structuredClone(options), { shell: false, windowsHide: true, stdio: ["pipe", "inherit", "inherit"] });
  assert.equal(child.kill.mock.callCount(), 0);
  checkParent();
  assert.equal(child.kill.mock.callCount(), 1);
});

test("Codex Windows wrap preserves app-server argv, configured routing, MCP and direct fallback", () => {
  const target = "https://gateway.example/v1";
  const wrap = wrapForWindows(() => codexLaunch(base, { OPENAI_BASE_URL: "https://other.example" },
    'openai_base_url = "' + target + '"\r\n[mcp_servers.bili]'));
  assert.ok(!wrap[3].includes(target));
  const args = ["app-server", "--enable", "goals", "--config", json, ""];
  assert.deepEqual(run(wrap, ...args), [
    ...args, "-c", 'openai_base_url="' + base + '/bili/' + target + '"', "-c", "mcp_servers.bili.enabled=false",
  ]);
  const direct = wrapForWindows(() => directCodex("api"));
  assert.deepEqual(run(direct, "app-server"), ["app-server", "-c", 'openai_base_url="https://api.openai.com/v1"']);
});

test("Windows Codex treats mixed-case gateway and home keys like uppercase keys",
  { skip: process.platform !== "win32" }, async t => {
    const home = await mkdtemp(join(tmpdir(), "codex-home-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const gateway = "http://127.0.0.1:8901/v1";
    const mixed = { USERPROFILE: home, Codex_Home: home, OpenAI_Base_Url: gateway };
    const upper = { USERPROFILE: home, CODEX_HOME: home, OPENAI_BASE_URL: gateway };
    const compare = async () => {
      const wrap = await cliLaunch("codex", base, mixed);
      assert.deepEqual(wrap, await cliLaunch("codex", base, upper));
      return run(wrap, "app-server");
    };
    assert.deepEqual(await compare(), ["app-server", "-c", 'openai_base_url="' + base + '/bili/' + gateway + '"']);
    await writeFile(join(home, "config.toml"), 'openai_base_url = "https://configured.example/v1"\n[mcp_servers.bili]');
    assert.deepEqual(await compare(), [
      "app-server", "-c", 'openai_base_url="' + base + '/bili/https://configured.example/v1"',
      "-c", "mcp_servers.bili.enabled=false",
    ]);
  });

test("Windows wrapper termination closes the real child stdin",
  { skip: process.platform !== "win32", timeout: 8000 }, async t => {
    const [command, ...args] = directCodex("chatgpt");
    const script = "process.stdin.resume(); console.log(process.pid)";
    const wrapper = spawn(command, [...args, "node", "-e", script, "--"], { windowsHide: true });
    t.after(() => { wrapper.stdin.end(); wrapper.kill(); });
    const [ready] = await once(wrapper.stdout, "data", { signal: AbortSignal.timeout(4000) });
    const pid = Number(ready);
    assert.ok(pid > 0);
    process.kill(pid, 0);
    assert.ok(wrapper.kill());
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        assert.equal((error as NodeJS.ErrnoException).code, "ESRCH");
        return;
      }
      await delay(30);
    }
    assert.fail("child remained alive after wrapper termination");
  });

test("Claude Windows settings match mixed-case endpoints and cloud transport switches", () => {
  const settings = JSON.stringify({ env: { Anthropic_Base_Url: "https://mixed.example" } });
  const wrap = wrapForWindows(() => claudeLaunch(base, { ANTHROPIC_BASE_URL: "https://other.example" }, settings));
  assert.equal(wrap.at(-1), base + "/bili/https://mixed.example");
  for (const key of ["Claude_Code_Use_Bedrock", "claude_code_USE_Vertex", "Claude_CODE_use_foundry"]) {
    for (const env of [{ [key]: "1" }, { [key]: "true", [key.toUpperCase()]: "0" }]) {
      assert.throws(() => onWindows(() => claudeLaunch(base, {}, JSON.stringify({ env }))), /Unsupported Claude transport/);
    }
  }
});

test("Claude Windows wrap preserves SDK JSON and defers to existing settings overrides", () => {
  const wrap = wrapForWindows(() => claudeLaunch(base, {}, JSON.stringify({
    env: { ANTHROPIC_BASE_URL: "https://messages.example", PRIVATE: "never-forward" },
  })));
  assert.ok(!JSON.stringify(wrap).includes("never-forward"));
  const sdk = { fastMode: true, disableAllHooks: true, env: { TEST: "ok" } };
  const args = run(wrap, "--mcp-config", json, "--settings", JSON.stringify(sdk), "--resume", "sample");
  assert.deepEqual(args, ["--mcp-config", json, "--settings", JSON.stringify({
    ...sdk, env: { ...sdk.env, ANTHROPIC_BASE_URL: base + "/bili/https://messages.example" },
  }), "--resume", "sample"]);
  for (const original of [
    ["--settings", "配置 1.json"], ["--settings=file.json"],
    ["--settings", '{"env":{"ANTHROPIC_BASE_URL":"https://existing.example"}}'],
    ["--mcp-config", json, "--settings", ' { "env": { "TEST": "ok", "Anthropic_Base_URL": "https://mixed.example" } } '],
    ["--settings", '{"env":{"ANTHROPIC_BASE_URL":"","anthropic_base_url":"https://existing.example"}}'],
  ]) assert.deepEqual(run(wrap, ...original), original);
});

test("unknown scripts fail safely at launch without exposing arguments", () => {
  const wrap = wrapForWindows(() => directCodex("chatgpt"));
  const result = spawnSync(process.execPath, [...wrap.slice(1), "unknown.cmd", "private-placeholder"], {
    env: {}, encoding: "utf8", timeout: 5000, windowsHide: true,
  });
  assert.equal(result.status, 1);
  assert.equal(result.stdout + result.stderr, "");
});
