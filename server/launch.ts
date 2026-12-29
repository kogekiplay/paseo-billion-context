import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import type { Settings } from "../shared/settings.ts";
import { codexConfig } from "./codex-config.ts";
import { windowsNode, windowsSpawn } from "./windows.ts";

type Env = Readonly<Record<string, string | undefined>>;

async function readOptional(dir: string, file: string) {
  if (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(dir)) {
    throw new Error("Unsupported Windows configuration path");
  }
  try {
    return await readFile(join(dir, file), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

function rewrite(base: string, target: string) {
  // A thrown URL constructor error includes the original input.
  const url = URL.parse(target);
  if (!url || !/^https?:\/\/[^/@]+(?:\/|$)/i.test(target)) throw new Error("Invalid endpoint");
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  // The proxy itself is a loopback HTTP origin, possibly under another alias.
  if ((url.protocol === "http:" && (!local || url.port === URL.parse(base)?.port))
      || url.port === "0" || url.username || url.password || /[?#\\\s]/.test(target)
      || url.pathname.includes("/bili/") || url.origin === base) {
    throw new Error("Unsupported or already proxied endpoint");
  }
  return base + "/bili/" + url.href.replace(/\/+$/, "");
}

const nativeOrigins = {
  chatgpt: "https://chatgpt.com/backend-api/codex",
  api: "https://api.openai.com/v1",
};

function codexArgs(target: string, disableMcp: boolean, key = "openai_base_url"): PluginLaunchWrap {
  // Append options to the complete app-server invocation. Pass the URL as
  // positional data, never as shell source.
  const option = key + "=" + JSON.stringify(target);
  if (process.platform === "win32") return windowsWrap("codex", option, disableMcp);
  const script = 'option=$1; shift; exec "$@" -c "$option"'
    + (disableMcp ? " -c mcp_servers.bili.enabled=false" : "");
  return ["/bin/sh", "-c", script, "paseo-bili", option];
}

export function directCodex(upstream: keyof typeof nativeOrigins) {
  return codexArgs(nativeOrigins[upstream], false);
}

export function codexLaunch(
  base: string, env: Env, toml: string, upstream: Settings["codexUpstream"] = "configured",
): PluginLaunchWrap {
  const config = codexConfig(toml, upstream === "configured");
  const target = upstream === "configured"
    ? config.target || env.OPENAI_BASE_URL
      || (env.OPENAI_API_KEY ? nativeOrigins.api : nativeOrigins.chatgpt)
    : nativeOrigins[upstream];
  return codexArgs(rewrite(base, target), config.disableMcp, config.key);
}

// The SDK can already supply --settings, for instance when it enables fast
// mode. Preserve that JSON, including any hook restrictions, on both platforms.
const claudeSettings = String.raw`
function mergeSettings(args, url, windows = false) {
  const index = args.indexOf("--settings");
  if (args.some(arg => arg.startsWith("--settings="))) return;
  let settings = {};
  if (index !== -1) {
    const value = args[index + 1];
    // Never move settings file contents (which may contain secrets) into argv.
    if (!value?.trim().startsWith("{")) return;
    try { settings = JSON.parse(value); } catch { return; }
    if (settings.env?.ANTHROPIC_BASE_URL) return;
    if (windows && Object.entries(settings.env ?? {}).some(([key, value]) =>
      key.toUpperCase() === "ANTHROPIC_BASE_URL" && value)) return;
  }
  settings.env = { ...settings.env, ANTHROPIC_BASE_URL: url };
  if (index === -1) args.push("--settings", JSON.stringify(settings));
  else args[index + 1] = JSON.stringify(settings);
}
`;

const claudeExec = String.raw`
const [url, executable, ...args] = process.argv.slice(1);
${claudeSettings}
mergeSettings(args, url);
process.execve(executable, [executable, ...args], process.env);
`;

// Paseo appends [command, ...args] after the wrap. All configuration and
// provider arguments travel as data, including quotes in inline SDK JSON.
const windowsExec = String.raw`
const [provider, disableMcp, option, executable, ...args] = process.argv.slice(1);
${claudeSettings}
if (provider === "codex") {
  args.push("-c", option);
  if (disableMcp === "1") args.push("-c", "mcp_servers.bili.enabled=false");
} else {
  mergeSettings(args, option, true);
}
${windowsSpawn}
`;

function windowsWrap(provider: "codex" | "claude", option: string, disableMcp = false): PluginLaunchWrap {
  return [windowsNode(), "--input-type=commonjs", "-e", windowsExec, "--", provider, disableMcp ? "1" : "0", option];
}

export function claudeLaunch(base: string, env: Env, settings: string): PluginLaunchWrap {
  const config = settings.trim() ? JSON.parse(settings) : {};
  const user = config.env ?? {};
  const windows = process.platform === "win32";
  const values = (key: string) => {
    if (windows) {
      // Check every spelling so a second key cannot hide an enabled transport.
      const names = Object.keys(user).filter(name => name.toUpperCase() === key);
      if (names.length) return names.map(name => user[name]);
    }
    return [user[key]];
  };
  for (const key of ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) {
    if (values(key).some(value => ["1", "true"].includes(value ?? env[key]))) {
      throw new Error("Unsupported Claude transport");
    }
  }
  const target = values("ANTHROPIC_BASE_URL").at(-1) || env.ANTHROPIC_BASE_URL || "https://api.anthropic.com";
  const url = rewrite(base, target);
  if (windows) return windowsWrap("claude", url);
  return ["/usr/bin/env", "node", "--input-type=commonjs", "-e", claudeExec, "--", url];
}

export async function cliLaunch(
  provider: string, base: string, env: Env, upstream: Settings["codexUpstream"] = "configured",
): Promise<PluginLaunchWrap> {
  if (process.platform === "win32") {
    env = Object.fromEntries(Object.entries(env).map(([key, value]) => [key.toUpperCase(), value]));
  }
  const home = (process.platform === "win32" && env.USERPROFILE) || env.HOME || homedir();
  if (provider === "codex") {
    const config = await readOptional(env.CODEX_HOME || join(home, ".codex"), "config.toml");
    return codexLaunch(base, env, config, upstream);
  }
  if (provider === "claude") {
    const config = await readOptional(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json");
    return claudeLaunch(base, env, config);
  }
  throw new Error("Unsupported provider");
}
