# Paseo Billion Context

[简体中文](README.md) · [Paseo](https://paseo.sh) · [billion-context](https://github.com/ranxianglei/billion-context)

Use `bili` context compression in interactive Antigravity CLI, Codex and Claude Code sessions in Paseo. Each host runs one managed proxy or connects to an existing local instance. Type `/bili` for the current conversation's context usage, compression blocks and cache hits. Antigravity is on by default. Enable Codex and Claude Code individually under **Providers**. History playback is skipped.

## Preview

The screenshots use sample data. Actual usage and cache hit rates vary by session.

![Session panel showing context usage, compressed blocks and cache hits](assets/preview-session.png)

![Billion Context plugin settings](assets/preview-settings.png)

## Install

Requires Paseo 0.21.2 or later. Sign in to your CLI and verify it works in Paseo. You can install the maintained `bili` build from plugin settings, use an existing executable or connect to an external proxy. The in-plugin installer needs Node.js 22.18 or later and npm on the **Paseo daemon host**. Codex and Claude Code routing also requires Node.js 22.18 or later. Tested on macOS with Paseo 0.21.2, `agy` 1.5.30 and `bili` 0.1.219.

**Windows requires plugin 0.2.8 or later.** Tests on Windows 11 with Paseo 0.21.5 and Node.js 26.13 confirmed managed proxy startup, a single running instance after plugin reload with the old process gone, the Codex `app-server` handshake and Claude Code argument forwarding. Tests with the actual `codex.exe` and a local mock upstream also verified tool injection and response handling. Windows testing did not cover live model replies or `agy`. Graceful shutdown via POSIX signals is not guaranteed on Windows.

Codex and Claude Code are off by default. Enable each as needed in plugin settings. If you use a custom gateway, set Codex to follow its existing upstream configuration when first enabling it. Leave your login credentials and API keys unchanged.

The plugin launches native `.exe` files directly and resolves standard npm shims to their entry points. Custom scripts may fail to launch without a fallback. Automatic proxy detection reads environment variables on all platforms and checks system proxy settings only on macOS.

Check the CLI and install the plugin on the daemon host.

```sh
agy --version  # or codex --version, claude --version
paseo plugin install git:kogekiplay/paseo-billion-context
```

Allow **Billion Context** in your Paseo client. Only install trusted plugins as their code runs on the host and client.

### Install or update the maintained bili build

If you have existing sessions, record the original **bili executable** and check the data directory first. The fork defaults to the `dev` channel. History stays in its original directory. For a manual installation, follow the steps for `paseo-0.1.219-8` and save the printed absolute path in **bili executable**. [Installation, session data and rollback guide](docs/install-bili.md)

1. Select the target host and open **Settings → Plugins → Billion Context → Settings**. Under **Proxy**, choose **Managed** and save.
2. Under **Maintained bili build**, click **Check updates** for stable `kogekiplay/billion-context` releases on GitHub. **Check for updates on open** is off by default. Enable it and save to check only release metadata when opening settings.
3. Wait for the shared proxy to be idle. Click **Install maintained fork**, **Install & switch to…** or **Upgrade to…** to authorize the download and switch. You can skip the initial check. Keep settings open until the plugin saves the path. Switching may restart the proxy. If compression was off, enable it separately when needed.
4. Start the proxy if needed. In **Overview**, confirm **Online**, the version and the upstream source. To roll back when idle, click **Restore previous** or save the original **bili executable** value.

The host verifies the GitHub archive’s SHA-256 and runs `npm ci --ignore-scripts` against the npm registry using `server/bili-runtime/package-lock.json`. Dependency changes require a compatible plugin update. Each version gets its own directory under `plugin`, separate from manual installations. Check and installation requests exclude conversation content.

To use upstream bili instead, run `npm install -g billion-context@0.1.219` on the host, verify `bili --version` and set **bili executable** to `bili`.

### Verify a session

Open a new session for an enabled provider. Ask the model to call `acp_status` and report the window and compressed block count. Type `/bili` or choose **Context compression** in the command center. Zero blocks are normal in a short conversation. A status query inspects the session. Compression follows bili's own policy. An empty cache sample displays as a dash.

The standalone `acp_status` view of uncompressed ranges folds into one line. Expand it to see the ranges, the number of protected messages without IDs and the original text.

### Provider routing

- **Antigravity** uses `CLOUD_CODE_URL` with the original `agy acp` command and version check.
- **Codex** gets a per-process `-c openai_base_url=…` argument for the built-in OpenAI provider. Select **ChatGPT** for subscription login, **OpenAI API** for API keys or **Use Codex settings** to preserve an existing gateway.
- **Claude Code** uses the Anthropic Messages endpoint in user settings or `ANTHROPIC_BASE_URL`, defaulting to Anthropic. The launcher merges the endpoint with inline SDK settings. A separately supplied settings file or inline endpoint takes precedence. Bedrock, Vertex and Foundry are unsupported.

Codex model discovery stays separate from routing. The plugin leaves login credentials, `config.toml` and `model_catalog_json` untouched. For example, Magpie can manage the list while requests go through bili to ChatGPT. Gateway-only aliases may be unavailable at the official upstream. When a standard `[mcp_servers.bili]` block exists, routed app servers temporarily disable that entry to avoid duplicate tools. Standalone Codex keeps its original MCP settings.

**Custom Codex providers** require **Use Codex settings**. The top-level `model_provider` ID can contain ASCII letters, digits, underscores and hyphens. The plugin matches exactly one `[model_providers.<id>]` table by case and uses its `base_url`, ignoring the top-level `openai_base_url` and gateway environment variables. The table must specify `wire_api = "responses"` and an HTTPS or loopback HTTP URL. The only endpoint override for this `app-server` invocation is `-c model_providers.<id>.base_url="http://127.0.0.1:<port>/bili/<original-endpoint>"`. Codex reads headers and tokens from its configuration, keeping them out of command-line arguments.

Custom routing supports simple single-line settings. An active profile, multiline strings, a missing or duplicate table or routing field, an unsafe URL, an unsupported protocol or an explicit native upstream selection causes injection to fail. **Continue if unavailable** controls whether the session can still open.

Confirm the session's metrics after its first request. Authentication, quota and balance are still enforced by the upstream.

### Migration

Back up Paseo's `config.json`. Start the managed proxy on a separate port and verify its health first. Remove only the old bili `CLOUD_CODE_URL` override from `agents.providers.antigravity.env` and restore the previous `NO_PROXY` and `no_proxy` values. Preserve other environment keys. Run `paseo reload`.

Static overrides still apply when the plugin is disabled or fails open. Leave the old proxy running until existing sessions have finished or reopened. Avoid routing the same conversation through two instances concurrently. Keep the provider command and launcher unchanged.

## Settings

Save changes in the plugin's **Settings** tab. For an existing session, wait until the turn ends and run `paseo agent reload <agent-id>` to apply new routing. Reloading a busy agent interrupts its turn.

| Setting | Behavior |
| --- | --- |
| Enable compression | On by default. Turning it off skips injection and stops the managed process. |
| Workspaces | Blank includes all. Otherwise match exact workspace IDs or absolute working directories separated by commas or newlines. |
| Session compression | The panel can inherit policy, enable or disable for the next open. This persists in Paseo agent metadata, overrides the workspace list and respects both global and provider switches. |
| Continue if unavailable | On by default. Logs a warning on failure. Explicit Codex native routes go directly to the selected upstream, other providers keep the original launch settings. |
| Managed proxy | Runs `bili start` on IPv4 loopback. Port 0 selects a free port. A fixed port from 1024 to 65535 keeps the address stable across plugin reloads. Restarts within one plugin lifetime reuse the selected port. |
| External proxy | Use a trusted loopback HTTP origin such as `http://127.0.0.1:8787`. The external service controls its own process, upstream and budgets. |
| Upstream proxy | Automatic, direct or a manual HTTP(S) origin without embedded credentials. |
| Cloud Code origin | Defaults to `https://daily-cloudcode-pa.googleapis.com`. Use only trusted HTTPS origins without a path, query or credentials. The destination receives Antigravity requests and authentication. |
| Model limits | In managed mode, each optional field accepts a JSON object mapping exact model IDs to positive integer token counts. Blank keeps bili defaults. |

Only interactive Codex and Antigravity sessions in managed mode can reuse a proxy after a health check times out at startup. The same instance must still be running and have passed a check within the last 60 seconds. If the proxy is unavailable, **Continue if unavailable** lets the session start without compression by default. Turning it off prevents a direct connection to the upstream but may block the session from starting.

Automatic mode prefers `BILI_UPSTREAM_PROXY`, then HTTP(S) proxy addresses in upper- or lowercase `HTTPS_PROXY`, `HTTP_PROXY` and `ALL_PROXY`, then macOS HTTPS or HTTP system settings. Normal discovery respects `NO_PROXY` and falls back to direct access. PAC scripts and SOCKS addresses are unsupported. Restart the managed proxy after system proxy changes.

For **Context windows**, an example is `{"gemini-4-neon-xhigh":1048576}`. For **Max output tokens**, an example is `{"gemini-4-neon-xhigh":65536}`. Use the actual model ID shown in the panel and confirm supported values with your upstream. With bili 0.1.219, some Gemini 4 models fell back to a 200,000-token window. Others reported a 1,048,576-token window while clamping a 262,144-token output request to 65,536. These limits are independent. The managed child receives `BILI_LAUNCHER_MODEL_WINDOWS` and `BILI_LAUNCHER_MODEL_MAX_OUTPUTS`. Runtime and upstream limits may still apply. Check `OUTPUT BUDGET CLAMP` in `acp_status`.

## Operation and privacy

- For Antigravity interactive create, resume, import and refresh, `agent.open.before` injects `CLOUD_CODE_URL=http://127.0.0.1:<port>/bili/<HTTPS-origin>` once healthy. Both bypass variables merge process, provider and request lists with `127.0.0.1,localhost,::1`. The original version check and ACP arguments remain intact.
- **`failOpen` applies only at session open.** It cannot rescue requests already in progress. External proxy controls are read-only.
- The panel polls `/__bili/health`, `/__bili/stats` and `/__bili/cache-report` every five seconds while mounted. It matches the exact ACP conversation, Codex thread or Claude session ID. Overview shows the five most recent sessions plus tunnel, unknown path and conflict counts. Statistics may reappear only after a new request following a restart.
- Local health cannot verify Google connectivity. Check upstream access, sign-in and `paseo plugin logs paseo-billion-context` for failures. The Web UI button opens `/__bili/` on loopback and assumes the client runs on the daemon host.
- The plugin reads proxy and provider environment settings and, for the corresponding CLI, Codex `config.toml` or Claude Code `settings.json`. Local bili processes full model traffic, forwards prompts and tool results to the selected upstream and stores sessions on the daemon host. The plugin leaves those files under bili's control. Panel RPCs return selected metrics and IDs, excluding prompts, titles, raw reports and proxy credentials. Protect the host and its local Web UI.

### Managed proxy recovery and troubleshooting

- By default, health probes time out after 6 s and run on a 10 s timer. Only consecutive scheduled failures count toward recovery. After at least three failures and 60 s of startup grace, the plugin rechecks health and activity before stopping its child. Recovery also requires at least 180 s of continuously confirmed idle time or 360 s without evidence of activity. Unknown activity breaks the idle streak. `inFlight > 0` resets both timers.
- Check plugin logs for `busy` (work in progress), `backoff` (unexpected exit or stall, exponential retry from 1 to 30 s) or `cooldown` (after five automatic restarts within five minutes, wait five minutes before retrying).
- Manual stop pauses recovery until Start. Stop and Restart allow up to 5 s to drain. On POSIX systems, the plugin then waits up to 12 s after SIGTERM before sending SIGKILL. Restart waits for the old child to exit before launching another. Paseo allows about 2 s for unload, so the plugin skips draining and may force termination. Requests can be interrupted and exit may still be pending.

### Safe updates and rollback

1. **Wait until all production Agents have stopped inference.** Back up settings and record the port. Stop the managed proxy in `/bili` and confirm the child has exited.
2. Update or reload the plugin. Start the proxy if needed. Verify the same port and healthy status before resuming. Automatic ports can change on reload. Reopen affected sessions if the port changes.
3. To roll back, repeat the shutdown steps, restore the previous plugin and settings, then verify again. Keep the database intact. **v0.2.5 may mistakenly terminate a busy proxy.**

## Develop

Use Node.js 22.18 or later. Paseo loads the TypeScript entry points. The local build compiles both entries into an ignored `dist/` directory for validation.

```sh
npm ci
npm run check
# Optional real bili test against a local mock upstream
BILI_TEST_BINARY="$(command -v bili)" npm test
paseo plugin install "$PWD"
paseo plugin reload paseo-billion-context
```

Provider-specific environment patches and persisted conversation identity live in `server/providers.ts`. Verify launch, routing and resume semantics before registering another adapter. Process supervision lives in `server/proxy.ts`, bounded response parsing in `server/metrics.ts`, settings and RPCs in `shared/`, and bilingual components in `client/`.

Finish active turns before running `paseo plugin remove paseo-billion-context`. External processes and bili conversation storage remain intact.

[MIT](LICENSE)
