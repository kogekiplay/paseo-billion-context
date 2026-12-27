import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { buildSync } from "esbuild";
import { act, StrictMode, type ComponentType } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import * as client from "@getpaseo/plugin/client";
import { PluginRpcProvider, PluginTranslationProvider, PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { DEFAULT_SETTINGS, type Settings } from "../shared/settings.ts";
import type { BiliInstallInput, BiliInstallState } from "../shared/bili-install.ts";
import type { Status } from "../shared/contracts.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const require = createRequire(import.meta.url);
const bundle = buildSync({
  entryPoints: ["index.client.tsx"], bundle: true, packages: "external",
  jsx: "automatic", format: "cjs", write: false,
}).outputFiles[0].text;

interface RenderOptions {
  failExternalUrl?: boolean;
  strictMode?: boolean;
  settings?: Partial<Settings>;
  revision?: string;
  save?: (values: Settings, revision: string) => Promise<boolean>;
  reload?: () => Promise<void>;
  biliInstall?: (input: BiliInstallInput) => Promise<BiliInstallState>;
  surface?: {
    theme?: { colors: Record<string, string>; fontSize?: Record<string, number> };
    host?: { id: string; label: string };
    layout?: { compact: boolean; platform: "ios" | "android" | "web" };
  };
}

// Load the same client entry point Paseo loads. Use the SDK's real RPC validators,
// translations and React hooks, replacing the platform's native controls with test nodes.
async function render(
  t: TestContext,
  id: string,
  locale: string,
  mode: Status["mode"] = "managed",
  options: RenderOptions = {},
) {
  const current = {
    id: "first", model: "gemini-4-neon", contextTokens: 2500, contextWindow: 10000,
    requests: 4, cachedTokens: 1800, blocks: 2, lastSeen: "", cacheHitPct: 72,
  };
  const status: Status = {
    enabled: true, mode, baseUrl: "http://127.0.0.1:8787", running: true, paused: false,
    version: "0.1.219", upstreamSource: "system", sessionEnabled: null, route: "injected",
    current, sessions: [{ ...current, id: "second", model: "another-session" }],
    blindTunnels: 0, unrecognizedPaths: 0, conflicts: 1, reportCount: 1,
    failOpen: true, error: null,
  };
  const actions: unknown[] = [];
  const errors: string[] = [];
  const toasts: Array<{ message: string; options?: unknown }> = [];
  const installCalls: BiliInstallInput[] = [];
  let reloaded = 0;
  let state = {
    status: "ready" as const,
    revision: options.revision ?? "v1",
    values: { ...DEFAULT_SETTINGS, ...options.settings },
    saving: false,
    saveError: null as string | null,
    save: async (values: Settings, revision: string) => {
      actions.push([values, revision]);
      return options.save ? options.save(values, revision) : true;
    },
    reload: async () => {
      reloaded += 1;
      if (options.reload) await options.reload();
    },
    reset: async () => true,
  };
  const sdk = {
    ...client, useAgent: () => "antigravity", useSettings: () => state,
    openExternalUrl: async (url: string) => {
      if (options.failExternalUrl) throw new Error("blocked");
      actions.push(url);
    },
  };
  const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
  const ui = new Proxy({
    useToast: () => ({
      show(message: string, toastOptions?: unknown) {
        toasts.push({ message, options: toastOptions });
      },
      error: (message: string) => {
        if (!options.failExternalUrl && !options.save) assert.fail(message);
        errors.push(message);
      },
    }),
  }, {
    get: (target, key) => Reflect.get(target, key) ?? key,
  });
  const load = (name: string) => {
    if (name === "@getpaseo/plugin/client") return sdk;
    if (name === "@getpaseo/plugin/client/ui") return ui;
    if (name === "react-native") return {
      StyleSheet: { create: (styles: unknown) => styles }, Text: "Text", View: "View", Pressable: "Pressable",
    };
    return require(name);
  };
  const contribute = new Function("require", "module", bundle + "\nreturn module.exports.default;")(load, {});
  const props = {
    theme: options.surface?.theme ?? { colors: {} },
    ...(options.surface?.host ? { host: options.surface.host } : {}),
    ...(options.surface?.layout ? { layout: options.surface.layout } : {}),
    params: { agentId: "agent-1" },
  };
  const screens = new Map<string, ComponentType<typeof props>>();
  const transformers = new Set<unknown>();
  const renderers = new Set<unknown>();
  const register = (item: { id: string; Component: ComponentType<typeof props> }) => {
    screens.set(item.id, item.Component);
    return () => screens.delete(item.id);
  };
  const dispose = contribute({
    addAgentPanel: register, addSettingsScreen: register,
    addCommandCenterItem: () => () => {}, addSlashCommand: () => () => {},
    addTimelineTransformer: (item: unknown) => {
      transformers.add(item);
      return () => transformers.delete(item);
    },
    addTimelineRenderer: (item: unknown) => {
      renderers.add(item);
      return () => renderers.delete(item);
    },
  });
  const Screen = screens.get(id);
  assert.ok(Screen);
  assert.equal(transformers.size, 1);
  assert.equal(renderers.size, 8);
  const invoke = async (method: string, input: unknown) => {
    if (method === "proxy.status") {
      assert.deepEqual(input, id === "compression" ? { agentId: "agent-1" } : {});
      return status;
    }
    if (method === "bili.install") {
      installCalls.push(input as BiliInstallInput);
      if (options.biliInstall) return options.biliInstall(input as BiliInstallInput);
      assert.fail(`unexpected bili.install call: ${JSON.stringify(input)}`);
    }
    actions.push([method, input]);
    return { ok: true };
  };
  const element = () => {
    const content = (
      <PluginTranslationProvider runtime={runtime}>
        <PluginRpcProvider invoke={invoke} subscribe={() => assert.fail()}>
          <Screen {...props} />
        </PluginRpcProvider>
      </PluginTranslationProvider>
    );
    return options.strictMode ? <StrictMode>{content}</StrictMode> : content;
  };
  let tree!: ReactTestRenderer;
  let unmounted = false;
  await act(async () => {
    tree = create(element());
  });
  const unmount = async () => {
    if (unmounted) return;
    unmounted = true;
    await act(() => tree.unmount());
  };
  t.after(async () => {
    await unmount();
    await dispose();
    assert.equal(screens.size, 0);
    assert.equal(transformers.size, 0);
    assert.equal(renderers.size, 0);
    runtime.dispose();
  });
  return {
    actions, errors, toasts, status, installCalls,
    get reloaded() { return reloaded; },
    updateSettings: async (patch: {
      values?: Partial<Settings>;
      revision?: string;
      saving?: boolean;
      saveError?: string | null;
    }) => {
      state = {
        ...state,
        ...(patch.revision !== undefined ? { revision: patch.revision } : {}),
        ...(patch.saving !== undefined ? { saving: patch.saving } : {}),
        ...(patch.saveError !== undefined ? { saveError: patch.saveError } : {}),
        ...(patch.values ? { values: { ...state.values, ...patch.values } } : {}),
      };
      await act(async () => {
        tree.update(element());
      });
    },
    unmount,
    tree: () => tree,
    field: (label: string) => tree.root.findByProps({ label }).props,
    button: (accessibilityLabel: string) => tree.root.findByProps({ accessibilityLabel }).props,
    hasButton: (accessibilityLabel: string) => tree.root.findAllByProps({ accessibilityLabel }).length > 0,
    press: (accessibilityLabel: string) => act(async () => tree.root.findByProps({ accessibilityLabel }).props.onPress()),
    text: () => JSON.stringify(tree.toJSON()),
  };
}

test("agent panel shows only the matching session, opens the Web UI and confirms shared stop", async (t) => {
  const panel = await render(t, "compression", "zh-CN");
  assert.match(panel.text(), /gemini-4-neon/);
  assert.match(panel.text(), /25\.0%/);
  assert.match(panel.text(), /72%/);
  assert.doesNotMatch(panel.text(), /another-session/);
  await panel.press("Web 界面");
  await act(() => panel.field("压缩策略").onValueChange("off"));
  await panel.press("停止");
  assert.deepEqual(panel.actions, [
    "http://127.0.0.1:8787/__bili/",
    ["proxy.session", { agentId: "agent-1", enabled: false }],
  ]);
  await panel.press("确认 · 停止");
  assert.deepEqual(panel.actions.at(-1), ["proxy.control", { action: "stop" }]);
});

test("external overview shows diagnostics but no managed actions", async (t) => {
  const overview = await render(t, "overview", "en", "external");
  assert.match(overview.text(), /another-session/);
  assert.match(overview.text(), /Cache reports/);
  assert.doesNotMatch(overview.text(), /Restart|Stop|Start/);
});

test("a stopped proxy offers start and never substitutes a different session", async (t) => {
  const panel = await render(t, "compression", "en");
  Object.assign(panel.status, { running: false, paused: true, baseUrl: null, current: null });
  await panel.press("Refresh");
  assert.match(panel.text(), /Stopped/);
  assert.match(panel.text(), /No matching session stats/);
  assert.doesNotMatch(panel.text(), /Web UI|another-session|gemini-4-neon/);
  await panel.press("Start");
  assert.deepEqual(panel.actions, [["proxy.control", { action: "start" }]]);
});

test("settings validate model limits, ports and upstream credentials before a revision-aware save", async (t) => {
  const { field, actions } = await render(t, "proxy", "en");
  await act(() => field("Port").onChangeText("1"));
  assert.ok(field("Port").error);
  assert.equal(field("Apply changes").disabled, true);
  await act(() => field("Port").onChangeText("8877"));
  await act(() => field("Max output tokens").onChangeText('{"model":0}'));
  assert.ok(field("Max output tokens").error);
  await act(() => field("Max output tokens").onChangeText(""));
  await act(() => field("Upstream proxy").onValueChange("manual"));
  await act(() => field("Proxy address").onChangeText("https://user@example.invalid"));
  assert.ok(field("Proxy address").error);
  await act(() => field("Proxy address").onChangeText("https://proxy.example"));
  assert.equal(field("Apply changes").disabled, false);
  await act(async () => field("Apply changes").onPress());
  assert.deepEqual(actions, [[{
    ...DEFAULT_SETTINGS, port: 8877, upstreamMode: "manual", upstreamProxy: "https://proxy.example",
  }, "v1"]]);
});

test("switching to an external proxy discards incomplete hidden managed edits", async (t) => {
  const { field, actions } = await render(t, "proxy", "en");
  await act(() => field("Port").onChangeText("not a port"));
  await act(() => field("Upstream proxy").onValueChange("manual"));
  await act(() => field("Mode").onValueChange("external"));
  await act(() => field("Local address").onChangeText("http://example.invalid"));
  assert.ok(field("Local address").error);
  await act(() => field("Local address").onChangeText("http://localhost:8787"));
  await act(async () => field("Apply changes").onPress());
  assert.deepEqual(actions, [[{
    ...DEFAULT_SETTINGS, mode: "external", externalUrl: "http://localhost:8787",
  }, "v1"]]);
});

test("provider controls opt in independently and save the native Codex route", async (t) => {
  const { field, actions } = await render(t, "proxy", "zh-CN");
  assert.equal(field("Antigravity").value, true);
  assert.equal(field("Codex").value, false);
  assert.equal(field("Claude Code").value, false);
  await act(() => field("Codex").onValueChange(true));
  await act(() => field("Claude Code").onValueChange(true));
  await act(() => field("Codex 上游").onValueChange("chatgpt"));
  await act(async () => field("应用更改").onPress());
  assert.deepEqual(actions[0], [{ ...DEFAULT_SETTINGS, codex: true, claude: true, codexUpstream: "chatgpt" }, "v1"]);
});

test("settings link to the localized bili fork install guide in both modes without saving and report open failures", async (t) => {
  const zhUrl = "https://github.com/kogekiplay/paseo-billion-context/blob/main/docs/install-bili.zh-CN.md";
  const enUrl = "https://github.com/kogekiplay/paseo-billion-context/blob/main/docs/install-bili.md";

  const zh = await render(t, "proxy", "zh-CN");
  const zhFork = zh.field("Bili 兼容版");
  assert.equal(zhFork.actionLabel, "安装指南");
  assert.equal(zhFork.hint, "kogekiplay 维护的可选分支，修复 Gemini 并行工具签名丢失和 Codex 中断报错。");
  assert.equal(zh.field("应用更改").disabled, true);
  await act(async () => zhFork.onPress());
  assert.deepEqual(zh.actions, [zhUrl]);
  assert.equal(zh.field("应用更改").disabled, true);
  await act(() => zh.field("运行模式").onValueChange("external"));
  await act(async () => zh.field("Bili 兼容版").onPress());
  assert.deepEqual(zh.actions, [zhUrl, zhUrl]);

  const en = await render(t, "proxy", "en");
  const enFork = en.field("Bili fork");
  assert.equal(enFork.actionLabel, "Install guide");
  assert.match(enFork.hint, /kogekiplay.*Gemini.*Codex/);
  assert.doesNotMatch(enFork.hint, /official|automatically/i);
  assert.equal(en.field("Apply changes").disabled, true);
  await act(async () => enFork.onPress());
  assert.deepEqual(en.actions, [enUrl]);
  assert.equal(en.field("Apply changes").disabled, true);
  await act(() => en.field("Mode").onValueChange("external"));
  await act(async () => en.field("Bili fork").onPress());
  assert.deepEqual(en.actions, [enUrl, enUrl]);

  const fallback = await render(t, "proxy", "ja");
  await act(async () => fallback.field("Bili fork").onPress());
  assert.deepEqual(fallback.actions, [enUrl]);

  const zhFailed = await render(t, "proxy", "zh-CN", "managed", { failExternalUrl: true });
  await act(async () => zhFailed.field("Bili 兼容版").onPress());
  assert.deepEqual(zhFailed.actions, []);
  assert.deepEqual(zhFailed.errors, ["无法打开安装指南。"]);

  const enFailed = await render(t, "proxy", "en", "managed", { failExternalUrl: true });
  await act(async () => enFailed.field("Bili fork").onPress());
  assert.deepEqual(enFailed.actions, []);
  assert.deepEqual(enFailed.errors, ["Could not open the install guide."]);
});

test("managed settings render bilingual disclosures, compact full-width layout and save biliCheckUpdates without auto-checking by default", async (t) => {
  const surface = {
    theme: {
      colors: {
        surface0: "#111", surface1: "#1b1b1b", border: "#333", foreground: "#eee",
        foregroundMuted: "#999", accent: "#48f", accentForeground: "#fff",
        statusSuccess: "#2a2", statusWarning: "#da2", statusDanger: "#e44",
      },
      fontSize: { sm: 12, base: 14 },
    },
    host: { id: "host-1", label: "Mac Studio" },
    layout: { compact: true, platform: "ios" as const },
  };

  const zh = await render(t, "proxy", "zh-CN", "managed", { surface });
  assert.deepEqual(zh.installCalls, []);
  assert.match(zh.text(), /Mac Studio/);
  assert.match(zh.text(), /GitHub（kogekiplay\/billion-context）/);
  assert.match(zh.text(), /SHA-256/);
  assert.match(zh.text(), /npm 安装锁定依赖/);
  assert.match(zh.text(), /billion-context-dev\/sessions/);
  assert.match(zh.text(), /不自动开启压缩/);
  assert.match(zh.text(), /旧版与手工路径保留在磁盘上/);
  assert.doesNotMatch(zh.text(), /"flexBasis":140/);
  assert.equal(zh.field("打开设置时检查更新").value, false);
  assert.ok(zh.field("bili 程序"));
  assert.ok(zh.field("Bili 兼容版"));
  await act(() => zh.field("打开设置时检查更新").onValueChange(true));
  await act(async () => zh.field("应用更改").onPress());
  assert.deepEqual(zh.actions, [[{ ...DEFAULT_SETTINGS, biliCheckUpdates: true }, "v1"]]);

  const en = await render(t, "proxy", "en", "managed", { surface });
  assert.deepEqual(en.installCalls, []);
  assert.match(en.text(), /Paseo host \(Mac Studio\)/);
  assert.match(en.text(), /kogekiplay\/billion-context GitHub Releases/);
  assert.match(en.text(), /SHA-256/);
  assert.match(en.text(), /locked dependencies via npm/);
  assert.match(en.text(), /billion-context-dev\/sessions/);
  assert.match(en.text(), /does not enable compression/);
  assert.match(en.text(), /old builds and manual paths stay on disk/);
  assert.equal(en.field("Check for updates on open").value, false);
});

test("StrictMode double-mount completes auto-check without stalling and check failures never show retry install", async (t) => {
  let checks = 0;
  const strict = await render(t, "proxy", "en", "managed", {
    strictMode: true,
    settings: { biliCheckUpdates: true },
    biliInstall: async (input) => {
      assert.deepEqual(input, { action: "check" });
      checks += 1;
      return { phase: "ready", current: "0.1.219-7", latest: "0.1.219-8", relation: "available" };
    },
  });
  assert.ok(checks >= 1);
  assert.equal(strict.hasButton("Checking…"), false);
  assert.equal(strict.button("Check updates").disabled, false);
  assert.equal(strict.hasButton("Upgrade to 0.1.219-8"), true);
  assert.deepEqual(strict.actions, []);

  // Auto-check network error offers Retry check, NOT Retry install.
  const failedAuto = await render(t, "proxy", "zh-CN", "managed", {
    strictMode: true,
    settings: { biliCheckUpdates: true },
    biliInstall: async (input) => {
      assert.deepEqual(input, { action: "check" });
      throw new Error("ECONNRESET");
    },
  });
  assert.match(failedAuto.text(), /无法从 Paseo 主机访问 GitHub/);
  assert.equal(failedAuto.hasButton("重试检查"), true);
  assert.equal(failedAuto.hasButton("重试安装"), false);
  assert.equal(failedAuto.hasButton("安装并切换维护版"), true);
  assert.deepEqual(failedAuto.actions, []);
});

test("auto-check on open only checks versions in managed mode and never installs or runs in external mode", async (t) => {
  const managed = await render(t, "proxy", "en", "managed", {
    settings: { biliCheckUpdates: true },
    biliInstall: async (input) => {
      assert.deepEqual(input, { action: "check" });
      return { phase: "ready", current: "0.1.219-7", latest: "0.1.219-8", relation: "available" };
    },
  });
  assert.deepEqual(managed.installCalls, [{ action: "check" }]);
  assert.deepEqual(managed.actions, []);
  assert.match(managed.text(), /0\.1\.219-7/);
  assert.match(managed.text(), /0\.1\.219-8/);
  assert.match(managed.text(), /Update available: 0\.1\.219-7 → 0\.1\.219-8/);
  assert.equal(managed.hasButton("Upgrade to 0.1.219-8"), true);

  // Revision updates do not re-trigger auto-check.
  await managed.updateSettings({ revision: "v2" });
  assert.deepEqual(managed.installCalls, [{ action: "check" }]);

  // External mode never runs auto-check and hides the managed installer until switched.
  const external = await render(t, "proxy", "zh-CN", "external", {
    settings: { mode: "external", biliCheckUpdates: true },
  });
  assert.deepEqual(external.installCalls, []);
  assert.equal(external.hasButton("检查更新"), false);
  await act(() => external.field("运行模式").onValueChange("managed"));
  assert.deepEqual(external.installCalls, []);
  assert.match(external.text(), /请先保存「插件托管」模式/);
  assert.equal(external.button("检查更新").disabled, true);
  assert.equal(external.button("安装并切换维护版").disabled, true);
});

test("version relations distinguish current, ahead downgrade block, and custom paths without silent replacement", async (t) => {
  const responses: BiliInstallState[] = [
    { phase: "ready", current: "0.1.219-8", latest: "0.1.219-8", relation: "current" },
    { phase: "ready", current: "0.1.219-15", latest: "0.1.219-8", relation: "ahead" },
    { phase: "ready", current: null, latest: "0.1.219-8", relation: "unknown" },
  ];
  const view = await render(t, "proxy", "zh-CN", "managed", {
    settings: { binary: "/custom/path/bili" },
    biliInstall: async () => responses.shift()!,
  });

  await view.press("检查更新");
  assert.match(view.text(), /已是最新维护版（0\.1\.219-8）/);
  assert.equal(view.hasButton("安装并切换到 0.1.219-8"), false);
  assert.equal(view.hasButton("安装并切换维护版"), false);

  await view.press("检查更新");
  assert.match(view.text(), /当前配置版本 0\.1\.219-15 新于公开发布版 0\.1\.219-8，已阻止降级/);
  assert.equal(view.hasButton("安装并切换到 0.1.219-8"), false);
  assert.equal(view.hasButton("升级并切换到 0.1.219-8"), false);

  await view.press("检查更新");
  assert.match(view.text(), /自定义或未识别/);
  assert.match(view.text(), /手工配置不会被自动替换/);
  assert.equal(view.hasButton("安装并切换到 0.1.219-8"), true);
  assert.deepEqual(view.actions, []);
});

test("direct install skips check, prevents duplicate clicks, polls jobId, saves without enabling compression, and supports rollback", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const installedBinary = "/tmp/paseo-bili/0.1.219-8/node_modules/.bin/bili";
  const previousBinary = "/tmp/manual/bili";
  let polls = 0;

  let savedValues: Settings | null = null;
  const view = await render(t, "proxy", "en", "managed", {
    settings: { enabled: false, binary: previousBinary },
    biliInstall: async (input) => {
      if (input.action === "install") {
        assert.deepEqual(input, { action: "install", confirmed: true, revision: "v1" });
        return { phase: "installing", current: null, latest: null, relation: "unknown", jobId: "job-42" };
      }
      assert.deepEqual(input, { action: "status", jobId: "job-42" });
      polls += 1;
      if (polls === 1) {
        return { phase: "installing", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-42" };
      }
      return {
        phase: "installed", current: null, latest: "0.1.219-8", relation: "unknown",
        jobId: "job-42", binary: installedBinary,
      };
    },
    save: async (values) => {
      savedValues = values;
      return true;
    },
  });

  await view.press("Install maintained fork");
  assert.equal(view.button("Installing…").disabled, true);
  assert.equal(view.button("Check updates").disabled, true);
  assert.match(view.text(), /Downloading, verifying SHA-256 and installing locked dependencies via npm/);

  // Rapid duplicate presses while installing must be ignored.
  await view.press("Installing…");
  await view.press("Check updates");
  assert.deepEqual(view.installCalls, [{ action: "install", confirmed: true, revision: "v1" }]);

  // Poll 1: still installing, shows version progress.
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  assert.match(view.text(), /Installing 0\.1\.219-8 on the Paseo host/);

  // Poll 2: installed + binary -> auto-saves with enabled still false.
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  assert.deepEqual(view.installCalls, [
    { action: "install", confirmed: true, revision: "v1" },
    { action: "status", jobId: "job-42" },
    { action: "status", jobId: "job-42" },
  ]);
  assert.deepEqual(view.actions[0], [{
    ...DEFAULT_SETTINGS, enabled: false, binary: installedBinary,
  }, "v1"]);
  assert.equal(savedValues!.enabled, false);

  // Simulate Paseo remounting Form with the new revision and saved binary.
  await view.updateSettings({ revision: "v2", values: { enabled: false, binary: installedBinary } });
  assert.match(view.text(), /Saved 0\.1\.219-8 executable path\. Check Overview for proxy status/);
  assert.match(view.text(), /Previous path kept on disk/);
  assert.match(view.text(), /\/tmp\/manual\/bili/);

  // Rollback button restores the original path without enabling compression.
  await view.press("Restore previous");
  assert.deepEqual(view.actions[1], [{
    ...DEFAULT_SETTINGS, enabled: false, binary: previousBinary,
  }, "v2"]);
});

test("versioned install passes expectedVersion, blocks install on changed until re-checked, and post-save check updates status while keeping rollback", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const installedV8 = "/tmp/paseo-bili/0.1.219-8/node_modules/.bin/bili";
  const previousBinary = "/tmp/manual/bili";
  let stage = 0;

  const view = await render(t, "proxy", "zh-CN", "managed", {
    settings: { enabled: false, binary: previousBinary },
    biliInstall: async (input) => {
      stage += 1;
      if (stage === 1) {
        assert.deepEqual(input, { action: "check" });
        return { phase: "ready", current: "0.1.219-7", latest: "0.1.219-8", relation: "available" };
      }
      if (stage === 2) {
        assert.deepEqual(input, {
          action: "install", confirmed: true, revision: "v1", expectedVersion: "0.1.219-8",
        });
        return { phase: "error", current: "0.1.219-7", latest: "0.1.219-9", relation: "available", error: "changed" };
      }
      if (stage === 3) {
        assert.deepEqual(input, { action: "check" });
        return { phase: "ready", current: "0.1.219-7", latest: "0.1.219-8", relation: "available" };
      }
      if (stage === 4) {
        assert.deepEqual(input, {
          action: "install", confirmed: true, revision: "v1", expectedVersion: "0.1.219-8",
        });
        return { phase: "installing", current: "0.1.219-7", latest: "0.1.219-8", relation: "available", jobId: "job-v8" };
      }
      if (stage === 5) {
        assert.deepEqual(input, { action: "status", jobId: "job-v8" });
        return {
          phase: "installed", current: "0.1.219-7", latest: "0.1.219-8", relation: "available",
          jobId: "job-v8", binary: installedV8,
        };
      }
      assert.deepEqual(input, { action: "check" });
      return { phase: "ready", current: "0.1.219-8", latest: "0.1.219-9", relation: "available" };
    },
  });

  // Check finds 0.1.219-8, install sends expectedVersion and server returns changed -> 0.1.219-9.
  await view.press("检查更新");
  await view.press("升级并切换到 0.1.219-8");
  assert.match(view.text(), /下载前最新维护版已变更/);
  assert.match(view.text(), /0\.1\.219-9/);
  assert.equal(view.hasButton("重试安装"), false);
  assert.equal(view.hasButton("升级并切换到 0.1.219-9"), false);
  assert.deepEqual(view.actions, []);

  // Re-checking unlocks versioned install; install saves path accurately (without claiming running).
  await view.press("检查更新");
  await view.press("升级并切换到 0.1.219-8");
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  await view.updateSettings({ revision: "v2", values: { enabled: false, binary: installedV8 } });
  assert.match(view.text(), /已保存 0\.1\.219-8 程序路径，代理运行状态请查看概览/);
  assert.equal(view.hasButton("切回原路径"), true);

  // Checking again after success shows the new check status without being shadowed, while keeping rollback.
  await view.press("检查更新");
  assert.match(view.text(), /发现新版本：0\.1\.219-8 → 0\.1\.219-9/);
  assert.doesNotMatch(view.text(), /已保存 0\.1\.219-8 程序路径/);
  assert.equal(view.hasButton("升级并切换到 0.1.219-9"), true);
  assert.equal(view.hasButton("切回原路径"), true);
});

test("rollback is gated on saved binary matching the switched path and reports save failure clearly", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const installedBinary = "/tmp/paseo-bili/0.1.219-8/node_modules/.bin/bili";
  const previousBinary = "/tmp/manual/bili";
  let saveCalls = 0;

  const view = await render(t, "proxy", "zh-CN", "managed", {
    settings: { binary: previousBinary },
    biliInstall: async (input) => input.action === "install"
      ? { phase: "installing", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-rb" }
      : { phase: "installed", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-rb", binary: installedBinary },
    save: async () => {
      saveCalls += 1;
      return saveCalls === 1;
    },
  });

  await view.press("安装并切换维护版");
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  // Before host updates saved.binary to installedBinary, rollback is hidden.
  assert.equal(view.hasButton("切回原路径"), false);

  // Once saved.binary matches installedBinary, rollback is offered; failure surfaces explicit feedback.
  await view.updateSettings({ revision: "v2", values: { binary: installedBinary } });
  assert.equal(view.hasButton("切回原路径"), true);
  await view.press("切回原路径");
  assert.match(view.text(), /切回原路径失败/);
  assert.deepEqual(view.errors, ["保存失败，请重新加载后再试。"]);
  assert.equal(view.hasButton("切回原路径"), true);

  // If saved.binary later changes to another manual path, rollback disappears.
  await view.updateSettings({ revision: "v3", values: { binary: "/other/manual/bili" } });
  assert.equal(view.hasButton("切回原路径"), false);
});

test("unsaved drafts block installation and skip auto-save when edited or switched to external mid-install", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const installedBinary = "/tmp/paseo-bili/0.1.219-8/node_modules/.bin/bili";

  // Unsaved draft before install blocks clicking install.
  const dirtyBefore = await render(t, "proxy", "en", "managed", {
    biliInstall: async () => assert.fail("should not invoke install when dirty"),
  });
  await act(() => dirtyBefore.field("Port").onChangeText("8899"));
  assert.match(dirtyBefore.text(), /Save or reload pending settings changes/);
  assert.equal(dirtyBefore.button("Install maintained fork").disabled, true);
  await dirtyBefore.press("Install maintained fork");
  assert.deepEqual(dirtyBefore.installCalls, []);

  // Editing draft mid-install skips auto-save and preserves draft & previous path.
  const dirtyDuring = await render(t, "proxy", "en", "managed", {
    settings: { binary: "/keep/original/bili" },
    biliInstall: async (input) => input.action === "install"
      ? { phase: "installing", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-dirty" }
      : { phase: "installed", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-dirty", binary: installedBinary },
  });
  await dirtyDuring.press("Install maintained fork");
  await act(() => dirtyDuring.field("Port").onChangeText("8899"));
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  assert.deepEqual(dirtyDuring.actions, []);
  assert.match(dirtyDuring.text(), /unsaved edits/);
  assert.match(dirtyDuring.text(), /\/tmp\/paseo-bili\/0\.1\.219-8\/node_modules\/\.bin\/bili/);
  assert.match(dirtyDuring.text(), /\/keep\/original\/bili/);

  // Switching to external mode mid-install skips auto-save.
  const externalDuring = await render(t, "proxy", "en", "managed", {
    biliInstall: async (input) => input.action === "install"
      ? { phase: "installing", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-ext" }
      : { phase: "installed", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-ext", binary: installedBinary },
  });
  await externalDuring.press("Install maintained fork");
  await act(() => externalDuring.field("Mode").onValueChange("external"));
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  assert.deepEqual(externalDuring.actions, []);
});

test("revision conflict and unmount during polling never save stale settings", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const installedBinary = "/tmp/paseo-bili/0.1.219-8/node_modules/.bin/bili";

  // Revision conflict while polling skips auto-save.
  const conflict = await render(t, "proxy", "zh-CN", "managed", {
    settings: { binary: "/old/path/bili" },
    biliInstall: async (input) => input.action === "install"
      ? { phase: "installing", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-rev" }
      : { phase: "installed", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-rev", binary: installedBinary },
  });
  await conflict.press("安装并切换维护版");
  await conflict.updateSettings({ revision: "v2" });
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  assert.deepEqual(conflict.actions, []);
  assert.match(conflict.text(), /安装期间设置已变更/);
  assert.match(conflict.text(), /\/tmp\/paseo-bili\/0\.1\.219-8\/node_modules\/\.bin\/bili/);
  assert.match(conflict.text(), /\/old\/path\/bili/);
  assert.equal(conflict.hasButton("重试安装"), true);

  // Unmount while a status RPC is still in flight cancels saving and further polling.
  const pendingStatus = Promise.withResolvers<BiliInstallState>();
  const unmounting = await render(t, "proxy", "en", "managed", {
    biliInstall: async (input) => input.action === "install"
      ? { phase: "installing", current: null, latest: "0.1.219-8", relation: "unknown", jobId: "job-unmount" }
      : pendingStatus.promise,
  });
  await unmounting.press("Install maintained fork");
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  assert.equal(unmounting.installCalls.length, 2);
  await unmounting.unmount();
  pendingStatus.resolve({
    phase: "installed", current: null, latest: "0.1.219-8", relation: "unknown",
    jobId: "job-unmount", binary: installedBinary,
  });
  await Promise.resolve();
  t.mock.timers.tick(2000);
  await Promise.resolve();
  assert.deepEqual(unmounting.actions, []);
  assert.equal(unmounting.installCalls.length, 2);
});

test("save failures preserve the previous path, re-validate through install on retry, and surface actionable backend errors", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const installedBinary = "/tmp/paseo-bili/0.1.219-8/node_modules/.bin/bili";
  let shouldSaveSucceed = false;

  const saveFail = await render(t, "proxy", "en", "managed", {
    settings: { binary: "/keep/previous/bili" },
    biliInstall: async (input) => input.action === "install"
      ? { phase: "installing", current: null, latest: "0.1.219-8", relation: "unknown", jobId: `job-${input.revision}` }
      : input.action === "status"
        ? { phase: "installed", current: null, latest: "0.1.219-8", relation: "unknown", jobId: input.jobId, binary: installedBinary }
        : assert.fail(`unexpected action: ${input.action}`),
    save: async () => shouldSaveSucceed,
  });
  await saveFail.press("Install maintained fork");
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  assert.equal(saveFail.actions.length, 1);
  assert.match(saveFail.text(), /saving the new path failed/);
  assert.match(saveFail.text(), /\/tmp\/paseo-bili\/0\.1\.219-8\/node_modules\/\.bin\/bili/);
  assert.match(saveFail.text(), /\/keep\/previous\/bili/);
  assert.equal(saveFail.hasButton("Retry save"), false);
  await saveFail.press("Reload");
  assert.equal(saveFail.reloaded, 1);

  // After reloading to a new revision, Retry install goes back through bili.install with expectedVersion.
  shouldSaveSucceed = true;
  await saveFail.updateSettings({ revision: "v2" });
  await saveFail.press("Retry install");
  assert.deepEqual(saveFail.installCalls.at(-1), {
    action: "install", confirmed: true, revision: "v2", expectedVersion: "0.1.219-8",
  });
  await act(async () => {
    t.mock.timers.tick(500);
    await Promise.resolve();
  });
  assert.deepEqual(saveFail.actions[1], [{ ...DEFAULT_SETTINGS, binary: installedBinary }, "v2"]);
  assert.match(saveFail.text(), /Saved 0\.1\.219-8 executable path\. Check Overview for proxy status/);

  // Check network error vs install errors (busy, npm, verify, cancelled, outdated).
  let step = 0;
  const errView = await render(t, "proxy", "zh-CN", "managed", {
    biliInstall: async (input) => {
      step += 1;
      if (step === 1) throw new Error("ECONNRESET");
      if (step === 2) return { phase: "error", current: null, latest: "0.1.219-8", relation: "unknown", error: "busy" };
      if (step === 3) return { phase: "error", current: null, latest: "0.1.219-8", relation: "unknown", error: "npm" };
      if (step === 4) return { phase: "error", current: null, latest: "0.1.219-8", relation: "unknown", error: "verify" };
      if (step === 5) return { phase: "error", current: null, latest: "0.1.219-8", relation: "unknown", error: "cancelled" };
      if (step === 6) {
        assert.deepEqual(input, {
          action: "install", confirmed: true, revision: "v1", expectedVersion: "0.1.219-8",
        });
        return { phase: "error", current: "0.1.219-15", latest: "0.1.219-8", relation: "ahead", error: "outdated" };
      }
      return { phase: "ready", current: "0.1.219-7", latest: "0.1.219-8", relation: "available" };
    },
  });
  await errView.press("检查更新");
  assert.match(errView.text(), /无法从 Paseo 主机访问 GitHub/);
  assert.equal(errView.hasButton("重试检查"), true);
  assert.equal(errView.hasButton("重试安装"), false);
  assert.equal(errView.hasButton("安装并切换维护版"), true);

  await errView.press("安装并切换维护版");
  assert.match(errView.text(), /共享代理仍有在途请求.*稍后重试/);
  assert.equal(errView.hasButton("重试安装"), true);

  await errView.press("重试安装");
  assert.match(errView.text(), /Node\.js 22\.18\+ 与 npm.*安装指南/);

  await errView.press("重试安装");
  assert.match(errView.text(), /校验失败或与当前主机不兼容.*检查插件是否有可用更新以适配维护版依赖/);

  await errView.press("重试安装");
  assert.match(errView.text(), /已取消、超时或结果已过期/);

  await errView.press("重试安装");
  assert.match(errView.text(), /当前配置版本新于最新公开发布版，已阻止降级/);
  assert.equal(errView.hasButton("重试安装"), false);
  assert.deepEqual(errView.actions, []);

  await errView.press("检查更新");
  assert.equal(errView.hasButton("升级并切换到 0.1.219-8"), true);
});
