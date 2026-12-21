Billion Context 通过本地 `bili` 代理压缩 Paseo 交互式会话的上下文。输入 `/bili` 可查看上下文用量、压缩块和缓存命中率。历史回放会跳过代理接入。

**[安装 kogekiplay/billion-context 兼容版](https://github.com/kogekiplay/paseo-billion-context/blob/main/docs/install-bili.zh-CN.md)** · 可选社区版，可与原版共存。

`acp_status` 的独立上下文概览支持折叠，分列显示输入用量和本地估算，展开后可查看上下文构成、压缩块、可压缩范围及原文。如果有整块恢复记录，详情还会显示恢复次数。独立显示的 `acp_status` 未压缩范围视图可折叠为一行。展开后可查看各个范围、受保护的无编号消息数量和原文。

聊天中的已压缩块列表、摘要和原文搜索结果、块展开记录各自显示为可折叠的通知。压缩通知会说明保留了哪些消息。通知还会按原因列出跳过的范围，区分引用失效、范围重叠和内容已压缩三种情况。如果能确认助手消息的最后一行是完整的压缩成功回执，聊天界面会单独折叠该行，保留正文的 Markdown 格式。折叠回复开头的压缩回执后，紧随其后的加粗段落或模型过载提示仍然可见。聊天界面可折叠独立的压缩失败回执，区分已确认失效的消息编号和未知编号（`stale-ref`）。展开回执可查看涉及的编号和失败原因。遇到未知编号时，请根据最新的 `acp_status` 结果核对候选范围。若 Gemini 报错提示缺少 `thought_signature`，通知会给出恢复建议。通知支持简体中文和英文，可查看原文。

插件默认在 daemon 主机上启动一个共享进程，也可连接该主机回环地址上已有的可信 `bili` HTTP 代理。

需要 Paseo 0.21.2 或更高版本，daemon 主机上需另备 [billion-context](https://github.com/ranxianglei/billion-context)，并登录所用 CLI。macOS 验证环境使用 `bili` 0.1.219 和 `agy` 1.5.30。Codex 和 Claude Code 接入需要 Node.js 22.18 或更高版本。

**Windows 需插件 0.2.8 或更高版本。** 在 Windows 11、Paseo 0.21.5 和 Node.js 26.13 上已实测托管代理启动、插件重载后旧进程退出且仅保留一个实例、Codex `app-server` 握手和 Claude Code 参数透传。另用真实 `codex.exe` 连接本地模拟上游，验证了工具注入和回复流程。未在 Windows 上验证真实模型回答或 `agy`。Windows 不保证通过 POSIX 信号优雅退出。

首次启用 Codex 时，若使用自定义中转，上游请选择「跟随配置」。保留现有登录凭据和 API 密钥，无需改写。

- **Antigravity** 默认开启，上游默认为 Google Cloud Code，可更改源站。
- **Codex** 默认关闭。仅支持内置 OpenAI provider，默认从 `config.toml` 和环境变量读取路由配置，也可指定 ChatGPT 或 OpenAI API。
- **Claude Code** 默认关闭。从 `settings.json` 和环境变量读取 Anthropic Messages 地址，不支持 Bedrock、Vertex 或 Foundry。

压缩总开关默认开启，范围涵盖全部工作区。单会话策略可覆盖工作区筛选，下次打开会话时生效，仍受总开关和对应类型开关限制。

仅在托管模式下打开 Codex 或 Antigravity 交互式会话时，若健康探测超时，插件可暂时沿用过去 60 秒内验证通过且仍在运行的同一代理实例。代理确实不可用时，默认开启的「故障时放行」允许会话跳过压缩继续启动。关闭此选项可避免直连上游，但也可能导致会话无法启动。停止或重启共享进程可能中断所有经过该代理的请求。

本地 `bili` 在 daemon 主机上存储会话，并将包含提示词、工具结果和认证信息的模型请求转发给所选上游。请只选择可信地址。自动检测网络代理时，插件会读取主机环境变量，在 macOS 上还会读取系统代理设置。统计面板接收会话标识和指标，不接收对话正文。
