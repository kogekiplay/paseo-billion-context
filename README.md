# Paseo Billion Context

[English](README.en.md) · [Paseo](https://paseo.sh) · [billion-context](https://github.com/ranxianglei/billion-context)

在 Paseo 的 Antigravity CLI、Codex 和 Claude Code 会话里使用 `bili` 压缩上下文。插件托管一个共享的本地代理，支持按工作区或会话开关。输入 `/bili` 可查看当前会话的上下文用量、压缩块、缓存命中率和诊断信息。

默认接入 Antigravity。Codex 和 Claude Code 可在插件设置中单独开启。只处理交互式会话，跳过历史回放。

## 预览

以下截图使用示例数据。实际用量和缓存命中率随会话而变化。

![会话面板中的上下文用量、压缩块和缓存命中率](assets/preview-session.zh-CN.png)

![Billion Context 插件设置](assets/preview-settings.zh-CN.png)

## 安装

需要 Paseo ≥ 0.21.2。先确认所用 CLI 已登录且能在 Paseo 中正常运行。可在插件设置中安装维护版 `bili`，也可使用已有程序或外部代理。插件内安装和 Codex、Claude Code 接入都需要 **Paseo daemon 所在主机** 安装 Node.js ≥ 22.18。插件内安装还需要 npm。已在 macOS 上使用 Paseo 0.21.2、`agy` 1.5.30 和 `bili` 0.1.219 验证。

**Windows 需插件 0.2.8 或更高版本。** 在 Windows 11、Paseo 0.21.5 和 Node.js 26.13 上已实测托管代理启动、插件重载后旧进程退出且仅保留一个实例、Codex `app-server` 握手和 Claude Code 参数透传。另用真实 `codex.exe` 连接本地模拟上游，验证了工具注入和回复流程。未在 Windows 上验证真实模型回答或 `agy`。Windows 不保证通过 POSIX 信号优雅退出。

Codex 和 Claude Code 默认关闭，请在插件设置中按需开启。首次启用 Codex 时，若使用自定义中转，上游请选择「沿用 Codex 设置」。保留现有登录凭据和 API 密钥，无需改写。

插件可直接启动原生 `.exe`，也可解析标准 npm 启动脚本对应的入口。自定义脚本可能启动失败，不保证自动回退。自动代理检测在各平台读取环境变量，仅在 macOS 额外读取系统代理设置。

在 daemon 主机上检查 CLI 并安装插件。

```sh
agy --version  # 或 codex --version、claude --version
paseo plugin install git:kogekiplay/paseo-billion-context
```

在 Paseo 客户端允许加载 **Billion Context**。插件代码在主机与客户端运行，仅安装可信来源。

### 安装或更新维护版 bili

已有会话时，先记录「bili 程序」原值并核对数据目录。维护版默认使用 `dev` 通道，插件不会迁移历史。手动安装可沿用固定版本 `paseo-0.1.219-8` 的步骤，将打印的绝对路径填入「bili 程序」并保存。[安装、数据目录与回滚指南](docs/install-bili.zh-CN.md)

1. 在目标主机打开「设置 → 插件 → Billion Context → 设置」，在「代理」选择「插件托管」并保存。
2. 在「维护版 bili」点击「检查更新」，查询 GitHub 上 `kogekiplay/billion-context` 的稳定发布版。「打开设置时检查更新」默认关闭，开启并保存后，打开设置只查询发布信息。
3. 等共享代理空闲，点击「安装并切换维护版」或相应版本的安装、升级按钮。可跳过上一步直接安装。只有明确点击才会下载并切换。保持设置页打开，等插件保存路径。切换可能重启代理，不会自动开启压缩。
4. 按需启动代理，在「概览」确认「运行中」、版本和上游代理来源。需回滚时，等代理空闲后点击「切回原路径」，或在「bili 程序」填回原值并保存。

主机校验 GitHub 发布包的 SHA-256，按 `server/bili-runtime/package-lock.json` 用 `npm ci --ignore-scripts` 从 npm 官方仓库安装锁定依赖。依赖变化需先更新插件以适配。安装按版本写入独立的 `plugin` 子目录，保留手工安装。检查和安装请求不含会话内容。

也可在主机用 `npm install -g billion-context@0.1.219` 全局安装上游原版，运行 `bili --version` 核对后，将「bili 程序」设为 `bili`。

### 验证会话

在「接入范围」启用需要的类型。新建对应会话，发送「请调用内置 acp_status，报告上下文窗口和压缩块数」。再输入 `/bili`，或在命令中心选择「上下文压缩」。

新会话压缩块为 0 属正常现象。`acp_status` 查询状态，`bili` 会随对话增长按自身策略提供压缩。首次请求可能没有缓存样本，面板显示「—」。

独立显示的 `acp_status` 未压缩范围视图可折叠为一行。展开后可查看各个范围、受保护的无编号消息数量和原文。

### 三种接入方式

| 会话 | 代理如何接入 |
| --- | --- |
| Antigravity | 启动时注入 `CLOUD_CODE_URL`，保留版本检查和 `agy acp` 参数。默认上游是 Google Cloud Code。 |
| Codex | 内置 OpenAI provider 通过 `-c openai_base_url=…` 指定本次启动的地址。订阅登录可选 ChatGPT，密钥登录可选 OpenAI API。使用已有网关时选择「沿用 Codex 设置」。 |
| Claude Code | 从用户设置或环境读取 `ANTHROPIC_BASE_URL`，默认使用 Anthropic。用进程级 `--settings` 合并地址，并保留 SDK 的其他内联设置。 |

**Codex 模型列表和请求地址相互独立。** 插件不编辑 `config.toml`、登录凭据或 `model_catalog_json`。例如，仍可让 Magpie 管理模型列表，同时将请求经 bili 发给 ChatGPT。网关独有的模型别名可能无法在官方上游调用。检测到标准 `[mcp_servers.bili]` 时，仅对本次受管启动临时禁用它，避免代理和 MCP 重复提供工具。终端里的独立 Codex 不受影响。

**自定义 Codex provider** 仅支持「沿用 Codex 设置」。顶层 `model_provider` 指定的 ID 可包含英文字母、数字、下划线和短横线。插件按大小写精确匹配唯一的 `[model_providers.<id>]`，优先使用该表的 `base_url`，忽略顶层 `openai_base_url` 和环境变量中的网关。该表须显式设置 `wire_api = "responses"`，地址须为 HTTPS 或回环 HTTP。插件仅对本次 `app-server` 调用追加地址覆盖 `-c model_providers.<id>.base_url="http://127.0.0.1:<port>/bili/<原端点>"`。Codex 继续从原配置读取请求头和令牌，启动参数中不含这些字段。

自定义路由仅识别常规单行配置。启用 profile、使用多行字符串、所选表或路由字段缺失或重复、地址不安全、协议不受支持，或显式选择官方上游时，插件会拒绝注入并按「故障时放行」设置处理。

Claude Code 适配 Anthropic Messages 协议，不接管 Bedrock、Vertex 或 Foundry。已有启动包装器冲突时遵循故障放行策略。若调用者单独指定 Claude 设置文件或内联上游，保留原启动方式。完成一次请求后在面板核对实际统计。上游鉴权、配额和余额仍由原服务管理。

### 从静态环境变量迁移

先备份 Paseo 的 `config.json`，让插件在独立端口启动，确认概览健康。只移除 `agents.providers.antigravity.env` 中原来为 `bili` 设置的 `CLOUD_CODE_URL`，并将 `NO_PROXY` 和 `no_proxy` 恢复为改动前的值。保留其他变量，然后运行 `paseo reload`。

未清理的静态地址在关闭插件或故障放行时仍然生效。保持旧代理运行，等已使用它的会话结束或重开后再自行停用。不要同时通过两个代理写入同一个会话。无需改动 provider 的 `command` 或 `wrap`。

## 配置

在插件的「设置」页编辑，点击「保存」。设置存放在 Paseo 主机上。更改路由后，在当前轮结束时执行 `paseo agent reload <agent-id>` 让已有会话重新打开。重开会打断运行中的请求。

| 设置 | 默认值与行为 |
| --- | --- |
| 启用压缩 | 默认开启。关闭时跳过注入，停止受管代理。 |
| 工作区 | 留空表示全部。按逗号或换行分隔，精确匹配工作区 ID 或工作目录绝对路径。 |
| 会话压缩策略 | 面板内选择「跟随设置」「开启」或「关闭」。单会话设置保存在 Paseo agent 元数据中，优先于工作区列表，仍受总开关和对应类型开关限制。 |
| 故障时放行 | 默认开启。代理失败时告警并使用原启动配置。显式选定 Codex 官方上游时，放行也直连该上游。 |
| 插件托管 | 默认运行 `bili start`，只监听 IPv4 回环。端口 0 自动分配，亦可指定空闲端口 1024–65535。进程重启沿用原端口，插件重载后自动端口可能改变。长期使用建议固定端口。 |
| 外部代理 | 填写可信的本机 HTTP 地址，如 `http://127.0.0.1:8787`。外部实例自行管理上游和模型预算。插件只检测和使用，不会启动或停止它。 |
| 上游代理 | 自动检测、手动指定或直连。手动模式只接受不含账号密码的 HTTP(S) 代理地址。 |
| Cloud Code 地址 | 默认 `https://daily-cloudcode-pa.googleapis.com`。必须使用可信的 HTTPS 源站，不带路径、查询参数或凭据。该站点会收到 Antigravity 请求和认证信息。 |
| 上下文窗口、最大输出 | 受管模式下可分别填写模型 ID 到正整数 token 数的 JSON 对象。默认留空，沿用 bili。 |

仅在托管模式下打开 Codex 或 Antigravity 交互式会话时，若健康探测超时，插件可暂时沿用过去 60 秒内验证通过且仍在运行的同一代理实例。代理确实不可用时，默认开启的「故障时放行」允许会话跳过压缩继续启动。关闭此选项可避免直连上游，但也可能导致会话无法启动。

**自动检测**优先使用主机环境中的 `BILI_UPSTREAM_PROXY`，再检查大小写两种形式的 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY`，最后读取 macOS 的 HTTPS / HTTP 系统代理。没有可用配置时直连。普通代理检测会尊重 `NO_PROXY`。不解析 PAC 脚本或 SOCKS 地址。系统代理变化后，可在概览中重启受管代理。

**模型预算**需要匹配面板显示的实际模型 ID，包括推理档位。下面仅演示格式，请按上游实际支持的限制填写。

| 字段 | 示例 |
| --- | --- |
| 上下文窗口 | `{"gemini-4-neon-xhigh":1048576}` |
| 最大输出 | `{"gemini-4-neon-xhigh":65536}` |

在 `bili` 0.1.219 的实测中，部分 Gemini 4 模型会回退到 200,000 的窗口，另一些模型即便窗口为 1,048,576，也可能把 262,144 的请求输出限制为 65,536。窗口和最大输出是两个独立限制。覆盖通过 `BILI_LAUNCHER_MODEL_WINDOWS` 和 `BILI_LAUNCHER_MODEL_MAX_OUTPUTS` 传给受管进程，客户端运行时信息和上游限制仍可能生效。用 `acp_status` 的 `OUTPUT BUDGET CLAMP` 核对实际结果。

## 工作原理与故障排查

- `agent.open.before` 在创建、恢复、刷新或导入交互会话时运行。对 Antigravity，代理健康后将 `CLOUD_CODE_URL` 设为 `http://127.0.0.1:<port>/bili/<HTTPS源站>`，同时合并进程、provider 和本次请求中两种大小写的免代理列表，加入 `127.0.0.1,localhost,::1`。保留 `agy --version` 和原有 ACP 启动参数。
- **`failOpen` 仅在打开会话时生效**，无法补救已发出的请求。外部代理只读，插件不控制其进程。
- 面板打开时每 5 秒从主机读取 `/__bili/health`、`/__bili/stats` 和 `/__bili/cache-report`。当前会话按 Antigravity 的 Conversation ID、Codex 的线程 ID 或 Claude 的会话 ID 精确匹配。概览列出最近 5 个会话，诊断显示透传、未知路径和冲突数。重启后，部分统计要等下一次请求才会重新出现。
- 代理健康只表示本地服务可用。若模型请求超时，检查上游代理和登录状态。可运行 `paseo plugin logs paseo-billion-context` 查看插件告警。Web 界面按钮打开 `/__bili/`，回环地址适用于与 daemon 同机的客户端。
- 插件读取代理和 provider 环境变量，并按接入类型读取 Codex 的 `config.toml` 或 Claude Code 的 `settings.json`。本地 `bili` 处理完整模型流量，将提示词和工具结果转发给所选上游，并在 daemon 主机上存储会话。插件不重写这些配置文件。面板 RPC 只返回必要的会话标识和统计，不返回对话内容、标题、原始缓存报告或上游代理凭据。请保护好本机存储和 Web 界面。

### 托管代理恢复与排查

- 默认每 10 秒定时探测，单次超时 6 秒。仅定时探测连续失败至少 3 次且已过 60 秒启动宽限，才可能触发停机恢复。还需连续确认空闲至少 180 秒，或持续至少 360 秒未发现活跃请求。活动未知会中断连续空闲计时，`inFlight > 0` 会重置两项计时。停止托管子进程前会复查健康和活动状态。
- 查看插件日志，`busy` 表示仍有请求，`backoff` 表示异常退出或卡住后按 1 至 30 秒指数退避重试，`cooldown` 表示熔断（5 分钟内自动重启 5 次后，等待 5 分钟再试）。
- 手动停止会暂停自动恢复，点击启动可恢复。停止或重启最多等 5 秒让请求结束。在 POSIX 系统上，发送 SIGTERM 后最多等 12 秒再发 SIGKILL。手动重启会等旧进程退出后再启动新进程。Paseo 卸载窗口约 2 秒，插件跳过请求等待，可能强制终止。请求可能中断，卸载返回时进程也可能尚未退出。

### 安全更新与回滚

1. **生产环境先等所有 Agent 停止推理。** 备份设置并记录端口，在 `/bili` 停止托管代理，确认子进程已退出。
2. 更新或重载插件，必要时启动代理。确认端口与原来一致且健康检查通过后再恢复使用。重载可能改变自动分配的端口，若有变化需重开受影响的会话。
3. 回滚时重复停机步骤，恢复上一版插件和备份设置，再次核验。保留数据库，不做清理。**v0.2.5 有误杀忙碌代理的风险。**

## 开发

使用 Node.js ≥ 22.18。Paseo 从 TypeScript 入口加载插件，`dist/` 只用于本地构建检查。

```sh
npm ci
npm run check
# 可选，使用真实 bili 和本机模拟上游验证两种模型预算
BILI_TEST_BINARY="$(command -v bili)" npm test
# 开发环境安装本地目录
paseo plugin install "$PWD"
paseo plugin reload paseo-billion-context
```

`server/providers.ts` 注册 provider 的环境注入与会话 ID 解析逻辑。`server/proxy.ts` 管理共享进程，`server/metrics.ts` 限制统计响应的大小与字段。添加 provider 前需单独验证它的启动协议、流量转发方式和恢复行为。相关设置和 RPC 契约位于 `shared/`，双语界面位于 `client/`。

卸载前先结束或重开使用代理的会话。运行 `paseo plugin remove paseo-billion-context` 移除插件，外部进程和 bili 会话存储将保留。

[MIT](LICENSE)
