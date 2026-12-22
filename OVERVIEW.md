Billion Context routes interactive Paseo sessions through a local `bili` proxy for context compression. Type `/bili` to see context usage, compressed blocks and cache hits. History playback skips the proxy.

**[Install the kogekiplay/billion-context compatibility fork](https://github.com/kogekiplay/paseo-billion-context/blob/main/docs/install-bili.md)** · This optional community build can coexist with upstream bili.

The `acp_status` overview shows billed input and local estimates separately. Expand it to see the context breakdown, active blocks, compressible ranges, whole-block restore counts when available, and the original report. The overview counts archived blocks that Bili can no longer restore separately. When the cause of a history change is unclear, the notice suggests checking client auto-compaction and plugin settings. The standalone view of uncompressed ranges folds into one line. Expand it to see the ranges, the number of protected messages without IDs and the original text.

Chat shows collapsible notices for compressed block lists, search results and block expansions. A compression notice shows which messages were kept and which ranges were skipped because of invalid references, overlap or prior compression. When chat recognizes a complete receipt at either end of a reply, it can collapse just the receipt. Headings, progress updates, inline code, bold text and model overload errors stay visible. To read a historical quote from a protected message, open the original notice. Standalone failure notices distinguish confirmed invalid message IDs from unknown IDs (`stale-ref`). Expand a notice to see the affected IDs and the reason. For unknown IDs, check the latest `acp_status` ranges. If Gemini reports a missing `thought_signature`, the notice suggests how to recover. Notices support English and Simplified Chinese.

The plugin starts one shared process on the daemon host by default. You can point it to an existing trusted HTTP proxy running `bili` on loopback instead.

You need Paseo 0.21.2 or later, a separate copy of [billion-context](https://github.com/ranxianglei/billion-context) on the daemon host and a signed-in CLI. The tested macOS setup used `bili` 0.1.219 and `agy` 1.5.30. Codex and Claude Code routing requires Node.js 22.18 or later.

**Windows requires plugin 0.2.8 or later.** Tests on Windows 11 with Paseo 0.21.5 and Node.js 26.13 confirmed managed proxy startup, a single running instance after plugin reload with the old process gone, the Codex `app-server` handshake and Claude Code argument forwarding. Tests with the actual `codex.exe` and a local mock upstream also verified tool injection and response handling. Windows testing did not cover live model replies or `agy`. Graceful shutdown via POSIX signals is not guaranteed on Windows.

If you use a custom gateway, set Codex to follow its existing upstream configuration when first enabling it. Leave your login credentials and API keys unchanged.

- **Antigravity** is on by default and uses Google Cloud Code unless you change the origin.
- **Codex** is off by default. It supports the built-in OpenAI provider and reads `config.toml` and environment variables for routing. You can select ChatGPT or the OpenAI API explicitly.
- **Claude Code** is off by default. It reads `settings.json` and environment variables for the Anthropic Messages endpoint. Bedrock, Vertex and Foundry are unsupported.

Compression starts enabled for all workspaces. A session can override the workspace filter on its next open, subject to the global and provider switches.

Only interactive Codex and Antigravity sessions in managed mode can reuse a proxy after a health check times out at startup. The same instance must still be running and have passed a check within the last 60 seconds. If the proxy is unavailable, **Continue if unavailable** lets the session start without compression by default. Turning it off prevents a direct connection to the upstream but may block the session from starting. Stopping or restarting the shared process can interrupt all active requests through it.

Local `bili` stores sessions on the daemon host and forwards model requests, including prompts, tool results and authentication data, to the selected upstream. Choose trusted endpoints. Automatic proxy detection reads host environment variables and, on macOS, system proxy settings. The panel receives session IDs and metrics without conversation text.
