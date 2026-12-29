import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test, { type TestContext } from "node:test";
import type { PluginLaunchWrap } from "@getpaseo/plugin/server";
import { claudeLaunch, cliLaunch, codexLaunch } from "../server/launch.ts";
import { DEFAULT_SETTINGS } from "../shared/settings.ts";
import { providers } from "../server/providers.ts";

const base = "http://127.0.0.1:8787";

async function folder(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "pbc-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function launch([command, ...prefix]: PluginLaunchWrap, ...args: string[]): string[] {
  const output = execFileSync(command, [
    ...prefix, process.execPath, "-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...args,
  ], { encoding: "utf8" });
  return JSON.parse(output);
}

test("existing installations retain their provider selection until opted in", () => {
  assert.equal(providers.get("antigravity")!.enabled(DEFAULT_SETTINGS), true);
  for (const cli of ["claude", "codex"]) {
    const adapter = providers.get(cli)!;
    assert.equal(adapter.enabled(DEFAULT_SETTINGS), false);
    assert.equal(adapter.enabled({ ...DEFAULT_SETTINGS, [cli]: true }), true);
    assert.equal(adapter.conversationId({ sessionId: "exact", metadata: { id: "other" } }), "exact");
  }
});

test("Codex keeps the gateway path, process argument boundaries and global MCP config", async (t) => {
  const root = await folder(t);
  const file = join(root, "config.toml");
  const config = [
    'openai_base_url = "http://localhost:8901/backend-api/codex/"',
    "[model_providers.other]", 'base_url = "https://unused.example.org"',
    "[mcp_servers.bili]", 'command = "node"',
  ].join("\n");
  await writeFile(file, config);
  const wrap = await cliLaunch("codex", base, { CODEX_HOME: root, OPENAI_BASE_URL: "https://other.example.org" });
  const args = launch(wrap, "app-server", "--enable", "goals", "a $VAR with spaces");
  assert.deepEqual(args, [
    "app-server", "--enable", "goals", "a $VAR with spaces",
    "-c", 'openai_base_url="' + base + '/bili/http://localhost:8901/backend-api/codex"',
    "-c", "mcp_servers.bili.enabled=false",
  ]);
  assert.deepEqual(await cliLaunch("codex", base, { CODEX_HOME: root }), wrap);
  assert.equal(launch(codexLaunch(base, {}, ""), "app-server").length, 3);
});

test("configured Codex overrides only the selected provider URL and keeps private settings out of argv", async t => {
  const root = await folder(t);
  const file = join(root, "config.toml");
  const target = "http://127.0.0.1:8901/v1";
  const config = [
    'openai_base_url = "https://top.example/v1"',
    'model_provider = "Local_2-test" # exact case',
    "[model_providers.local_2-test]", 'base_url = "https://other.example/v1"', 'wire_api = "chat"',
    "[model_providers.Local_2-test] # selected", `base_url = "${target}/"`, "wire_api = 'responses'",
    'http_headers = { "X-Private" = "private-header" }', 'experimental_bearer_token = "private-token"',
    "[model_providers.Local_2-test-backup]", 'base_url = "https://backup.example/v1"',
    "[mcp_servers.bili]", 'command = "node"',
  ].join("\r\n");
  await writeFile(file, config);
  const wrap = await cliLaunch("codex", base, {
    CODEX_HOME: root, OPENAI_BASE_URL: "https://env.example/v1", OPENAI_API_KEY: "private-key",
  });
  const equivalent = [
    "model_provider = 'Local_2-test'", "[model_providers.Local_2-test]",
    'wire_api="responses"', `base_url='${target}'`, "[mcp_servers.bili]",
  ].join("\n");
  assert.deepEqual(wrap, codexLaunch(base, {}, equivalent, "configured"));
  const nested = 'extra = [\n["a # ]", "b=c"]\n]\nopenai_base_url = ""\n' + equivalent;
  assert.deepEqual(wrap, codexLaunch(base, {}, nested));
  assert.doesNotMatch(JSON.stringify(wrap), /private-|http_headers|experimental_bearer_token|openai_base_url/);
  const args = ["app-server", "--enable", "goals", 'a "$VAR" & %PATH%', ""];
  assert.deepEqual(launch(wrap, ...args), [
    ...args, "-c", `model_providers.Local_2-test.base_url="${base}/bili/${target}"`,
    "-c", "mcp_servers.bili.enabled=false",
  ]);
  assert.equal(await readFile(file, "utf8"), config);
});

test("Codex keeps nested header values out of the selected provider's routing fields", () => {
  const config = [
    'model_provider = "relay"', "[ model_providers . relay ]",
    'wire_api = "responses"', 'base_url = "https://gateway.example/path/v1"',
    "[model_providers.relay.http_headers]", 'base_url = "private-header"', 'wire_api = "other"',
  ].join("\n");
  const wrap = codexLaunch(base, {}, config);
  assert.deepEqual(launch(wrap, "app-server"), [
    "app-server", "-c", `model_providers.relay.base_url="${base}/bili/https://gateway.example/path/v1"`,
  ]);
});

test("Codex rejects ambiguous or unsupported custom providers without selecting a fallback", () => {
  const root = 'model_provider = "gateway"\nopenai_base_url = "https://top.example/v1"';
  const table = "[model_providers.gateway]";
  const url = 'base_url = "https://selected.example/v1"';
  const wire = 'wire_api = "responses"';
  const valid = [root, table, url, wire].join("\n");
  const env = { OPENAI_BASE_URL: "https://env.example/v1" };
  for (const lane of ["chatgpt", "api"] as const) {
    assert.throws(() => codexLaunch(base, env, valid, lane));
  }
  for (const config of [
    ...["", "a.b", "a b", "a=b", "a$"].map(id => valid.replaceAll("gateway", id)),
    valid.replace("model_provider", '"model_provider"'),
    `profile = "other"\n${valid}`, `model_provider = "openai"\n${valid}`,
    valid.replace(table, "[model_providers.gateway-backup]"),
    valid.replace(table, "[model_providers.gateway.http_headers]"),
    valid.replace(table, '[model_providers."gateway"]'),
    valid.replace(url, ""), valid.replace(wire, ""), valid.replace("responses", "chat"),
    `${valid}\n${table}`, `${valid}\n${url}`, `${valid}\n${wire}`, `${valid}\n"base_url" = "https://other.example"`,
    `${valid}\n["model_prov\\u0069ders".gateway]`,
    `${root}\n${table}\n${wire}\n[model_providers.other]\n${url}`,
    `${root}\n${table}\n${wire}\nhttp_headers = {\n${url}\n}`,
    `${root}\n[other]\ntext = """\n${table}\n${url}\n${wire}\n"""`,
    `${root}\n[other]\ntext = '''\n${table}\n${url}\n${wire}\n'''`,
  ]) {
    assert.throws(() => codexLaunch(base, env, config), Error, config);
  }
  for (const endpoint of [
    "http://remote.example/v1", "ftp://localhost/v1", "https://private@example.org/v1",
    "https://host/v1?private", "https://host/#private", "https://private:bad/v1",
    "http://127.0.0.1:0/v1", base, "http://localhost:8787/v1", "https://host/bili/https://other.example/v1",
  ]) {
    assert.throws(() => codexLaunch(base, env, valid.replace("https://selected.example/v1", endpoint)), error => {
      assert.doesNotMatch(String(error) + JSON.stringify(error), /private/);
      return true;
    });
  }
});

test("built-in Codex keeps top-level, environment and login defaults in precedence order", () => {
  const env = { OPENAI_BASE_URL: "https://env.example/v1", OPENAI_API_KEY: "private-key" };
  const root = 'model_provider = "openai"';
  const option = (target: string) => `openai_base_url="${base}/bili/${target}"`;
  assert.equal(codexLaunch(base, env, root + '\nopenai_base_url = "https://top.example/v1"').at(-1),
    option("https://top.example/v1"));
  assert.equal(codexLaunch(base, env, root).at(-1), option(env.OPENAI_BASE_URL));
  assert.equal(codexLaunch(base, { OPENAI_API_KEY: "private-key" }, "").at(-1), option("https://api.openai.com/v1"));
  assert.equal(codexLaunch(base, {}, "").at(-1), option("https://chatgpt.com/backend-api/codex"));
});

test("Claude merges --settings without losing SDK flags or putting account settings in argv", async (t) => {
  const root = await folder(t);
  await writeFile(join(root, "settings.json"), JSON.stringify({ env: {
    ANTHROPIC_BASE_URL: "https://claude.example.org/api", PRIVATE: "do-not-forward",
  } }));
  const wrap = await cliLaunch("claude", base, { CLAUDE_CONFIG_DIR: root });
  assert.ok(!JSON.stringify(wrap).includes("do-not-forward"));
  const sdk = { fastMode: true, disableAllHooks: true, env: { VERBOSE: "yes" } };
  const args = launch(wrap, "-p", "--settings", JSON.stringify(sdk), "--resume", "example");
  assert.equal(args.filter((a) => a === "--settings").length, 1);
  assert.deepEqual(JSON.parse(args[2]), {
    ...sdk, env: { ...sdk.env, ANTHROPIC_BASE_URL: base + "/bili/https://claude.example.org/api" },
  });
  assert.deepEqual(args.slice(3), ["--resume", "example"]);
  assert.deepEqual(launch(wrap, "--settings", "file.json"), ["--settings", "file.json"]);
});

test("skip incompatible transports, nested forwarding and credential-bearing URLs", () => {
  for (const target of ["https://user@example.org", "http://example.org", base + "/bili/https://example.org",
    "https://example.org/?private=123", "https://example.org/#fragment"]) {
    assert.throws(() => codexLaunch(base, { OPENAI_BASE_URL: target }, ""));
    assert.throws(() => claudeLaunch(base, { ANTHROPIC_BASE_URL: target }, ""));
  }
  assert.throws(() => codexLaunch(base, {}, 'model_provider = "custom"'));
  assert.throws(() => claudeLaunch(base, { CLAUDE_CODE_USE_BEDROCK: "1" }, ""));
});

test("explicit ChatGPT and API routing bypass configured gateways, without changing login mode", () => {
  const config = 'openai_base_url = "http://localhost:8901/backend-api/codex"\n[mcp_servers.bili]\ncommand="node"';
  for (const [lane, origin] of [
    ["chatgpt", "https://chatgpt.com/backend-api/codex"],
    ["api", "https://api.openai.com/v1"],
  ] as const) {
    const launchArgs = launch(codexLaunch(base, {}, config, lane), "app-server");
    assert.deepEqual(launchArgs, ["app-server", "-c", 'openai_base_url="' + base + "/bili/" + origin + '"',
      "-c", "mcp_servers.bili.enabled=false"]);
  }
});
