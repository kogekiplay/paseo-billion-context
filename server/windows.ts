import { statSync } from "node:fs";
import { win32 } from "node:path";

interface Host {
  env: NodeJS.ProcessEnv;
  execPath: string;
  cwd: string;
  path: typeof win32;
  isFile: (file: string) => boolean;
}

function host(): Host {
  return {
    env: process.env, execPath: process.execPath, cwd: process.cwd(), path: win32,
    isFile(file) {
      try { return statSync(file).isFile(); } catch { return false; }
    },
  };
}

// This function also runs inside node -e, where Paseo supplies the provider
// command for the first time. Keep it self-contained and never interpret a shim.
export function windowsProgram(
  tool: "node" | "bili" | "codex" | "claude", command: string,
  { env, execPath, cwd, path, isFile }: Host,
): string {
  // win32.isAbsolute also accepts paths relative to the current drive.
  const absolute = /^[a-z]:[\\/][^:*?"<>|\x00-\x1f]*$/i;
  if (tool === "node" && absolute.test(execPath)
      && path.basename(execPath).toLowerCase() === "node.exe") return execPath;

  const explicit = absolute.test(command);
  const name = path.basename(command).toLowerCase();
  const extension = path.extname(name);
  if ((!explicit && ![tool, tool + ".exe", tool + ".cmd"].includes(command.toLowerCase()))
      || /^(cmd|powershell|pwsh|cscript|wscript)\.exe$/.test(name)) {
    throw new Error("Unsupported Windows command");
  }
  const variables = new Map(Object.entries(env).map(([key, value]) => [key.toLowerCase(), value]));
  const dirs = (variables.get("path") ?? "").split(";").map(s => s.trim().replace(/^"(.*)"$/, "$1"));
  const prefixes = [];
  const appData = variables.get("appdata");
  if (tool !== "node" && appData && absolute.test(appData)) prefixes.push(path.join(appData, "npm"));
  for (const key of ["programfiles", "programw6432", "programfiles(x86)"]) {
    const root = variables.get(key);
    if (root && absolute.test(root)) prefixes.push(path.join(root, "nodejs"));
  }
  const search = tool === "node" ? [...prefixes, ...dirs] : [...dirs, ...prefixes];
  const current = path.normalize(cwd).replace(/\\$/, "").toLowerCase();
  for (const dir of explicit ? [path.dirname(command)] : new Set(search)) {
    if (!absolute.test(dir) || /[ .]([\\/]|$)/.test(dir)) continue;
    if (!explicit && path.normalize(dir).replace(/\\$/, "").toLowerCase() === current) continue;
    const file = explicit ? path.normalize(command) : path.join(dir, name);
    if (extension === ".exe" && isFile(file)) return file;
    if (name === tool && isFile(file + ".exe")) return file + ".exe";
    if (tool === "node") continue;
    if (explicit && tool === "bili" && /^\.[cm]?js$/.test(extension) && isFile(file)) return file;

    if (name !== tool && name !== tool + ".cmd") continue;
    const shim = extension ? file : file + ".cmd";
    if (!isFile(shim) && (explicit || extension || !prefixes.includes(dir))) continue;
    const modules = /[\\/]node_modules[\\/]\.bin$/i.test(dir) ? path.dirname(dir) : path.join(dir, "node_modules");
    const entries = tool === "bili" ? ["billion-context/dist/index.js"]
      : tool === "codex" ? ["@openai/codex/bin/codex.js"]
      : ["@anthropic-ai/claude-code/bin/claude.exe", "@anthropic-ai/claude-code/cli.js"];
    for (const entry of entries) {
      const target = path.join(modules, entry);
      if (isFile(target)) return target;
      // A private prefix may place bin/bili.cmd one level below node_modules.
      if (tool === "bili" && path.basename(dir).toLowerCase() === "bin") {
        const prefix = path.dirname(dir);
        if (!explicit && prefix.toLowerCase() === current) continue;
        const sibling = path.join(prefix, "node_modules", entry);
        if (isFile(sibling)) return sibling;
      }
    }
  }
  throw new Error("Windows executable unavailable");
}

export function windowsNode(system = host()) {
  return windowsProgram("node", "node", system);
}

export function windowsBili(binary: string, system = host()): [string, ...string[]] {
  const file = windowsProgram("bili", binary, system);
  return /\.exe$/i.test(file) ? [file] : [windowsNode(system), file];
}

// Inherit output handles byte-for-byte. Owning the input pipe also delivers
// EOF to the CLI if Windows forcibly terminates the wrapper without exit hooks.
export const windowsSpawn = String.raw`
const { spawn } = require("node:child_process");
const { statSync } = require("node:fs");
const program = ${windowsProgram};
const parent = process.ppid;
try {
  const file = /^node(?:\.exe)?$/i.test(executable) ? process.execPath : program(provider, executable, {
    env: process.env, execPath: process.execPath, cwd: process.cwd(), path: require("node:path").win32,
    isFile(file) {
      try { return statSync(file).isFile(); } catch { return false; }
    },
  });
  const native = file === process.execPath || /\.exe$/i.test(file);
  const child = spawn(native ? file : process.execPath, native ? args : [file, ...args], {
    shell: false, windowsHide: true, stdio: ["pipe", "inherit", "inherit"],
  });
  const stop = () => { if (child.exitCode === null && !child.signalCode && !child.killed) child.kill(); };
  process.once("exit", stop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  if (process.platform === "win32") process.once("SIGBREAK", stop);
  process.stdin.on("error", stop);
  child.stdin.on("error", () => process.stdin.unpipe(child.stdin));
  process.stdin.pipe(child.stdin);
  // Paseo normally terminates the process tree. Also cover a daemon crash.
  setInterval(() => {
    try { process.kill(parent, 0); } catch (err) { if (err.code === "ESRCH") stop(); }
  }, 2000).unref();
  child.once("error", () => process.exit(1));
  child.once("exit", code => process.exit(code ?? 1));
} catch {
  process.exit(1);
}
`;
