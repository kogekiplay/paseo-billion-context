# Install the bili compatibility fork for Paseo

[简体中文](install-bili.zh-CN.md)

> **Existing sessions? [Check the directory and back up your data](#check-the-data-directory-before-switching) before clicking install.** The fork defaults to the `dev` channel (`billion-context-dev/sessions`). Upstream defaults to `billion-context/sessions`. The installer leaves history in place. Even builds with the same version can lose sight of earlier compression state.

## Install or update from plugin settings

The **Paseo daemon host** needs Node.js 22.18 or later and npm. These controls apply to **Managed** mode. The operator of an external proxy handles its updates.

1. Select the target host and open **Settings → Plugins → Billion Context → Settings**. Under **Proxy**, choose **Managed**, record the original **bili executable** value and save any pending changes.
2. Under **Maintained bili build**, click **Check updates**. The host checks stable GitHub Releases for `kogekiplay/billion-context` and compares full `paseo-X.Y.Z-N` build numbers. **Check for updates on open** is off by default. Enable it and save to query release metadata each time you open settings. This check never downloads or installs software.
3. Wait for all requests through the shared proxy to finish. Click **Install maintained fork**, **Install & switch to…** or **Upgrade to…** to authorize the download, installation and switch. You can skip the initial check. The installer checks the latest stable release again. Keep settings open until the plugin saves the path.
4. Switching can restart the shared proxy. If compression was off, enable it when needed. If you stopped the proxy manually, click **Start** in **Overview**. Confirm **Online**, the address, version and upstream source. For existing sessions, [verify compression state](#start-check-and-roll-back).

**Configured** reflects the executable path. The installer blocks a downgrade when it recognizes a newer maintained build. A plain `bili` command or an unfamiliar path appears as **Custom or unrecognized**. If the proxy is busy, its activity is unknown, or settings have changed or contain unsaved edits, the plugin skips the switch. Check the current path, save or reload settings and retry when idle.

**Download and verification.** Checks contact only `api.github.com`. For a new installation, the host fetches the prebuilt archive from GitHub and its release asset CDN, verifies its size and SHA-256, then runs `npm ci --ignore-scripts` with the plugin’s `server/bili-runtime/package-lock.json`. It fetches locked dependencies from `registry.npmjs.org` with lifecycle scripts disabled. The plugin verifies package metadata and the entry point and runs `--version`. Dependency changes require a compatible plugin update. GitHub and npm receive release and package requests without conversation content or model credentials.

**Location and rollback.** Each version goes in `~/.local/share/paseo-bili/plugin/<version>` on macOS and Linux or `%LOCALAPPDATA%\PaseoBili\plugin\<version>` on Windows. Manual installations and earlier builds stay on disk. To roll back when idle, click **Restore previous** if available, or restore the original **bili executable** value and save. If you changed the sessions directory, restore its configuration too and repeat the checks.

## Install paseo-0.1.219-8 manually

[kogekiplay/billion-context](https://github.com/kogekiplay/billion-context/tree/paseo-0.1.219-8) is an optional community fork of upstream v0.1.219. It includes the Gemini turn integrity fix from [upstream PR #7915](https://github.com/ranxianglei/billion-context/pull/7915). Duplicate tool results can leave parallel Gemini calls without signatures during replay. This build restores a split batch only when it can verify the original calls and their matching results. It also addresses a Codex WebSocket `response.interrupt` race. Other signature and interruption errors can still occur.

Some CloudCode requests label tool results as `model`. Build `-8` retains support for this format and handles an additional case. An older block can accidentally hide the signed first call of a parallel batch that begins with a single ASCII space. For native CloudCode requests, Bili checks the original signature, the call and result IDs, and the covering summaries before restoring the pair for that request. The space stays folded. If Bili detects a split batch and cannot safely restore it, it blocks the request locally with a non-retryable HTTP 400. Snapshot checks for long histories compute hashes in chunks to reduce temporary memory use.

Build `-8` keeps the large-request fix from `-7` and reads large Codex Responses HTTP requests one `input` item at a time. When a long session falls back from WebSocket to HTTP, Bili can compress the history without decoding the entire request into one string. If a single field, an input item or the payload prepared for forwarding still exceeds the Node.js string length limit, Bili returns HTTP 413 locally (`responses_string_too_long`, `x-bili-retryable: false`). Do not retry the same request unchanged. Large requests can still exhaust memory.

Use Node.js 22.18 or later and npm on the daemon host to install the prebuilt archive from the [GitHub Release](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-8). The commands leave your global CLI intact and require no Git checkout. The archive’s SHA-256 is

```text
42d88ca99036c43498e5aa78ec62ffaed12c4424f48df28d7f5f90a78657943f
```

The commands download to a temporary directory and verify SHA-256 before installation. If the destination exists or any step fails, stop and keep the existing installation.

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

The example uses Node.js 22.18+ to run the JS entry point.

**Windows requires plugin 0.2.8 or later.** Build `-8` has not been tested on Windows. Earlier tests on Windows 11 with Paseo 0.21.5 and Node.js 26.13 confirmed managed proxy startup, a single running instance after plugin reload with the old process gone, the Codex `app-server` handshake and Claude Code argument forwarding. Tests with the actual `codex.exe` and a local mock upstream also verified tool injection and response handling. Windows testing did not cover live model replies or `agy`. Graceful shutdown via POSIX signals is not guaranteed on Windows. Very long Claude Code `--settings` arguments can exceed the Windows command-line length limit.

Codex and Claude Code are off by default. Enable each as needed in plugin settings. If you use a custom gateway, set Codex to follow its existing upstream configuration when first enabling it. Leave your login credentials and API keys unchanged.

The plugin launches native `.exe` files directly and resolves standard npm shims to their entry points. Custom scripts may fail to launch without a fallback. Automatic proxy detection reads environment variables on all platforms and checks system proxy settings only on macOS.

## Verify, switch and roll back

For a manual installation of `paseo-0.1.219-8`, check the first line of `--version`. This build reports `0.1.219 (b5f65254)`. Upstream reports `0.1.219 (9c4e7d4b)`. Only switch if the fork’s fingerprint matches.

### Check the data directory before switching

On macOS, Linux and Windows, the data root is `XDG_DATA_HOME` or, if unset, `.local/share` under the home directory of the account running the Paseo daemon. The Windows installation path does not determine the data location.

| Build | Data channel | Default sessions directory relative to the data root |
|---|---|---|
| Upstream v0.1.219 (`9c4e7d4b`) | `main` | `billion-context/sessions` |
| Community paseo-0.1.219-8 (`b5f65254`) | `dev` | `billion-context-dev/sessions` |

Public builds `-1`, `-2`, `-3`, `-5`, `-6`, `-7` and `-8` all use the `dev` channel. If both builds open the same `index.db`, no migration or path change is needed. Keep the old executable for rollback.

`BILI_SESSIONS_DIR` takes precedence over `sessions.dir` in the bili config, followed by the default above. The managed process inherits the daemon’s environment. Changing a terminal variable does not affect a running daemon. Check the host, account, executable, port and listening PID, then identify the `index.db` that instance actually opens. Record your settings, the block count of an existing session and its recent forwarded request sizes.

### Back up and preserve session state

1. Wait for all shared requests to finish. Stop the managed proxy in `/bili`. Confirm the process has exited, the port is free and no other instance is writing. Back up the config and the entire sessions directory together, including `index.db`, any `index.db-wal` and `index.db-shm`, and other files. Never copy just the live database or mix WAL files from different snapshots.
2. For a SQLite snapshot of each database, the examples below use `$bin` from the manual installation above. If using an existing build that supports `storage backup`, set `$bin` to its absolute path first (the JS entry point on Windows). Enter the verified absolute sessions directory. The override applies only to the backup process. `bili storage backup` uses SQLite `VACUUM INTO` to capture committed WAL data in a consistent snapshot and runs `quick_check`. The `backups` subdirectory retains the newest 3 snapshots by default. The examples keep 5 and prune older snapshots. First save any backups you need to keep elsewhere with restricted access. Verify success before proceeding.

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

**If both directories contain data, stop here.** Preserve both originals and their separate consistent backups. Never overwrite one database with the other, splice block IDs or clear history. Reconcile individual sessions on copies and verify that new history and other sessions are intact. Ask for help if unsure.

If only the original directory has history, keep using it with the new build. Leave a correct daemon environment override in place. Otherwise merge the field below into the active bili config, preserving other settings. The default file is `billion-context/billion-context.json` under `XDG_CONFIG_HOME`, which defaults to `.config` in the account’s home directory. If `BILI_CONFIG_FILE` is set, check the file it selects.

Replace the example with the full absolute directory path. Omit the filename, home shortcuts and variables. On Windows, for example, use `D:/BiliData/sessions`.

```json
{"sessions":{"dir":"/srv/bili-data/sessions"}}
```

### Start, check and roll back

The in-plugin installer saves the executable path for you. For a manual installation, paste the absolute path printed by the commands into **Settings → Plugins → Billion Context → Settings → Proxy → bili executable** without quotes, `node` or arguments, then save. Start if needed. Confirm a single expected instance on the same port, then check health, version and the actual database path. Managed launches use `--no-auto-update`.

Reopen the old session and compare block counts and forwarded request sizes during normal use. If previously present blocks drop to zero, requests grow unexpectedly, `context_length_exceeded` appears or the client repeatedly reconnects, pause retries and recheck the directory and instance. Health and version alone cannot confirm continuity.

Rollback to `0.1.219 (7f479e90)` · [paseo-0.1.219-7](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-7) · [billion-context-0.1.219-paseo.7.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-7/billion-context-0.1.219-paseo.7.tgz)

SHA-256 `92e3090c3e0781748ab12c0f7324ace400c8763bef76e6e1e9a5ac58cb6e4d1f`

Rollback to `0.1.219 (fec2acb4)` · [paseo-0.1.219-6](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-6) · [billion-context-0.1.219-paseo.6.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-6/billion-context-0.1.219-paseo.6.tgz)

SHA-256 `5d8bfe2ac5713da33f9c760574e2b4b17cf5923fb0d1b2d4b7945cf34abf88b8`

Rollback to `0.1.219 (67011f40)` · [paseo-0.1.219-5](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-5) · [billion-context-0.1.219-paseo.5.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-5/billion-context-0.1.219-paseo.5.tgz)

SHA-256 `915771f3e0860d8f9bdd48da9dade30673c58ea90d61760b76d6ede7f72eb575`

Rollback to `0.1.219 (6e97d5a5)` · [paseo-0.1.219-3](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-3) · [billion-context-0.1.219-paseo.3.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-3/billion-context-0.1.219-paseo.3.tgz)

SHA-256 `e61877c858f7e6cad09ef51ace007120156e310c8cf1b1a1c1a3ec898d05d385`

Rollback to `0.1.219 (e790dabb)` · [paseo-0.1.219-2](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-2) · [billion-context-0.1.219-paseo.2.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-2/billion-context-0.1.219-paseo.2.tgz)

SHA-256 `17d98f633d14c06c1dbfe8807ea803d72a85212a35f8d308a4e24d94d4eb06e9`

Rollback to `0.1.219 (12804e50)` · [paseo-0.1.219-1](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-1) · [billion-context-0.1.219-paseo.1.tgz](https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-1/billion-context-0.1.219-paseo.1.tgz)

SHA-256 `2abb3c5b26c79edc6b6bcda24b1dc09608d37afb5264edf1637cae5b069fbe35`

To roll back, let requests finish, stop the proxy and confirm it has exited. Back up new data, then restore the original executable path, sessions directory and associated environment or config. Start a single instance and repeat the checks. Never overwrite new history with an older snapshot.
