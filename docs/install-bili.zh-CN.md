# 为 Paseo 安装 bili 兼容版

[English](install-bili.md)

> **已有会话？安装并切换前先[核对会话目录并备份](#切换前核对数据目录)。** 维护版默认使用 `dev` 通道（`billion-context-dev/sessions`），上游原版默认使用 `billion-context/sessions`。插件不会迁移历史。即使版本号相同，换版也可能读不到旧压缩块。

## 在插件内安装或更新

在 **Paseo daemon 主机** 上准备 Node.js ≥ 22.18 和 npm。以下操作只适用于「插件托管」模式。外部代理由其管理者更新。

1. 选中目标主机，打开「设置 → 插件 → Billion Context → 设置」。在「代理」中选择「插件托管」，记下「bili 程序」原值，保存待处理的修改。
2. 在「维护版 bili」点击「检查更新」。主机查询 GitHub 上 `kogekiplay/billion-context` 的稳定 Release，按完整版本号比较 `paseo-X.Y.Z-N` 构建。「打开设置时检查更新」默认关闭，开启并保存后，下次打开设置只查发布信息，绝不自动下载安装。
3. 等共享代理的请求全部结束，点击「安装并切换维护版」或带版本号的「安装并切换到…」「升级并切换到…」。只有这一步授权下载、安装和切换。也可跳过检查直接点击，主机会重新查询最新稳定版。保持设置页打开，等到路径保存成功。
4. 切换可能重启共享代理。若压缩已关闭，按需手动开启。若曾手动停止代理，在「概览」点击「启动」。核对「运行中」、地址、版本和上游代理来源。已有会话还需[检查压缩状态](#启动检查与切回)。

「已配置版本」来自程序路径。已识别的维护版比公开版新时，插件会阻止降级。`bili` 或其他未识别路径会显示「自定义或未识别」。代理忙碌、无法确认空闲、设置已更改或出现新草稿时，插件会跳过切换。核对当前路径，保存或重新加载设置，等空闲后重试。

**下载与校验。** 检查只访问 `api.github.com`。安装时主机从 GitHub 及其发布资源 CDN 获取预构建包，核对文件大小和 SHA-256，再按插件随附的 `server/bili-runtime/package-lock.json` 运行 `npm ci --ignore-scripts`，从 `registry.npmjs.org` 获取锁定依赖。安装脚本已禁用，插件还会核验包信息、入口并运行 `--version`。若新版依赖与锁文件不匹配，需等插件更新适配。GitHub 和 npm 收到相应的发布或包请求，检查和安装不上传会话内容或模型凭据。

**程序位置与回滚。** macOS / Linux 使用 `~/.local/share/paseo-bili/plugin/<版本>`，Windows 使用 `%LOCALAPPDATA%\PaseoBili\plugin\<版本>`。各版本独立存放，保留手动安装和旧版本。切换成功后，待代理空闲可点「切回原路径」。若按钮已消失，手动填回「bili 程序」原值并保存。若改过会话目录，也要恢复相应配置并重新核验。

## 手动安装固定版本 paseo-0.1.219-8

[kogekiplay/billion-context](https://github.com/kogekiplay/billion-context/tree/paseo-0.1.219-8) 是基于上游 v0.1.219 的可选社区版。它引入了[上游 PR #7915](https://github.com/ranxianglei/billion-context/pull/7915) 的 Gemini 回合完整性修复。重复的工具结果可能让 Gemini 并行调用在回放时缺少签名。新版仅在能核验原始调用及其对应结果时恢复被拆分的批次。它还处理 Codex WebSocket 的 `response.interrupt` 竞态，无法消除所有签名或中断错误。

部分 CloudCode 请求会把工具结果标为 `model`。`-8` 继续支持这种格式，并修复了另一种情况。原生 CloudCode 的一组并行调用以单个 ASCII 空格开头时，旧压缩块可能误将带签名的首个调用折叠。Bili 会先核对原始签名、调用与结果的编号以及对应摘要，再为本次请求恢复这对调用和结果。空格仍保持折叠。若确认批次被拆分且无法安全恢复，Bili 会在本机拦截请求并返回不可重试的 HTTP 400。长历史的快照校验采用分段计算，减少临时内存占用。

`-8` 保留了 `-7` 的大请求修复，按 `input` 数组中的每一项读取大型 Codex Responses HTTP 请求。长会话从 WebSocket 切回 HTTP 时，Bili 可以先压缩历史，无需把整个请求解码成一个字符串。如果单个字段、单条输入或转发前的请求体仍超过 Node.js 的单字符串长度上限，Bili 会在本机返回 HTTP 413（`responses_string_too_long`，`x-bili-retryable: false`）。请勿原样重试。大请求仍可能耗尽内存。

在 daemon 主机上用 Node.js ≥ 22.18 和 npm 安装 [GitHub Release](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-8) 预构建包。无需安装 Git 源码或更改全局命令。安装包的 SHA-256 为

```text
42d88ca99036c43498e5aa78ec62ffaed12c4424f48df28d7f5f90a78657943f
```

以下命令会先下载到临时目录并校验 SHA-256。目标目录已存在或任一步失败时，请停止操作，保留现有安装。

### macOS / Linux

```sh
prefix="$HOME/.local/share/paseo-bili/0.1.219-8"
bin="$prefix/node_modules/.bin/bili"
(
  set -eu
  node --version
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  pkg="$tmp/billion-context-0.1.219-paseo.8.tgz"
  curl -fsSL 'https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-8/billion-context-0.1.219-paseo.8.tgz' -o "$pkg"
  node -e 'const hash = require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex");
    if (hash !== "42d88ca99036c43498e5aa78ec62ffaed12c4424f48df28d7f5f90a78657943f") throw Error("SHA-256 mismatch")' "$pkg"
  mkdir -p "$(dirname "$prefix")"
  mkdir "$prefix"
  npm install --prefix "$prefix" --ignore-scripts --no-audit --no-fund "$pkg"
  "$bin" --version
  printf '%s\n' "$bin"
)
```

### Windows PowerShell

```powershell
$prefix = Join-Path $env:LOCALAPPDATA 'PaseoBili\0.1.219-8'
$bin = Join-Path $prefix 'node_modules\billion-context\dist\index.js'
& {
  $ErrorActionPreference = 'Stop'
  node --version
  if ($LASTEXITCODE -ne 0) { throw 'Node.js failed' }
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    $pkg = Join-Path $tmp 'billion-context-0.1.219-paseo.8.tgz'
    Invoke-WebRequest -UseBasicParsing -Uri 'https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-8/billion-context-0.1.219-paseo.8.tgz' -OutFile $pkg
    if ((Get-FileHash -LiteralPath $pkg -Algorithm SHA256).Hash -ne '42d88ca99036c43498e5aa78ec62ffaed12c4424f48df28d7f5f90a78657943f') { throw 'SHA-256 mismatch' }
    New-Item -ItemType Directory -Path $prefix | Out-Null
    npm.cmd install --prefix "$prefix" --ignore-scripts --no-audit --no-fund "$pkg"
    if ($LASTEXITCODE -ne 0) { throw 'Installation failed' }
    node "$bin" --version
    if ($LASTEXITCODE -ne 0) { throw 'Version check failed' }
    Write-Output $bin
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force
  }
}
```

上例使用 Node.js 22.18+ 运行 JS 入口。

**Windows 需插件 0.2.8 或更高版本。** `-8` 尚未在 Windows 上实测。此前在 Windows 11、Paseo 0.21.5 和 Node.js 26.13 上已实测托管代理启动、插件重载后旧进程退出且仅保留一个实例、Codex `app-server` 握手和 Claude Code 参数透传。另用真实 `codex.exe` 连接本地模拟上游，验证了工具注入和回复流程。未在 Windows 上验证真实模型回答或 `agy`。Windows 不保证通过 POSIX 信号优雅退出。Claude Code 的 `--settings` 参数过长时可能超出 Windows 命令行长度限制。

Codex 和 Claude Code 默认关闭，请在插件设置中按需开启。首次启用 Codex 时，若使用自定义中转，上游请选择「跟随配置」。保留现有登录凭据和 API 密钥，无需改写。

插件可直接启动原生 `.exe`，也可解析标准 npm 启动脚本对应的入口。自定义脚本可能启动失败，不保证自动回退。自动代理检测在各平台读取环境变量，仅在 macOS 额外读取系统代理设置。

## 核验、启用与切回

手动安装 `paseo-0.1.219-8` 时，核对 `--version` 首行。该构建应显示 `0.1.219 (b5f65254)`，原版为 `0.1.219 (9c4e7d4b)`。若指纹不符，请勿切换。

### 切换前核对数据目录

macOS、Linux 和 Windows 均以 `XDG_DATA_HOME` 为数据根目录。未设置时，使用运行 Paseo daemon 的用户主目录下的 `.local/share`。Windows 上的安装位置不决定数据位置。

| 构建 | 数据通道 | 默认会话目录（相对数据根目录） |
|---|---|---|
| 上游 v0.1.219（`9c4e7d4b`） | `main` | `billion-context/sessions` |
| 社区版 paseo-0.1.219-8（`b5f65254`） | `dev` | `billion-context-dev/sessions` |

公开版 `-1`、`-2`、`-3`、`-5`、`-6`、`-7` 和 `-8` 均使用 `dev` 通道。确认新旧版本打开的是同一个 `index.db` 后，无需迁移或修改路径。保留旧入口以便切回。

优先级从高到低为 `BILI_SESSIONS_DIR`、bili 配置中的 `sessions.dir`、上表默认值。托管进程继承 daemon 的环境，终端临时设置不会改变已运行的 daemon。核对主机、运行用户、程序路径、端口和监听 PID，确认该实例实际打开的 `index.db`。记录原配置、一个旧会话的压缩块数和近期请求转发量。

### 备份与接续

1. 等共享代理上的请求结束，在 `/bili` 停止托管代理，确认旧进程退出、端口释放且没有其他实例写库。备份配置和整个会话目录，保留同一时点的 `index.db`、`index.db-wal`、`index.db-shm`（若存在）及其他文件。不要单独复制运行中的主库或混用不同快照的 WAL。
2. 为各库生成 SQLite 快照时，下方示例沿用手动安装步骤的 `$bin`。若已有支持 `storage backup` 的程序，先把 `$bin` 设为其绝对路径（Windows 使用 JS 入口）。输入已核实的会话目录绝对路径。命令只为备份进程指定目录。`bili storage backup` 通过 SQLite `VACUUM INTO` 生成包含已提交 WAL 数据的一致快照，并执行 `quick_check`。会话目录下的 `backups` 默认只保留最近 3 份，示例保留 5 份，超出会删除旧快照。先将需长期保留的备份另存到受限目录，确认备份成功再继续。

macOS / Linux

```sh
printf 'Sessions directory: '
IFS= read -r sessions
case "$sessions" in
  /*) if test -f "$sessions/index.db"; then
        BILI_SESSIONS_DIR="$sessions" "$bin" storage backup --keep 5
      else
        printf 'Missing index.db\n' >&2
      fi ;;
  *) printf 'Absolute path required\n' >&2 ;;
esac
```

Windows PowerShell

```powershell
$sessions = Read-Host 'Sessions directory'
if ($sessions -notmatch '^[A-Za-z]:[\\/]' -or !(Test-Path -LiteralPath (Join-Path $sessions 'index.db') -PathType Leaf)) { throw 'Check the absolute sessions path' }
$prior = $env:BILI_SESSIONS_DIR
try {
  $env:BILI_SESSIONS_DIR = $sessions
  node "$bin" storage backup --keep 5
  if ($LASTEXITCODE -ne 0) { throw 'Backup failed' }
} finally {
  if ($null -eq $prior) { Remove-Item Env:BILI_SESSIONS_DIR -ErrorAction SilentlyContinue }
  else { $env:BILI_SESSIONS_DIR = $prior }
}
```

**两边已有数据时先停在这里。** 分别保留一致备份和原目录。不要整库覆盖、拼接压缩块编号或清空历史。先在副本上按会话核验并合并，确认新增历史和其他会话未丢失；无法确认时请寻求帮助。

只有原目录有历史时，让新版继续使用该目录。若 daemon 已通过环境变量指定正确路径，保持不变。否则在实际使用的 bili 配置中合并以下字段，保留其他设置。默认配置为 `XDG_CONFIG_HOME` 下的 `billion-context/billion-context.json`，未设置时以用户主目录下的 `.config` 为根。若指定了 `BILI_CONFIG_FILE`，核对其指向的文件。

将示例替换成会话目录的完整绝对路径，不含文件名，不使用主目录缩写或变量。Windows 示例为 `D:/BiliData/sessions`。

```json
{"sessions":{"dir":"/srv/bili-data/sessions"}}
```

### 启动、检查与切回

插件内安装成功后会自动保存程序路径。手动安装时，在「设置 → 插件 → Billion Context → 设置 → 代理 → bili 程序」填入安装命令打印的绝对路径并保存，不加引号、`node` 或参数。按需启动，确认同端口只有一个预期实例，检查健康、版本和实际库路径。托管启动使用 `--no-auto-update`。

重开旧会话，在下一次正常使用时对照压缩块数和转发量。若原有压缩块突然变为 0、请求异常膨胀、出现 `context_length_exceeded` 或反复重连，先暂停重试，复核目录和实例。健康检查和版本号无法证明状态已接续。

回滚到 `0.1.219 (7f479e90)` · [paseo-0.1.219-7](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-7) · [billion-context-0.1.219-paseo.7.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-7/billion-context-0.1.219-paseo.7.tgz)

SHA-256 `92e3090c3e0781748ab12c0f7324ace400c8763bef76e6e1e9a5ac58cb6e4d1f`

回滚到 `0.1.219 (fec2acb4)` · [paseo-0.1.219-6](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-6) · [billion-context-0.1.219-paseo.6.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-6/billion-context-0.1.219-paseo.6.tgz)

SHA-256 `5d8bfe2ac5713da33f9c760574e2b4b17cf5923fb0d1b2d4b7945cf34abf88b8`

回滚到 `0.1.219 (67011f40)` · [paseo-0.1.219-5](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-5) · [billion-context-0.1.219-paseo.5.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-5/billion-context-0.1.219-paseo.5.tgz)

SHA-256 `915771f3e0860d8f9bdd48da9dade30673c58ea90d61760b76d6ede7f72eb575`

回滚到 `0.1.219 (6e97d5a5)` · [paseo-0.1.219-3](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-3) · [billion-context-0.1.219-paseo.3.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-3/billion-context-0.1.219-paseo.3.tgz)

SHA-256 `e61877c858f7e6cad09ef51ace007120156e310c8cf1b1a1c1a3ec898d05d385`

回滚到 `0.1.219 (e790dabb)` · [paseo-0.1.219-2](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-2) · [billion-context-0.1.219-paseo.2.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-2/billion-context-0.1.219-paseo.2.tgz)

SHA-256 `17d98f633d14c06c1dbfe8807ea803d72a85212a35f8d308a4e24d94d4eb06e9`

回滚到 `0.1.219 (12804e50)` · [paseo-0.1.219-1](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-1) · [billion-context-0.1.219-paseo.1.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-1/billion-context-0.1.219-paseo.1.tgz)

SHA-256 `2abb3c5b26c79edc6b6bcda24b1dc09608d37afb5264edf1637cae5b069fbe35`

切回时先等请求结束，停止代理并确认退出，备份新增数据，再恢复原程序路径、原会话目录及相应环境或配置。启动单个实例并重复上述检查。不要用旧快照覆盖新增历史。
