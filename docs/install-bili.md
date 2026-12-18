# Install the bili compatibility fork for Paseo

[简体中文](install-bili.zh-CN.md)

> **Existing sessions? Check the sessions directory before switching.** Even builds with the same version can lose sight of earlier compression state. Fresh installs need no migration. After checking the version, skip to “Start, check and roll back”.

[kogekiplay/billion-context](https://github.com/kogekiplay/billion-context/tree/paseo-0.1.219-1) is an optional community fork of upstream v0.1.219. It includes the Gemini turn integrity fix from [upstream PR #7915](https://github.com/ranxianglei/billion-context/pull/7915). For parallel Gemini tool calls already split in session history, it attempts recovery only when it can verify the original batch. It also addresses a Codex WebSocket `response.interrupt` race. Other signature and interruption errors can still occur.

Use Node.js 22.18+ and npm on the **Paseo daemon host**. The commands install the prebuilt archive from the [GitHub Release](https://github.com/kogekiplay/billion-context/releases/tag/paseo-0.1.219-1). These commands leave your global CLI intact and require no Git checkout.

Install the prebuilt Release archive instead of the fork’s default branch. The archive’s SHA-256 is

```text
2abb3c5b26c79edc6b6bcda24b1dc09608d37afb5264edf1637cae5b069fbe35
```

## macOS / Linux

```sh
node --version
prefix="$HOME/.local/share/paseo-bili/0.1.219-1"
npm install --prefix "$prefix" --ignore-scripts --no-audit --no-fund https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-1/billion-context-0.1.219-paseo.1.tgz
bin="$prefix/node_modules/.bin/bili"
"$bin" --version
printf '%s\n' "$bin"
```

## Windows PowerShell

```powershell
node --version
$prefix = Join-Path $env:LOCALAPPDATA 'PaseoBili\0.1.219-1'
npm.cmd install --prefix "$prefix" --ignore-scripts --no-audit --no-fund https://github.com/kogekiplay/billion-context/releases/download/paseo-0.1.219-1/billion-context-0.1.219-paseo.1.tgz
$bin = Join-Path $prefix 'node_modules\billion-context\dist\index.js'
node "$bin" --version
Write-Output $bin
```

The example uses Node.js 22.18+ to run the JS entry point.

**Windows requires plugin 0.2.8 or later.** Tests on Windows 11 with Paseo 0.21.5 and Node.js 26.13 confirmed managed proxy startup, a single running instance after plugin reload with the old process gone, the Codex `app-server` handshake and Claude Code argument forwarding. Tests with the actual `codex.exe` and a local mock upstream also verified tool injection and response handling. Windows testing did not cover live model replies or `agy`. Graceful shutdown via POSIX signals is not guaranteed on Windows. Very long Claude Code `--settings` arguments can exceed the Windows command-line length limit.

Codex and Claude Code are off by default. Enable each as needed in plugin settings. If you use a custom gateway, set Codex to follow its existing upstream configuration when first enabling it. Leave your login credentials and API keys unchanged.

The plugin launches native `.exe` files directly and resolves standard npm shims to their entry points. Custom scripts may fail to launch without a fallback. Automatic proxy detection reads environment variables on all platforms and checks system proxy settings only on macOS.

## Verify, switch and roll back

Check the first line of `--version`. This build reports `0.1.219 (12804e50)`. Upstream reports `0.1.219 (9c4e7d4b)`. Only switch if the fork’s fingerprint matches.
### Check the data directory before switching

On macOS, Linux and Windows, the data root is `XDG_DATA_HOME` or, if unset, `.local/share` under the home directory of the account running the Paseo daemon. The Windows installation path does not determine the data location.

| Build | Data channel | Default sessions directory relative to the data root |
|---|---|---|
| Upstream v0.1.219 (`9c4e7d4b`) | `main` | `billion-context/sessions` |
| Community paseo-0.1.219-1 (`12804e50`) | `dev` | `billion-context-dev/sessions` |

`BILI_SESSIONS_DIR` takes precedence over `sessions.dir` in the bili config, followed by the default above. The managed process inherits the daemon’s environment. Changing a terminal variable does not affect a running daemon. Check the host, account, executable, port and listening PID, then identify the `index.db` that instance actually opens. Record your settings, the block count of an existing session and its recent forwarded request sizes.

### Back up and preserve session state

1. Wait for all shared requests to finish. Stop the managed proxy in `/bili`. Confirm the process has exited, the port is free and no other instance is writing. Back up the config and the entire sessions directory together, including `index.db`, any `index.db-wal` and `index.db-shm`, and other files. Never copy just the live database or mix WAL files from different snapshots.
2. Run the command below for each existing database using the executable installed above. Enter the verified absolute sessions directory. The override applies only to the backup process. `bili storage backup` uses SQLite `VACUUM INTO` to capture committed WAL data in a consistent snapshot and runs `quick_check`. The `backups` subdirectory retains the newest 3 snapshots by default. The examples keep 5 and prune older snapshots. First save any backups you need to keep elsewhere with restricted access. Verify success before proceeding.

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

In **Settings → Plugins → Billion Context → bili executable**, paste the absolute path printed by the installation commands without quotes, `node` or arguments. Save and start if needed. Confirm a single expected instance on the same port, then check health, version and the actual database path. Managed launches use `--no-auto-update`.

Reopen the old session and compare block counts and forwarded request sizes during normal use. If previously present blocks drop to zero, requests grow unexpectedly, `context_length_exceeded` appears or the client repeatedly reconnects, pause retries and recheck the directory and instance. Health and version alone cannot confirm continuity.

To roll back, let requests finish, stop the proxy and confirm it has exited. Back up new data, then restore the original executable path, sessions directory and associated environment or config. Start a single instance and repeat the checks. Never overwrite new history with an older snapshot.
