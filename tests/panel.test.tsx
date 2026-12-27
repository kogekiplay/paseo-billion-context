import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { buildSync } from "esbuild";
import { act, type ComponentType } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import * as client from "@getpaseo/plugin/client";
import { PluginRpcProvider, PluginTranslationProvider, PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { DEFAULT_SETTINGS } from "../shared/settings.ts";
import type { Status } from "../shared/contracts.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const require = createRequire(import.meta.url);
const bundle = buildSync({
  entryPoints: ["index.client.tsx"], bundle: true, packages: "external",
  jsx: "automatic", format: "cjs", write: false,
}).outputFiles[0].text;

// Load the same client entry point Paseo loads. Use the SDK's real RPC validators,
// translations and React hooks, replacing the platform's native controls with test nodes.
async function render(
  t: TestContext,
  id: string,
  locale: string,
  mode: Status["mode"] = "managed",
  options: { failExternalUrl?: boolean } = {},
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
  const state = {
    status: "ready", revision: "v1", values: DEFAULT_SETTINGS, saving: false,
    save: async (...args: unknown[]) => { actions.push(args); return true; },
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
      show() {},
      error: (message: string) => {
        if (!options.failExternalUrl) assert.fail(message);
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
  const props = { theme: { colors: {} }, params: { agentId: "agent-1" } };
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
    actions.push([method, input]);
    return { ok: true };
  };
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <PluginTranslationProvider runtime={runtime}>
        <PluginRpcProvider invoke={invoke} subscribe={() => assert.fail()}>
          <Screen {...props} />
        </PluginRpcProvider>
      </PluginTranslationProvider>,
    );
  });
  t.after(async () => {
    await act(() => tree.unmount());
    await dispose();
    assert.equal(screens.size, 0);
    assert.equal(transformers.size, 0);
    assert.equal(renderers.size, 0);
    runtime.dispose();
  });
  return {
    actions, errors, status,
    field: (label: string) => tree.root.findByProps({ label }).props,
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
