Billion Context routes interactive Paseo sessions through a local `bili` proxy for context compression. Type `/bili` to see context usage, compressed blocks and cache hits. History playback skips the proxy.

**[Install the kogekiplay/billion-context compatibility fork](https://github.com/kogekiplay/paseo-billion-context/blob/main/docs/install-bili.md)** · This optional community build can coexist with upstream bili.

The standalone, collapsible `acp_status` overview shows input usage and local estimates in separate columns and expands to show the context breakdown, compressed blocks, compressible ranges and original text. When available, the details also show how often entire blocks were restored. The standalone `acp_status` view of uncompressed ranges folds into one line. Expand it to see the ranges, the number of protected messages without IDs and the original text.

Chat shows separate collapsible notices for compressed block lists, search results from summaries and original text, and block expansions. Compression notices identify which messages were kept. They also show which ranges were skipped because of invalid references, overlap with another range, or content that was already compressed. If chat recognizes the last line of an assistant message as a complete compression success notice, it collapses that line separately and preserves the Markdown formatting of the reply. When chat collapses a compression notice at the start of a reply, a bold paragraph or a model overload error immediately below it stays visible. Chat can collapse standalone compression failure notices for both confirmed invalid message IDs and unknown IDs (`stale-ref`). Expand a notice to see which IDs were affected and why compression failed. For unknown IDs, check the candidate ranges in the latest `acp_status` output. If Gemini reports a missing `thought_signature`, the notice suggests how to recover. Notices support English and Simplified Chinese and let you view the original text.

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
