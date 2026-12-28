import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";
import { buildSync } from "esbuild";
import { act, type ComponentType } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import * as client from "@getpaseo/plugin/client";
import type {
  PluginTimelineItemProps,
  PluginTimelineRendererContribution,
  PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { PluginTranslationProvider, PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import type { FailureNotice } from "../client/failure-notice.ts";
import type { CompressionNotice } from "../client/compression.ts";
import type { OverviewNotice } from "../client/overview-notice.ts";
import { sampleFailure, staleCause, unknownFailure } from "./fixtures/failure.ts";
import { historyOverview } from "./fixtures/history-diagnostics.ts";
import {
  climbing, completedNative, dead, falling, heavyOverview, largeOverview, pendingNative, plateau, ready,
  sampleOverview, startedHeavy, uncovered, underHarvest, waiting,
} from "./fixtures/overview.ts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const require = createRequire(import.meta.url);
const bundle = buildSync({
  entryPoints: ["index.client.tsx"], bundle: true, packages: "external",
  jsx: "automatic", format: "cjs", write: false,
}).outputFiles[0].text;

const MEDIA_WARNING = (count: number) =>
  `Excluded ${count} message(s) carrying unrecoverable media (no stored bytes and no re-access handle in the message) `
  + "from compression range — folding would destroy them permanently (billion-context#1188/#2609). "
  + "Ref-based media (remote URL / file id) folds normally since #5620 with its handle recorded in the summary; "
  + "inline images fold normally too and stay restorable via decompress({ imageRef }).";

const SAMPLE_WITH_MEDIA =
  "\n---\n\n📦 [ACP] Compressed m00003–m00140, m00141–m00251, m00252–m00343, m00344–m00427 → 4 block(s), ~160703 tokens saved. "
  + [13, 13, 12, 6].map(MEDIA_WARNING).join("; ")
  + "] folded at 2026-04-01 09:30:15\n";

const SAMPLE_PLAIN =
  "\n📦 [ACP] Compressed m00010–m00048 → 1 block(s), ~12500 tokens saved.] folded at 2026-04-01 10:05:00\n";

const SAMPLE_NO_TIMESTAMP =
  "\n📦 [ACP] Compressed m00001–m00025 → 1 block(s), ~4200 tokens saved.\n";

const SAMPLE_SINGLE_MEDIA =
  "\n📦 [ACP] Compressed m00001–m00090 → 2 block(s), ~38400 tokens saved. "
  + MEDIA_WARNING(1)
  + "] folded at 2026-04-01 11:20:00\n";

const SAMPLE_OTHER_WARNING =
  "\n---\n\n📦 [ACP] Compressed m00005–m00080 → 2 block(s), ~54200 tokens saved. "
  + MEDIA_WARNING(3)
  + "; Retained pinned range m00081–m00090 due to active summary budget.] folded at 2026-04-01 12:00:00\n";

const SAMPLE_STATUS_UNCOMPRESSED = [
  "",
  "---",
  "",
  "[acp-status]",
  "UNCOMPRESSED — 39.3K | 62 msgs",
  "Sorted by time",
  "",
  "  m00001 (972) text",
  "  (unrefed) (25) text",
  "  m00003 (1.4K) exec",
  "  m00004 (2.1K) read_file",
  "  (unrefed) (310) exec · protected",
  "  (unrefed) (640) exec · newest — working memory",
  "  (unrefed) (512) read_file · aged — folds when a range spans it",
  "",
  "7 of 62 shown.",
  "[/acp-status]",
  "",
].join("\n");

const SAMPLE_STATUS_FILTERED = [
  "",
  "[acp-status]",
  "UNCOMPRESSED — exec: 16.5K | 12 msgs | 42% of visible",
  "Sorted by size",
  "",
  "  m00010 (8.2K) exec",
  "  m00011 (4.1K) exec",
  "",
  "2 of 12 shown.",
  "[/acp-status]",
  "",
].join("\n");

const SAMPLE_STATUS_CUSTOM_FILTER = [
  "",
  "[acp-status]",
  "UNCOMPRESSED — read_file: 4.5K | 1 msgs | 15% of visible",
  "Sorted by age",
  "",
  "  m00020 (4.5K) read_file",
  "[/acp-status]",
  "",
].join("\n");

const SAMPLE_STATUS_RANGES = [
  "📊 [ACP] acp_status result:",
  "[acp-status]",
  "UNCOMPRESSED — 184.6K | 520 visible messages + 19 unrefed",
  "",
  "Sorted by size",
  "",
  "  m04120–m04165  (47 msgs, 35.5K (756/msg)) text",
  "  m03810–m03940  (22 msgs, 21.4K (973/msg)) exec",
  "  m02205–m02260  (18 msgs, 14.2K (789/msg)) read_file",
  "  m01900–m01930  (12 msgs, 9.8K (817/msg)) default_api:read_file",
  "  m01110  (1 msgs, 920) text",
  "  ... and 31 more ranges",
  "",
  '  To fold one of the ranges above: compress({ content: "m00150–m00220 optional topic\\n<summary markdown>" })',
  "",
  "UNREFED MESSAGES — 19 msg(s), 7.4K (protected rows — no m-ref to cite; cannot be folded by name)",
  "  other: 19 msg(s), 7.4K — hard protection (unrecoverable media / protectedTools)",
  "[/acp-status]",
].join("\n");

const SAMPLE_SIGNATURE_ERROR =
  "\n⚠ INVALID_ARGUMENT (code 400): Function call is missing a thought_signature in functionCall parts. "
  + "This is required for tools to work correctly, and missing thought_signature may lead to degraded model performance. "
  + "Additional data, function call `default_api:read_file` , position 2. "
  + "Please refer to https://aistudio.google.com/docs/thought-signatures for more details.\n";

const SAMPLE_SIGNED_BATCH_SPLIT =
  '\n⚠ request failed (code 400): {"error":"acp-proxy failure: GOOGLE_SIGNED_BATCH_SPLIT",'
  + '"detail":"GOOGLE_SIGNED_BATCH_SPLIT: a fold removed the signed first call. '
  + 'Restore the folded batch and retry, or start a new conversation. History is preserved.",'
  + '"retryable":false}\n';

const SAMPLE_PROTECTED_END_TO_END =
  "\n📦 [ACP] Compressed m00010–m00048 → 1 block(s), ~12500 tokens saved. "
  + "Excluded 2 protected message(s) m00012, m00015 from compression range (recent/last-user zone) — "
  + "they stay visible outside the new block; do not target them in another compress call. "
  + 'Last-user anchor (historical quote, NOT a new user message): m00010 "PRIVATE_USER_EXCERPT_DO_NOT_SHOW". '
  + "Range truncated at that boundary — 3 later message(s) (including replies to the protected message) "
  + "stay visible too, so no summary can land above the question it answers (#3953).] folded at 2026-04-01 10:05:00\n";

const SAMPLE_SKIPPED_DEAD_PROTECTED =
  "\n📦 [ACP] Compressed m00001–m00009, m00010–m00019, m00020–m00029 → 1 block(s), ~12345 tokens saved. "
  + "Skipped range (m00001..m00009) — its refs m00009 are DEAD (the client rewrote or dropped those messages); "
  + "this range can never compress, do not retry it.; "
  + "Skipped range (m00010..m00019) — its refs m00010, m00019 are DEAD (the client rewrote or dropped those messages); "
  + "this range can never compress, do not retry it.; "
  + "Excluded 1 protected message(s) m00028 from compression range (recent/last-user zone) — "
  + "they stay visible outside the new block; do not target them in another compress call. "
  + 'Last-user anchor (historical quote, NOT a new user message): m00025 "SYNTHETIC_ANCHOR_EXCERPT_DO_NOT_SHOW".] '
  + "folded at 2026-04-01 10:15:00\n";

const SAMPLE_SKIPPED_MIXED_REASONS =
  "\n📦 [ACP] Compressed m00001–m00009, m00001–m00009, m00010–m00019, m00020–m00029, m00030–m00039 → 2 block(s), ~24000 tokens saved. "
  + "Skipped range (m00010..m00019) — its refs m00010 are DEAD (the client rewrote or dropped those messages); "
  + "this range can never compress, do not retry it.; "
  + "Skipped range (m00001..m00009) — overlaps an earlier range in the batch; the earlier range takes precedence. Keep ranges disjoint.; "
  + "Skipped range (m00020..m00029) — already compressed (messages consumed by existing block(s)); nothing to compress.] "
  + "folded at 2026-04-01 10:20:00\n";

const SAMPLE_SKIPPED_WITH_UNKNOWN =
  "\n📦 [ACP] Compressed m00001–m00009, m00010–m00019 → 1 block(s), ~6400 tokens saved. "
  + "Skipped range (m00001..m00009) — its refs m00009 are DEAD (the client rewrote or dropped those messages); "
  + "this range can never compress, do not retry it.; "
  + MEDIA_WARNING(2)
  + "; Custom synthetic notice m00010–m00019 kept for budget review.] folded at 2026-04-01 10:30:00\n";

const SAMPLE_ACTIVITY_BLOCKS = [
  "",
  "",
  "---",
  "",
  "",
  "📊 [ACP] acp_status result:",
  "[acp-status]",
  "ACTIVE SURFACE: pack=default | host=billion-context 0.1.219 (a1b2c3d4)",
  "",
  "COMPRESSED — 1 blocks | 34.4K original → 1.2K summary",
  "",
  "  b2 (T1)  34.4K→1.2K  48 msgs  age=2 young nested=[b1]",
  '    "sample title"',
  "[/acp-status]",
  "",
].join("\n");

const SAMPLE_ACTIVITY_SEARCH_BLOCKS =
  '\n\n---\n\n\n🔍 [ACP] Found 2 block(s) for "example":\n';

const SAMPLE_ACTIVITY_SEARCH_ORIGINALS =
  '\n\n---\n\n\n🔍 [ACP] Found 0 summary block(s) for "example" — but 2 folded original(s) match:\n';

const SAMPLE_ACTIVITY_EXPAND =
  "\n\n---\n\n\n📤 [ACP] Block b2 content — 48 item(s)\n";

function mountClient(t: TestContext) {
  const ui = new Proxy({ Markdown: "SdkMarkdown", useToast: () => ({ show() {}, error: assert.fail }) }, {
    get: (target, key) => Reflect.get(target, key) ?? key,
  });
  const load = (name: string) => {
    if (name === "@getpaseo/plugin/client") return client;
    if (name === "@getpaseo/plugin/client/ui") return ui;
    if (name === "react-native") return {
      StyleSheet: { create: (styles: unknown) => styles }, Text: "Text", View: "View", Pressable: "Pressable",
    };
    return require(name);
  };
  const contribute = new Function("require", "module", bundle + "\nreturn module.exports.default;")(load, {});
  const transformers: PluginTimelineTransformerContribution[] = [];
  const renderers: PluginTimelineRendererContribution[] = [];
  const dispose = contribute({
    addAgentPanel: () => () => {},
    addSettingsScreen: () => () => {},
    addCommandCenterItem: () => () => {},
    addSlashCommand: () => () => {},
    addTimelineTransformer: (entry: PluginTimelineTransformerContribution) => {
      transformers.push(entry);
      return () => {
        const index = transformers.indexOf(entry);
        if (index >= 0) transformers.splice(index, 1);
      };
    },
    addTimelineRenderer: (entry: PluginTimelineRendererContribution) => {
      renderers.push(entry);
      return () => {
        const index = renderers.indexOf(entry);
        if (index >= 0) renderers.splice(index, 1);
      };
    },
  });
  t.after(async () => {
    await dispose();
    assert.equal(transformers.length, 0);
    assert.equal(renderers.length, 0);
  });
  assert.equal(transformers.length, 1);
  const requiredRenderers = [
    ["compression-notice", 1],
    ["status-notice", 1],
    ["signature-notice", 1],
    ["activity-notice", 1],
    ["failure-notice", 1],
    ["overview-notice", 1],
    ["receipt-markdown", 1],
    ["tool-receipt", 1],
  ] as const;
  const keys = renderers.map((entry) => `${entry.kind}@${entry.version}`);
  assert.equal(new Set(keys).size, keys.length, `duplicate renderer registration: ${keys.join(", ")}`);
  const allowedKeys = new Set(requiredRenderers.map(([kind, version]) => `${kind}@${version}`));
  for (const key of keys) {
    assert.equal(allowedKeys.has(key), true, `unexpected renderer registration: ${key}`);
  }
  const findRenderer = (kind: string, version: number) => {
    const matches = renderers.filter((entry) => entry.kind === kind && entry.version === version);
    assert.equal(matches.length, 1, `expected unique renderer for ${kind}@${version}, got ${matches.length}`);
    return matches[0];
  };
  for (const [kind, version] of requiredRenderers) {
    findRenderer(kind, version);
  }
  const markdownSchema = findRenderer("receipt-markdown", 1).schema;
  assert.equal(markdownSchema.safeParse({ markdown: "x" }).success, true);
  assert.equal(markdownSchema.safeParse({ markdown: "" }).success, false);
  assert.equal(markdownSchema.safeParse({ markdown: "x", extra: true }).success, false);
  return { transformer: transformers[0], renderers, findRenderer, dispose };
}

function collectText(tree: ReactTestRenderer): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === "string" || typeof node === "number") {
      parts.push(String(node));
      return;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child);
      return;
    }
    if (node && typeof node === "object" && "children" in node) {
      walk((node as { children?: unknown }).children);
    }
  };
  walk(tree.toJSON());
  return parts.join("");
}

function assertLosslessSequence(
  run: PluginTimelineTransformerContribution<"assistant_message">["transform"],
  findRenderer: ReturnType<typeof mountClient>["findRenderer"],
  text: string,
  phase: "streaming" | "complete",
  expectedKinds: readonly string[],
  label = text.slice(0, 120),
) {
  const result = run({ item: { type: "assistant_message", text }, phase });
  assert.ok(result, `expected sequence (${phase}): ${label}`);
  assert.deepEqual(result.items.map((item) => item.kind), expectedKinds, `kinds (${phase}): ${label}`);
  const parsed = result.items.map((item, index) => {
    assert.equal(item.type, "plugin", `item[${index}].type (${phase}): ${label}`);
    assert.equal(item.version, 1, `item[${index}].version (${phase}): ${label}`);
    const data = findRenderer(item.kind, item.version).schema.parse(item.data) as Record<string, unknown>;
    if (item.kind === "receipt-markdown") {
      assert.deepEqual(Object.keys(data), ["markdown"], `item[${index}] markdown keys (${phase}): ${label}`);
    }
    return { kind: item.kind, data };
  });
  const reconstructed = parsed
    .map(({ kind, data }) => kind === "receipt-markdown"
      ? String(data.markdown)
      : [data.leadingMarkdown, data.raw, data.trailingMarkdown].filter((part) => typeof part === "string").join(""))
    .join("");
  assert.equal(reconstructed, text, `lossless round-trip (${phase}): ${label}`);
  return parsed;
}

async function renderPluginItem(
  t: TestContext,
  kind: string,
  version: number,
  data: unknown,
  locale: string,
  options: {
    compact?: boolean;
    platform?: "ios" | "android" | "web";
    omitFontSize?: boolean;
    light?: boolean;
    findRenderer?: ReturnType<typeof mountClient>["findRenderer"];
  } = {},
) {
  const findRenderer = options.findRenderer ?? mountClient(t).findRenderer;
  const renderer = findRenderer(kind, version);
  const parsed = renderer.schema.safeParse(data);
  assert.equal(parsed.success, true, `schema validation failed for ${kind}@${version}`);

  const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
  const Component = renderer.Component as ComponentType<PluginTimelineItemProps>;
  const colors = options.light
    ? {
      surface0: "#ffffff", surface1: "#f5f5f5", surface2: "#ebebeb", border: "#d8d8d8",
      foreground: "#111111", foregroundMuted: "#666666", accent: "#087", accentForeground: "#ffffff",
      statusSuccess: "#087", statusWarning: "#b70", statusDanger: "#c22",
    }
    : {
      surface0: "#111", surface1: "#1a1a1a", surface2: "#222", border: "#333",
      foreground: "#eee", foregroundMuted: "#999", accent: "#4a9", accentForeground: "#fff",
      statusSuccess: "#4a9", statusWarning: "#d94", statusDanger: "#d44",
    };
  const props: PluginTimelineItemProps = {
    agentId: "agent-sample",
    theme: {
      colors,
      ...(options.omitFontSize
        ? {}
        : { fontSize: { sm: 12, base: 13, lg: 15, xl: 17, "2xl": 20, "3xl": 24, "4xl": 28, content: 14, code: 12 } }),
    },
    host: { id: "host-sample", label: "Local" },
    layout: { compact: options.compact ?? false, platform: options.platform ?? "web" },
    timestamp: new Date("2026-04-01T09:30:15.000Z"),
    item: { type: "plugin", kind, version, data: parsed.data },
  };

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <PluginTranslationProvider runtime={runtime}>
        <Component {...props} />
      </PluginTranslationProvider>,
    );
  });
  t.after(async () => {
    await act(() => tree.unmount());
    runtime.dispose();
  });

  const buttons = () => tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "button");
  return {
    tree,
    buttons,
    text: () => collectText(tree),
    updateData: async (next: unknown) => {
      const item = { ...props.item, data: renderer.schema.parse(next) };
      await act(async () => {
        tree.update(
          <PluginTranslationProvider runtime={runtime}>
            <Component {...props} item={item} />
          </PluginTranslationProvider>,
        );
      });
    },
    pressButton: async (index: number) => {
      await act(async () => {
        buttons()[index].props.onPress();
      });
    },
  };
}

async function renderNotice(
  t: TestContext,
  text: string,
  locale: string,
  phase: "streaming" | "complete" = "complete",
  compact = false,
) {
  const { transformer, findRenderer } = mountClient(t);
  assert.equal(transformer.query.itemType, "assistant_message");
  const result = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
    item: { type: "assistant_message", text },
    phase,
  });
  assert.ok(result);
  assert.equal(result.items.length, 1);
  const transformed = result.items[0];
  assert.equal(transformed.type, "plugin");
  return renderPluginItem(t, transformed.kind, transformed.version, transformed.data, locale, { compact, findRenderer });
}

test("transformer leaves ordinary assistant messages untouched and handles streaming & complete notices", (t) => {
  const { transformer, findRenderer } = mountClient(t);
  assert.equal(transformer.query.itemType, "assistant_message");
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;

  for (const ordinary of [
    "Here is a normal assistant reply.",
    "---\n\nRegular markdown section",
    "📦 [ACP] Compressed m00001–m00020 →",
    "❌ [ACP] Compression FAILED: oversized summary",
    "[acp-status]\nCOMPRESSED — 12.0K | 3 blocks\n[/acp-status]",
    "[acp-status]\nUNCOMPRESSED — 39.3K | 62 msgs\nSorted by time\n\n  m00001 (972) text",
    `Prefix text\n${SAMPLE_SIGNATURE_ERROR}`,
    "⚠ INVALID_ARGUMENT (code 400): Some other Gemini error.",
    `Prefix text\n${SAMPLE_SIGNED_BATCH_SPLIT}`,
    `${SAMPLE_SIGNED_BATCH_SPLIT}Trailing reply`,
    SAMPLE_SIGNED_BATCH_SPLIT.replace(',"retryable":false}', ',"retryable":false,"extra":1}'),
    SAMPLE_SIGNED_BATCH_SPLIT.replace('"retryable":false', '"retryable":true'),
    SAMPLE_SIGNED_BATCH_SPLIT.replace("(code 400)", "(code 502)"),
    SAMPLE_SIGNED_BATCH_SPLIT.trim().slice(0, -1),
    '⚠ request failed (code 502): {"error":"acp-proxy failure","detail":"upstream timeout"}',
    `Prefix text\n${SAMPLE_ACTIVITY_SEARCH_BLOCKS}`,
    `${SAMPLE_ACTIVITY_SEARCH_BLOCKS}Extra trailing reply`,
    `${SAMPLE_ACTIVITY_EXPAND}Extra trailing reply`,
    "📊 [ACP] acp_status result:\n[acp-status]\nCOMPRESSED — 1 blocks | 34.4K original → 1.2K summary",
    `Prefix text\n${sampleFailure}`,
    `${sampleFailure}\nExtra trailing reply`,
    sampleFailure.slice(0, 120),
    `Prefix text\n${sampleOverview}`,
    `${sampleOverview}\nExtra trailing reply`,
    "[acp-status]\nCONTEXT BREAKDOWN\n  1.0K tool (100%) | 0 text (0%) | 0 summaries (0%)",
  ]) {
    assert.equal(run({ item: { type: "assistant_message", text: ordinary }, phase: "complete" }), undefined);
    assert.equal(run({ item: { type: "assistant_message", text: ordinary }, phase: "streaming" }), undefined);
  }

  for (const sample of [
    SAMPLE_WITH_MEDIA,
    SAMPLE_STATUS_UNCOMPRESSED,
    SAMPLE_STATUS_RANGES,
    SAMPLE_SIGNATURE_ERROR,
    SAMPLE_SIGNED_BATCH_SPLIT,
    SAMPLE_ACTIVITY_BLOCKS,
    SAMPLE_ACTIVITY_SEARCH_BLOCKS,
    SAMPLE_ACTIVITY_SEARCH_ORIGINALS,
    SAMPLE_ACTIVITY_EXPAND,
    sampleFailure,
    sampleOverview,
  ]) {
    for (const phase of ["streaming", "complete"] as const) {
      const transformed = run({ item: { type: "assistant_message", text: sample }, phase });
      assert.ok(transformed);
      const item = transformed.items[0];
      const renderer = findRenderer(item.kind, item.version);
      assert.equal(renderer.schema.safeParse(item.data).success, true);
    }
  }
});

const syntheticReceipt =
  "📦 [ACP] Compressed m87123–m87155 → 1 block(s), ~18764 tokens saved.] folded at 2032-06-18 14:27:53";

for (const phase of ["streaming", "complete"] as const) {
  for (const newline of ["\n", "\r\n"]) {
    const ending = newline === "\n" ? "LF" : "CRLF";
    test(`mixed Markdown and a final compression receipt round-trip independently (${phase}, ${ending})`, async (t) => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      const renderer = findRenderer("compression-notice", 1);
      const locale = newline === "\n" ? "zh-CN" : "en";
      const raw = syntheticReceipt + newline;
      const parse = (prefix: string) => {
        const text = prefix + raw;
        const result = run({ item: { type: "assistant_message", text }, phase });
        assert.ok(result, phase + " " + JSON.stringify(newline));
        assert.equal(result.items.length, 1);
        const [item] = result.items;
        assert.equal(item.type, "plugin");
        assert.equal(item.kind, "compression-notice");
        assert.equal(item.version, 1);
        const data = renderer.schema.parse(item.data) as { leadingMarkdown?: string; raw: string };
        assert.equal(data.leadingMarkdown, prefix || undefined);
        assert.equal(data.raw, raw);
        assert.equal((data.leadingMarkdown ?? "") + data.raw, text);
        return data;
      };
      const prefix = ["**Moon garden**  ", "Plant `iris` beside [pond](https://example.invalid/pond).", ""].join(newline);
      const view = await renderPluginItem(t, "compression-notice", 1, parse(prefix), locale, {
        compact: phase === "streaming", findRenderer,
      });
      const checkBody = (expected: string) => {
        const markdown = view.tree.root.findAll(node => String(node.type) === "SdkMarkdown");
        assert.deepEqual(markdown.map(node => node.props.children), expected ? [expected] : []);
        assert.ok(view.text().startsWith(expected));
        if (expected) assert.equal(view.text().split(expected).length, 2);
        const card = view.buttons()[0].parent;
        assert.ok(card);
        assert.equal(card.findAll(node => String(node.type) === "SdkMarkdown").length, 0);
      };
      checkBody(prefix);
      const summary = locale === "zh-CN" ? "已压缩 1 块 · 约省 18,764 个 token" : "Compressed 1 block · ~18,764 tokens saved";
      assert.equal(view.text(), prefix + summary);
      await view.pressButton(0);
      checkBody(prefix);
      assert.match(view.text(), /m87123–m87155/);
      assert.match(view.text(), /2032-06-18 14:27:53/);
      assert.doesNotMatch(view.text(), /📦/);
      await view.pressButton(1);
      checkBody(prefix);
      assert.equal(view.text().split(syntheticReceipt).length, 2);
      const originals = view.tree.root.findAll(node =>
        String(node.type) === "Text" && node.props.selectable && node.props.children === syntheticReceipt,
      );
      assert.equal(originals.length, 1);
      await view.pressButton(1);
      checkBody(prefix);
      assert.doesNotMatch(view.text(), /📦/);
      await view.pressButton(0);
      checkBody(prefix);
      assert.equal(view.text(), prefix + summary);
      const replacement = "A **synthetic** orchard." + newline;
      await view.updateData(parse(replacement));
      checkBody(replacement);
      assert.equal(view.text(), replacement + summary);
      await view.updateData(parse(""));
      checkBody("");
      assert.equal(view.text(), summary);
    });
  }
}

test("mixed Markdown keeps quoted, fenced, inline, partial and non-final receipts untouched", (t) => {
  const { transformer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  for (const text of [
    "Garden\n```text\n" + syntheticReceipt + "\n```\n",
    "Garden\n~~~\n" + syntheticReceipt + "\n",
    "Garden " + syntheticReceipt + "\n",
    "Garden\n`" + syntheticReceipt + "`\n",
    "Garden\n> " + syntheticReceipt + "\n",
    "Garden\n    " + syntheticReceipt + "\n",
    "Example:\n" + syntheticReceipt + "\n",
    "Garden\n" + syntheticReceipt.slice(0, -3),
    "Garden\n" + syntheticReceipt.split("] folded at")[0] + "\n",
    "Garden\n" + syntheticReceipt + "\nOrchard\n",
  ]) {
    for (const phase of ["streaming", "complete"] as const) {
      assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, text);
    }
  }
});

const demoPath = "/bili/http://<host>:1234/demo/v1/example";
const pathsWarning = "UNRECOGNIZED PATHS (instance-level): 4 request(s) to 1 path(s) matched no known protocol "
  + "(/chat/completions, /llm_raw_chat, /v1/messages, /responses, …) since instance start — "
  + `they were relayed byte-for-byte and CANNOT be compressed (${demoPath}×4). `
  + "If you expected compression here, that endpoint's path is not in bili's protocol table. "
  + "Exact per-path counts: the unrecognizedPaths field of GET /__bili/stats.";
const zeroOverview = `[acp-status]
CONTEXT BREAKDOWN
  842 tool (84%) | 160 text (16%) | 0 summaries (0%)

COMPRESSED BLOCKS
  No compressed blocks.

BILLED INPUT (upstream usage): 1002 tok · est-view total 1002 tok · ratio 1.0×

${sampleOverview.slice(sampleOverview.indexOf("PCK SELF-STAMPING"), sampleOverview.indexOf("\n[/acp-status]"))}

${pathsWarning}
[/acp-status]`;
const firstReceipt = "\n📦 [ACP] Compressed m95120–m95141, m95152–m95168 → 2 block(s), ~29374 tokens saved.] folded at 2034-02-15 08:42:36";
const followingBody = "\n\n**Orbit lab** runs `orbit` with [notes](https://example.invalid/orbit).\n\n- Saturn\n- Neptune\n";

for (const phase of ["streaming", "complete"] as const) {
  for (const locale of ["zh-CN", "en"]) {
    const en = locale === "en";
    const compact = phase === "streaming";
    const ending = (text: string) => en ? text.replaceAll("\n", "\r\n") : text;
    const label = `${phase}, ${locale}, ${compact ? "compact" : "wide"}`;

    test(`native compaction keeps reference advice, heavy start and three offers behind one line (${label})`, async t => {
      const raw = ending(compact ? heavyOverview.replace(completedNative, pendingNative) : heavyOverview);
      const view = await renderNotice(t, raw, locale, phase, compact);
      const title = view.text();
      const [header] = view.buttons();
      assert.equal(view.buttons().length, 1);
      assert.equal(header.props["aria-expanded"], false);
      assert.equal(header.findAll(node => node.props.numberOfLines === 1).length, 1);
      assert.match(title, en ? /Native compaction/ : /原生压缩/);
      assert.match(title, compact ? (en ? /Sync pending/ : /待同步/) : (en ? /Synced/ : /已同步/));
      assert.doesNotMatch(title, /08:34|m00401|verdict:|HOST-NATIVE|46K|\[acp-status\]/);
      assert.match(header.props.accessibilityLabel, en ? /54,500 input tokens · 3 compressible ranges/ : /输入 54,500 token · 3 段可压缩/);
      assert.match(header.props.accessibilityLabel, en ? /Large initial context/ : /初始上下文偏大/);
      if (compact) assert.doesNotMatch(title, /54,500|3 段|3 compressible/);
      await view.pressButton(0);
      const details = view.text().slice(title.length);
      assert.match(details, /codex.*2032-03-04 08:34:00\.123 UTC/);
      if (compact) {
        assert.match(details, en ? /next turn.*will expire/ : /下一轮同步.*旧编号会失效/);
        assert.doesNotMatch(details, /08:35|已失效|have expired/);
      } else {
        assert.match(details, /08:35:01\.987 UTC/);
        assert.match(details, en ? /have expired/ : /旧编号已失效/);
        assert.doesNotMatch(details, /下一轮|next turn/);
      }
      assert.match(details, en ? /only the latest valid references/ : /请用最新可用编号/);
      assert.match(details, en ? /Large initial context.*46K tokens.*32 msgs.*184.0KiB/ : /初始上下文偏大.*46K token.*32 条消息.*184.0KiB/);
      assert.match(details, en ? /Upstream billed54,500 tokensLocal estimate60,000/ : /上游计费输入54,500 token本地估算60,000/);
      assert.match(details, /m00401–m00408.*m00412–m00420.*m00424–m00428/);
      assert.match(details, en ? /sqlite.*Cache keys/ : /sqlite.*缓存键/);
      assert.doesNotMatch(details, /压缩块|Compressed blocks|HOST-NATIVE|verdict:|\[acp-status\]/);
      assert.equal(view.buttons()[1].props["aria-expanded"], false);
      await view.pressButton(1);
      assert.equal(view.tree.root.findAll(node => node.props.selectable && node.props.children === raw).length, 1);
      await view.pressButton(1);
      await view.pressButton(0);
      assert.equal(view.text(), title);
    });

    test(`path warning coexists with undated native compaction without disclosing paths (${label})`, async t => {
      const raw = ending(heavyOverview.replace("codex", "unknown lane").replace("2032-03-04T08:35:01.987Z", "?")
        .replace("\n[/acp-status]", `\n\n${pathsWarning}\n[/acp-status]`));
      const view = await renderNotice(t, raw, locale, phase, compact);
      const title = view.text();
      const warnings = en ? /Unrecognized paths · Native compaction/ : /未识别路径 · 原生压缩/;
      assert.match(title, warnings);
      assert.match(view.buttons()[0].props.accessibilityLabel, warnings);
      if (compact) assert.equal(title, en ? "Unrecognized paths · Native compaction" : "未识别路径 · 原生压缩");
      await view.pressButton(0);
      const detail = view.text().slice(title.length);
      assert.match(detail, en ? /Unknown client.*bili has synced.*have expired/ : /未知客户端.*bili 已同步.*旧编号已失效/);
      assert.match(detail, en ? /4 requests.*without compression/ : /4 个请求.*未压缩/);
      assert.doesNotMatch(detail, /demo\/v1|<host>|unknown lane|\?|08:35/);
      await view.pressButton(1);
      assert.ok(view.text().includes(raw));
    });

    test(`uncovered runs and expired references stay distinct from four live offers (${label})`, async t => {
      const raw = ending(largeOverview);
      const view = await renderNotice(t, raw, locale, phase, compact);
      const title = view.text();
      assert.equal(view.buttons().length, 1);
      assert.match(title, en ? /Invalid references · Uncovered history/ : /失效编号 · 未覆盖历史/);
      assert.doesNotMatch(title, /m03|m04|constellation|\[acp-status\]/);
      assert.match(view.buttons()[0].props.accessibilityLabel, en ? /68 blocks · 4 compressible ranges/ : /68 个压缩块 · 4 段可压缩/);
      await view.pressButton(0);
      const detail = view.text().slice(title.length);
      assert.match(detail, en ? /7 references have expired.*never be compressed/ : /7 个编号已失效.*永远无法压缩/);
      assert.match(detail, /m03002, m03011–m03013, m03018, m03025–m03026/);
      assert.match(detail, en ? /latest valid references/ : /最新可用编号/);
      assert.match(detail, en ? /51 msgs · 9 runs · ~8\.5K tokens.*upstream unchanged.*inspection only/ : /51 条消息 · 9 段 · ~8\.5K token.*原样发送给上游.*仅供查看/);
      assert.match(detail, /m03582–m03419.*m03640–m03651/);
      assert.match(detail, en ? /4 more runs/ : /另有 4 段/);
      assert.match(detail, en ? /230 msgs.*3 user msgs.*18 msgs.*1 user msg/ : /230 条消息.*含 3 条用户消息.*18 条消息.*含 1 条用户消息/);
      assert.match(detail, en ? /72 commits.*600K.*9 nudges.*46K.*Cache keys/ : /压缩 72 次.*600K.*提醒 9 次.*46K.*缓存键/);
      assert.doesNotMatch(detail, /constellation 5|UNCOVERED HISTORY|DEAD REFS|PCK SELF/);
      const candidates = view.tree.root.findAll(node => node.props.selectable && /^m\d+–m\d+$/.test(String(node.props.children)));
      assert.deepEqual(candidates.map(node => node.props.children), ["m04000–m04193", "m04220–m04236", "m04301–m04321", "m04350–m04365"]);
      assert.match(view.buttons()[1].props.accessibilityLabel, /26/);
      await view.pressButton(1);
      assert.match(view.text(), /constellation 30.*30 \/ 68/);
      assert.equal(view.buttons()[2].props["aria-expanded"], false);
      await view.pressButton(2);
      assert.ok(view.text().includes(raw));
      await view.pressButton(2);
      assert.doesNotMatch(view.text(), /UNCOVERED HISTORY|DEAD REFS|\[acp-status\]/);
    });

    test(`zero-block overview warns about unrecognized paths without disclosing them (${label})`, async t => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      const raw = ending(zeroOverview);
      const result = run({ item: { type: "assistant_message", text: raw }, phase });
      assert.ok(result);
      assert.equal(result.items.length, 1);
      const [item] = result.items;
      assert.equal(item.type, "plugin");
      assert.equal(item.kind, "overview-notice");
      assert.equal(item.version, 1);
      const data = findRenderer(item.kind, item.version).schema.parse(item.data) as OverviewNotice & {
        unrecognizedPaths?: { requests: number; paths: number };
      };
      assert.equal(data.raw, raw);
      assert.equal(data.blocks.total, 0);
      assert.equal(data.pckOff, true);
      assert.deepEqual(data.unrecognizedPaths, { requests: 4, paths: 1 });
      const view = await renderPluginItem(t, item.kind, item.version, data, locale, { compact, findRenderer });
      const warning = en ? /unrecognized paths?/i : /未识别.{0,3}路径/;
      const concealed = () => {
        assert.doesNotMatch(view.text(), /demo\/v1|<host>|UNRECOGNIZED PATHS \(instance-level\)/);
        for (const button of view.buttons()) assert.ok(!button.props.accessibilityLabel.includes(demoPath));
      };
      const title = view.text();
      assert.match(title, warning);
      assert.match(view.buttons()[0].props.accessibilityLabel, warning);
      assert.equal(view.buttons()[0].props["aria-expanded"], false);
      concealed();
      await view.pressButton(0);
      assert.equal(view.buttons()[1].props["aria-expanded"], false);
      concealed();
      const detail = view.text().slice(title.length);
      assert.match(detail, en ? /instance/i : /实例/);
      assert.match(detail, en ? /relay|pass(?:ed)?[ -]?through|forward/i : /透传|转发/);
      assert.match(detail, en ? /uncompressed|without compression|not compressed/i : /未压缩|未经压缩|不压缩|没有压缩/);
      assert.match(detail, en ? /4 requests?/i : /4\s*(?:个|次|条)?请求/);
      assert.match(detail, en ? /1 (?:unrecognized )?paths?/i : /1\s*(?:个|条)?(?:未识别的?)?路径/);
      await view.pressButton(1);
      assert.equal(view.buttons()[1].props["aria-expanded"], true);
      assert.equal(view.tree.root.findAll(n => n.props.selectable && n.props.children === raw).length, 1);
      assert.equal(view.text().split(demoPath).length, 2);
      await view.pressButton(1);
      concealed();
      await view.pressButton(0);
      assert.equal(view.text(), title);
    });

    test(`leading compression receipt keeps following Markdown outside the disclosure (${label})`, async t => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      const raw = ending(firstReceipt);
      const trailing = ending(followingBody);
      const text = raw + trailing;
      const result = run({ item: { type: "assistant_message", text }, phase });
      assert.ok(result);
      assert.equal(result.items.length, 1);
      const [item] = result.items;
      assert.equal(item.type, "plugin");
      assert.equal(item.kind, "compression-notice");
      assert.equal(item.version, 1);
      const data = findRenderer(item.kind, item.version).schema.parse(item.data) as {
        raw: string; leadingMarkdown?: string; trailingMarkdown?: string; ranges: string[];
      };
      assert.equal(data.leadingMarkdown, undefined);
      assert.equal(data.raw, raw);
      assert.equal(data.trailingMarkdown, trailing);
      assert.equal(data.raw + data.trailingMarkdown, text);
      assert.deepEqual(data.ranges, ["m95120–m95141", "m95152–m95168"]);
      const view = await renderPluginItem(t, item.kind, item.version, data, locale, { compact, findRenderer });
      const check = (expanded: boolean, original: boolean) => {
        const markdown = view.tree.root.findAll(n => String(n.type) === "SdkMarkdown");
        assert.deepEqual(markdown.map(n => n.props.children), [trailing]);
        assert.ok(view.text().endsWith(trailing));
        assert.equal(view.text().split("Orbit lab").length, 2);
        const [header, toggle] = view.buttons();
        assert.equal(header.props["aria-expanded"], expanded);
        assert.equal(header.parent!.findAll(n => String(n.type) === "SdkMarkdown").length, 0);
        if (expanded) assert.equal(toggle.props["aria-expanded"], original);
        else assert.equal(toggle, undefined);
        assert.equal(view.text().split(raw.trim()).length, original ? 2 : 1);
        for (const part of [...data.ranges, "2034-02-15 08:42:36"]) {
          assert.equal(view.text().split(part).length - 1, Number(expanded) + Number(original));
        }
      };
      const title = en ? "Compressed 2 blocks · ~29,374 tokens saved" : "已压缩 2 块 · 约省 29,374 个 token";
      assert.equal(view.text(), title + trailing);
      check(false, false);
      await view.pressButton(0);
      check(true, false);
      await view.pressButton(1);
      check(true, true);
      assert.equal(view.tree.root.findAll(n => n.props.selectable && n.props.children === raw.trim()).length, 1);
      await view.pressButton(1);
      check(true, false);
      await view.pressButton(0);
      check(false, false);
    });
  }

  test(`unknown overview sections and ambiguous leading receipts stay ordinary Markdown (${phase})`, t => {
    const { transformer, findRenderer } = mountClient(t);
    const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
    for (const text of [
      zeroOverview.replace(pathsWarning, pathsWarning + "\n\nUNKNOWN WARNING"),
      zeroOverview.replace(pathsWarning, "Unknown diagnostic\n\n" + pathsWarning),
      zeroOverview.replace("relayed byte-for-byte", "silently changed"),
      heavyOverview.replace(startedHeavy, startedHeavy + "\nverdict: urgent follow-up"),
      heavyOverview.replace(completedNative, pendingNative.slice(0, -1)),
      largeOverview.replace(uncovered, uncovered + "\n\nPROTECTED MASS — additional details"),
      largeOverview.replace(dead, dead + " WARNING"),
      largeOverview.replace("#5079", "[#5079](https://example.invalid/5079)"),
      largeOverview + "\n\nUser follow-up", largeOverview.slice(0, -2),
      "Inline " + firstReceipt.trim() + followingBody,
      firstReceipt.replace("Compressed", "Simulated") + followingBody,
      firstReceipt.slice(0, -4) + followingBody,
      "Garden" + firstReceipt + "\nOrchard",
    ]) assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, text);

    const dupItems = assertLosslessSequence(
      run, findRenderer, firstReceipt + "\n" + firstReceipt + followingBody, phase,
      ["compression-notice", "compression-notice", "receipt-markdown"],
      "duplicate leading receipt before body",
    );
    assert.deepEqual(dupItems[2].data, { markdown: followingBody });

    const sandwiched = assertLosslessSequence(
      run, findRenderer, firstReceipt + followingBody + syntheticReceipt + "\n", phase,
      ["compression-notice", "receipt-markdown", "compression-notice"],
      "receipt before and after body",
    );
    assert.deepEqual(sandwiched[1].data, { markdown: followingBody });
  });
}

for (const locale of ["zh-CN", "en"]) {
  test(`shows usage rates, missed nudge targets and both distillation states in details only (${locale})`, async t => {
    const en = locale === "en";
    for (const [line, trend, rates] of [
      [climbing, en ? "Usage rising" : "用量上升", /24K.*12K/],
      [falling, en ? "Usage falling" : "用量下降", /-562\.8.*19K/],
      [plateau, en ? "Usage steady" : "用量平稳", /8,210\.3.*8,500/],
    ] as const) {
      const distillation = line === climbing ? ready : waiting;
      const diagnostics = [startedHeavy, line, underHarvest, distillation].join("\n");
      const raw = largeOverview.replace(startedHeavy, diagnostics);
      const view = await renderNotice(t, raw, locale);
      assert.ok(!view.text().includes(trend));
      await view.pressButton(0);
      const details = view.text();
      assert.ok(details.includes(trend));
      assert.match(details.slice(details.indexOf(trend)), rates);
      assert.match(details, en ? /2 of 6 recent nudges.*12% at 08:16/ : /6 次提醒.*2 次压缩量.*12%（08:16）/);
      assert.match(details, distillation === ready
        ? (en ? /T2 distillation ready.*40K.*30K/ : /T2 蒸馏已就绪.*40K.*30K/)
        : (en ? /T2 distillation not ready.*26K.*30K/ : /T2 蒸馏未就绪.*26K.*30K/));
      assert.doesNotMatch(details, /verdict:|under-harvested|\{\{/);
    }
  });
}

test("zh-CN notice starts collapsed, expands ranges/time/ordered media counts, and toggles plain raw text", async (t) => {
  const view = await renderNotice(t, SAMPLE_WITH_MEDIA, "zh-CN", "streaming");

  // Collapsed compact summary row
  assert.equal(view.buttons().length, 1);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, false);
  const collapsed = view.text();
  assert.match(collapsed, /已压缩 4 块 · 约省 160,703 个 token/);
  assert.match(collapsed, /已保留媒体消息/);
  assert.doesNotMatch(collapsed, /m00003–m00140/);
  assert.doesNotMatch(collapsed, /billion-context#1188/);

  // Expand to view ranges as separate selectable items, timestamp, and concise media note preserving duplicate order
  await view.pressButton(0);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, true);
  const expanded = view.text();
  const rangeNodes = view.tree.root.findAll(
    (node: ReactTestInstance) => String(node.type) === "Text" && node.props.selectable === true && /^m\d+–m\d+$/.test(String(node.props.children)),
  );
  assert.deepEqual(
    rangeNodes.map((node) => node.props.children),
    ["m00003–m00140", "m00141–m00251", "m00252–m00343", "m00344–m00427"],
  );
  assert.match(expanded, /2026-04-01 09:30:15/);
  assert.match(expanded, /部分媒体压缩后无法恢复，已保留相关消息。各次保留 13、13、12、6 条。/);
  assert.doesNotMatch(expanded, /\b44\b/);
  assert.doesNotMatch(expanded, /billion-context#1188/);

  // Secondary toggle reveals selectable plain-text original notice
  assert.equal(view.buttons().length, 2);
  assert.equal(view.buttons()[1].props.accessibilityLabel, "查看原始通知");
  await view.pressButton(1);
  assert.equal(view.buttons()[1].props.accessibilityLabel, "收起原始通知");
  assert.equal(view.buttons()[1].props.accessibilityState.expanded, true);
  const rawNodes = view.tree.root.findAll(
    (node: ReactTestInstance) => String(node.type) === "Text" && node.props.selectable === true && String(node.props.children).includes("billion-context#1188/#2609"),
  );
  assert.equal(rawNodes.length, 1);
  assert.match(String(rawNodes[0].props.children), /^---/);

  // Hide raw notice again
  await view.pressButton(1);
  assert.doesNotMatch(view.text(), /billion-context#1188/);
});

test("en notice formats singular/plural summaries, omits optional fields cleanly, and handles single media pass", async (t) => {
  const plain = await renderNotice(t, SAMPLE_PLAIN, "en");
  assert.match(plain.text(), /Compressed 1 block · ~12,500 tokens saved/);
  assert.doesNotMatch(plain.text(), /media kept|Extra warnings/);
  await plain.pressButton(0);
  assert.match(plain.text(), /m00010–m00048/);
  assert.match(plain.text(), /2026-04-01 10:05:00/);
  assert.doesNotMatch(plain.text(), /unrecoverable media/);

  const noStamp = await renderNotice(t, SAMPLE_NO_TIMESTAMP, "en");
  await noStamp.pressButton(0);
  assert.match(noStamp.text(), /m00001–m00025/);
  assert.doesNotMatch(noStamp.text(), /Folded at/);

  const singleMedia = await renderNotice(t, SAMPLE_SINGLE_MEDIA, "en");
  assert.match(singleMedia.text(), /Compressed 2 blocks · ~38,400 tokens saved/);
  assert.match(singleMedia.text(), /media kept/);
  await singleMedia.pressButton(0);
  assert.match(singleMedia.text(), /Some media cannot be restored after compression, so 1 message was kept\./);

  const zhSingleMedia = await renderNotice(t, SAMPLE_SINGLE_MEDIA, "zh-CN");
  await zhSingleMedia.pressButton(0);
  assert.match(zhSingleMedia.text(), /部分媒体压缩后无法恢复，已保留 1 条相关消息。/);
});

test("compact mobile hides optional mediaHint visually while keeping accessibilityLabel and extra warning cue", async (t) => {
  const mediaOnly = await renderNotice(t, SAMPLE_WITH_MEDIA, "zh-CN", "complete", true);
  assert.doesNotMatch(mediaOnly.text(), /已保留媒体消息/);
  assert.match(mediaOnly.buttons()[0].props.accessibilityLabel, /已保留媒体消息/);
  await mediaOnly.pressButton(0);
  assert.match(mediaOnly.text(), /部分媒体压缩后无法恢复，已保留相关消息。各次保留 13、13、12、6 条。/);

  const withWarning = await renderNotice(t, SAMPLE_OTHER_WARNING, "zh-CN", "complete", true);
  assert.doesNotMatch(withWarning.text(), /已保留媒体消息/);
  assert.match(withWarning.text(), /含额外警告/);
  assert.match(withWarning.buttons()[0].props.accessibilityLabel, /已保留媒体消息/);
  assert.match(withWarning.buttons()[0].props.accessibilityLabel, /含额外警告/);
});

test("unknown warnings highlight clearly in summary and auto-open the original notice by default", async (t) => {
  const zh = await renderNotice(t, SAMPLE_OTHER_WARNING, "zh-CN");
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, true);
  const zhText = zh.text();
  assert.match(zhText, /含额外警告/);
  assert.match(zhText, /包含其他未识别的警告/);
  assert.match(zhText, /Retained pinned range m00081–m00090/);
  const alerts = zh.tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "alert");
  assert.equal(alerts.length, 1);

  const en = await renderNotice(t, SAMPLE_OTHER_WARNING, "en");
  assert.equal(en.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(en.buttons()[1].props.accessibilityState.expanded, true);
  assert.match(en.text(), /Extra warnings/);
  assert.match(en.text(), /Includes additional unrecognized warnings/);
  assert.match(en.text(), /Retained pinned range m00081–m00090/);
});

test("notice resets disclosure state on item change and supports compact iOS layout without theme fontSize", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const warningItem = run({ item: { type: "assistant_message", text: SAMPLE_OTHER_WARNING }, phase: "complete" })!.items[0];
  const plainItem = run({ item: { type: "assistant_message", text: SAMPLE_PLAIN }, phase: "complete" })!.items[0];
  const renderer = findRenderer(warningItem.kind, warningItem.version);

  const runtime = new PluginTranslationRuntime({ getLocale: () => "zh-CN", subscribe: () => () => {} });
  const Component = renderer.Component as ComponentType<PluginTimelineItemProps>;
  const baseProps = {
    agentId: "agent-mobile",
    theme: {
      colors: {
        surface0: "#fff", surface1: "#f5f5f5", surface2: "#eee", border: "#ddd",
        foreground: "#111", foregroundMuted: "#666", accent: "#096", accentForeground: "#fff",
        statusSuccess: "#096", statusWarning: "#b70", statusDanger: "#c22",
      },
    },
    host: { id: "host-mobile", label: "Mobile" },
    layout: { compact: true, platform: "ios" as const },
    timestamp: new Date("2026-04-01T12:00:00.000Z"),
  };

  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <PluginTranslationProvider runtime={runtime}>
        <Component {...baseProps} item={warningItem} />
      </PluginTranslationProvider>,
    );
  });
  t.after(async () => {
    await act(() => tree.unmount());
    runtime.dispose();
  });

  const buttons = () => tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "button");
  assert.equal(buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(buttons()[1].props.accessibilityState.expanded, true);

  await act(async () => {
    tree.update(
      <PluginTranslationProvider runtime={runtime}>
        <Component {...baseProps} item={plainItem} />
      </PluginTranslationProvider>,
    );
  });
  assert.equal(buttons().length, 1);
  assert.equal(buttons()[0].props.accessibilityState.expanded, false);
});

test("zh-CN acp_status starts collapsed without rendering rows, then expands translated table and raw toggle", async (t) => {
  const view = await renderNotice(t, SAMPLE_STATUS_UNCOMPRESSED, "zh-CN", "streaming");

  // Collapsed state shows only compact summary, never the row list
  assert.equal(view.buttons().length, 1);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, false);
  const collapsed = view.text();
  assert.match(collapsed, /未压缩 62 条消息 · 39\.3K token/);
  assert.doesNotMatch(collapsed, /m00001|无编号|受保护|\[acp-status\]/);

  // Expanded state shows sort order, shown/total, 3-column translated table and raw toggle
  await view.pressButton(0);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, true);
  const expanded = view.text();
  assert.match(expanded, /按时间排序 · 已显示 7 \/ 62/);
  assert.match(expanded, /编号.*类型.*token/);
  assert.match(expanded, /m00001.*文本.*972/);
  assert.match(expanded, /无编号.*文本.*25/);
  assert.match(expanded, /m00003.*执行.*1\.4K/);
  assert.match(expanded, /m00004.*read_file.*2\.1K/);
  assert.match(expanded, /执行 · 受保护.*310/);
  assert.match(expanded, /执行 · 工作记忆.*640/);
  assert.match(expanded, /read_file · 可随范围压缩.*512/);
  assert.doesNotMatch(expanded, /\[acp-status\]/);

  // Secondary toggle reveals selectable original notice
  assert.equal(view.buttons().length, 2);
  assert.equal(view.buttons()[1].props.accessibilityLabel, "查看原始通知");
  await view.pressButton(1);
  assert.equal(view.buttons()[1].props.accessibilityLabel, "收起原始通知");
  const rawNodes = view.tree.root.findAll(
    (node: ReactTestInstance) => String(node.type) === "Text" && node.props.selectable === true && String(node.props.children).includes("[acp-status]"),
  );
  assert.equal(rawNodes.length, 1);
  assert.match(String(rawNodes[0].props.children), /7 of 62 shown\./);

  await view.pressButton(1);
  assert.doesNotMatch(view.text(), /\[acp-status\]/);
});

test("acp_status renders filtered tool/percent and preserves custom tool names in zh-CN and en", async (t) => {
  const zhFiltered = await renderNotice(t, SAMPLE_STATUS_FILTERED, "zh-CN");
  assert.match(zhFiltered.text(), /未压缩 12 条消息 · 16\.5K token · 执行（42%）/);
  assert.doesNotMatch(zhFiltered.text(), /m00010/);
  await zhFiltered.pressButton(0);
  assert.match(zhFiltered.text(), /按大小排序 · 已显示 2 \/ 12 · 执行 占可见 token 的 42%/);
  assert.match(zhFiltered.text(), /m00010.*执行.*8\.2K/);

  const enFiltered = await renderNotice(t, SAMPLE_STATUS_FILTERED, "en");
  assert.match(enFiltered.text(), /12 uncompressed messages · 16\.5K tokens · exec \(42%\)/);
  await enFiltered.pressButton(0);
  assert.match(enFiltered.text(), /Sorted by size · Showing 2 \/ 12 · exec is 42% of visible tokens/);

  const enCustom = await renderNotice(t, SAMPLE_STATUS_CUSTOM_FILTER, "en");
  assert.match(enCustom.text(), /1 uncompressed message · 4\.5K tokens · read_file \(15%\)/);
  assert.equal(enCustom.buttons()[0].findAll((node: ReactTestInstance) => node.props.numberOfLines === 1).length, 1);
  await enCustom.pressButton(0);
  assert.match(enCustom.text(), /Sorted by age · Showing 1 \/ 1 · read_file is 15% of visible tokens/);
  assert.match(enCustom.text(), /m00020.*read_file.*4\.5K/);

  // Compact narrow screens keep legacy message list single-line while preserving full accessibilityLabel and raw text
  const compactEnLegacy = await renderNotice(t, SAMPLE_STATUS_UNCOMPRESSED, "en", "complete", true);
  assert.equal(compactEnLegacy.buttons()[0].findAll((node: ReactTestInstance) => node.props.numberOfLines === 1).length, 1);
  assert.equal(compactEnLegacy.text(), "62 uncompressed · 39.3K tokens");
  assert.equal(compactEnLegacy.buttons()[0].props.accessibilityLabel, "62 uncompressed messages · 39.3K tokens");
  await compactEnLegacy.pressButton(0);
  await compactEnLegacy.pressButton(1);
  assert.match(compactEnLegacy.text(), /7 of 62 shown\./);

  const compactEnFiltered = await renderNotice(t, SAMPLE_STATUS_FILTERED, "en", "complete", true);
  assert.equal(compactEnFiltered.buttons()[0].findAll((node: ReactTestInstance) => node.props.numberOfLines === 1).length, 1);
  assert.equal(compactEnFiltered.text(), "12 uncompressed · 16.5K tokens");
  assert.equal(compactEnFiltered.buttons()[0].props.accessibilityLabel, "12 uncompressed messages · 16.5K tokens · exec (42%)");

  const compactZhFiltered = await renderNotice(t, SAMPLE_STATUS_FILTERED, "zh-CN", "complete", true);
  assert.equal(compactZhFiltered.buttons()[0].findAll((node: ReactTestInstance) => node.props.numberOfLines === 1).length, 1);
  assert.equal(compactZhFiltered.text(), "未压缩 12 条 · 16.5K token");
  assert.equal(compactZhFiltered.buttons()[0].props.accessibilityLabel, "未压缩 12 条消息 · 16.5K token · 执行（42%）");
});

test("acp_status uncompressed ranges render single-line collapsed in zh-CN/en and narrow compact mode, separate visible/protected/remaining ranges, and toggle raw text", async (t) => {
  for (const phase of ["streaming", "complete"] as const) {
    for (const locale of ["zh-CN", "en"] as const) {
      const en = locale === "en";
      for (const compact of [false, true]) {
        const raw = phase === "complete"
          ? SAMPLE_STATUS_RANGES.replaceAll("\n", "\r\n")
          : SAMPLE_STATUS_RANGES;
        const { transformer, findRenderer } = mountClient(t);
        const result = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
          item: { type: "assistant_message", text: raw },
          phase,
        });
        assert.ok(result);
        assert.equal(result.items.length, 1);
        const [item] = result.items;
        assert.equal(item.type, "plugin");
        assert.equal(item.kind, "status-notice");
        assert.equal(item.version, 1);

        const view = await renderPluginItem(t, item.kind, item.version, item.data, locale, {
          compact,
          platform: compact ? "ios" : "web",
          omitFontSize: compact,
          light: compact,
          findRenderer,
        });

        // Collapsed single-line header: separates visible and protected, never calls protected rows compressible, no raw English leakage
        assert.equal(view.buttons().length, 1);
        const [header] = view.buttons();
        assert.equal(header.props.accessibilityState.expanded, false);
        assert.equal(header.props["aria-expanded"], false);
        assert.equal(header.findAll((node: ReactTestInstance) => node.props.numberOfLines === 1).length, 1);

        const expectedFullLabel = en
          ? "520 visible uncompressed messages · 184.6K tokens · 36 ranges · 19 protected"
          : "未压缩 520 条可见消息 · 184.6K token · 36 段范围 · 19 条受保护";
        const expectedVisibleTitle = compact
          ? (en ? "520 visible · 184.6K tokens" : "未压缩 520 条 · 184.6K token")
          : expectedFullLabel;
        assert.equal(header.props.accessibilityLabel, expectedFullLabel);
        assert.equal(view.text(), expectedVisibleTitle);
        assert.doesNotMatch(view.text(), /539|m04120|UNCOMPRESSED|UNREFED|protectedTools|To fold|\[acp-status\]/);
        assert.doesNotMatch(view.text(), /可压缩|compressible/i);

        // Expand details: visible ranges with reported counts (47 msgs for m04120–m04165, not 46), remaining ranges, and separate protected section
        await view.pressButton(0);
        assert.equal(view.buttons().length, 2);
        assert.equal(view.buttons()[0].props.accessibilityState.expanded, true);
        assert.equal(view.buttons()[1].props.accessibilityState.expanded, false);
        assert.equal(view.buttons()[1].props.accessibilityLabel, en ? "Show original notice" : "查看原始通知");

        const expanded = view.text();
        if (en) {
          assert.match(expanded, /Sorted by size · 520 visible messages · 19 protected \(unrefed\)/);
          assert.match(expanded, /Uncompressed rangesShowing 5 \/ 36/);
          assert.match(expanded, /m04120–m0416535\.5K47 msgstext · 756\/msg/);
          assert.match(expanded, /m03810–m0394021\.4K22 msgsexec · 973\/msg/);
          assert.match(expanded, /m01900–m019309\.8K12 msgsdefault_api:read_file · 817\/msg/);
          assert.match(expanded, /m011109201 msgtext/);
          assert.match(expanded, /31 more ranges not shown/);
          assert.match(expanded, /Protected rows \(unrefed\)19 msgs · 7\.4K/);
          assert.match(expanded, /Protected rows have no m-ref to cite and cannot be folded by name\./);
          assert.match(expanded, /Hard protection · 19 msgs · 7\.4KUnrecoverable media or protected tool output/);
        } else {
          assert.match(expanded, /按大小排序 · 可见消息 520 条 · 受保护无编号 19 条/);
          assert.match(expanded, /未压缩范围已列 5 \/ 36 段/);
          assert.match(expanded, /m04120–m0416535\.5K47 条消息文本 · 均 756\/条/);
          assert.match(expanded, /m03810–m0394021\.4K22 条消息执行 · 均 973\/条/);
          assert.match(expanded, /m01900–m019309\.8K12 条消息default_api:read_file · 均 817\/条/);
          assert.match(expanded, /m011109201 条消息文本/);
          assert.match(expanded, /另有 31 段范围未列出/);
          assert.match(expanded, /受保护行（无编号）19 条 · 7\.4K/);
          assert.match(expanded, /这些受保护行没有可引用的编号，不能按范围名称折叠。/);
          assert.match(expanded, /硬保护 · 19 条 · 7\.4K不可恢复的媒体或受保护工具输出/);
        }
        assert.doesNotMatch(expanded, /46 msgs|46 条消息|To fold one of|\[acp-status\]|UNREFED MESSAGES|protectedTools/);
        assert.doesNotMatch(expanded, /可压缩|compressible/i);

        const selectableRefs = view.tree.root
          .findAll((node: ReactTestInstance) => String(node.type) === "Text" && node.props.selectable === true)
          .map((node) => String(node.props.children));
        assert.ok(selectableRefs.includes("m04120–m04165"));
        assert.ok(selectableRefs.includes("m01110"));

        // Toggle original notice on and off, preserving verbatim upstream text including <summary markdown>
        await view.pressButton(1);
        assert.equal(view.buttons()[1].props.accessibilityState.expanded, true);
        assert.equal(view.buttons()[1].props.accessibilityLabel, en ? "Hide original notice" : "收起原始通知");
        const rawNodes = view.tree.root.findAll(
          (node: ReactTestInstance) =>
            String(node.type) === "Text"
            && node.props.selectable === true
            && String(node.props.children) === raw.trim(),
        );
        assert.equal(rawNodes.length, 1);
        assert.ok(String(rawNodes[0].props.children).includes("<summary markdown>"));

        await view.pressButton(1);
        assert.doesNotMatch(view.text(), /To fold one of|\[acp-status\]/);
        await view.pressButton(0);
        assert.equal(view.buttons().length, 1);
        assert.equal(view.text(), expectedVisibleTitle);
      }
    }
  }
});

test("acp_status renders not-foldable flags, summary nodes, compress receipts, empty states, and resets when switching between messages and ranges", async (t) => {
  const richRaw = [
    "[acp-status]",
    "UNCOMPRESSED — 12.6K | 5 visible messages + 8 unrefed",
    "",
    "Sorted by time",
    "",
    "  m00500–m00504  (5 msgs, 7.2K (1440/msg)) exec  ⚠ not foldable: protected zone only",
    "",
    '  To fold one of the ranges above: compress({ content: "m00150–m00220 optional topic\\n<summary markdown>" })',
    "",
    "ALREADY-COMPRESSED SUMMARY NODES — 3 node(s), 4.5K",
    "  b1 (T1) 1.5K · b2 (T1) 1.6K",
    '  ... and 1 more nodes (scope:"compressed" lists every block)',
    "  These are block summaries already in the view — plain m-ref ranges do not fold them; only tier distillation (block-ID boundaries) does.",
    '  Tier distillation is actionable now: compress({ content: "b1–b3 optional topic\\nsummary markdown..." }) merges those tier-1 blocks into one tier-2 block.',
    "",
    "UNREFED MESSAGES — 8 msg(s), 5.4K (protected rows — no m-ref to cite; cannot be folded by name)",
    "  compress: 3 exchange(s), 3.1K — pinned compress receipts: 2 newest = working memory; the 1 older exchange(s) are consumed by any fold that spans their position (cite the refs on either side)",
    "  other: 2 msg(s), 2.3K — hard protection (unrecoverable media / protectedTools)",
    "[/acp-status]",
  ].join("\n");

  const zhRich = await renderNotice(t, richRaw, "zh-CN");
  assert.equal(zhRich.text(), "未压缩 5 条可见消息 · 12.6K token · 1 段范围 · 8 条受保护 · 3 个摘要节点");
  await zhRich.pressButton(0);
  const zhText = zhRich.text();
  assert.match(zhText, /不可折叠（仅含受保护区）/);
  assert.match(zhText, /已压缩摘要节点3 个节点 · 4\.5K/);
  assert.match(zhText, /b1 \(T1\) 1\.5Kb2 \(T1\) 1\.6K/);
  assert.match(zhText, /另有 1 个节点未列出/);
  assert.match(zhText, /当前可执行层级蒸馏。/);
  assert.match(zhText, /压缩回执 · 3 组 · 3\.1K最新 2 组为工作记忆，较早 1 组会在跨位置折叠时并入/);
  assert.match(zhText, /硬保护 · 2 条 · 2\.3K/);

  const enRich = await renderNotice(t, richRaw, "en");
  assert.equal(enRich.text(), "5 visible uncompressed messages · 12.6K tokens · 1 range · 8 protected · 3 summary nodes");
  await enRich.pressButton(0);
  const enText = enRich.text();
  assert.match(enText, /not foldable \(protected zone only\)/);
  assert.match(enText, /Already-compressed summary nodes3 nodes · 4\.5K/);
  assert.match(enText, /1 more node not shown/);
  assert.match(enText, /Tier distillation is actionable now\./);
  assert.match(enText, /Compress receipts · 3 exchanges · 3\.1K2 newest in working memory\. 1 older exchange folds when spanned/);
  assert.match(enText, /Hard protection · 2 msgs · 2\.3K/);

  // Only-unrefed compact mobile header keeps protected count visible
  const onlyUnrefedRaw = [
    "[acp-status]",
    "UNCOMPRESSED — 2.4K | 0 visible messages + 4 unrefed",
    "",
    "Sorted by size",
    "",
    "  (no raw uncompressed messages)",
    "",
    "UNREFED MESSAGES — 4 msg(s), 2.4K (protected rows — no m-ref to cite; cannot be folded by name)",
    "  other: 4 msg(s), 2.4K — hard protection (unrecoverable media / protectedTools)",
    "[/acp-status]",
  ].join("\n");
  const compactOnlyUnrefedZh = await renderNotice(t, onlyUnrefedRaw, "zh-CN", "complete", true);
  assert.equal(compactOnlyUnrefedZh.text(), "4 条受保护 · 2.4K token");
  await compactOnlyUnrefedZh.pressButton(0);
  assert.match(compactOnlyUnrefedZh.text(), /当前没有常规未压缩消息。/);
  assert.match(compactOnlyUnrefedZh.text(), /硬保护 · 4 条 · 2\.4K/);

  // Switching between legacy message list and new ranges resets disclosure state cleanly
  const { transformer, findRenderer } = mountClient(t);
  const dataFor = (text: string) => {
    const res = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
      item: { type: "assistant_message", text }, phase: "complete",
    });
    assert.ok(res);
    return res.items[0].data;
  };
  const view = await renderPluginItem(t, "status-notice", 1, dataFor(SAMPLE_STATUS_UNCOMPRESSED), "zh-CN", { findRenderer });
  await view.pressButton(0);
  await view.pressButton(1);
  assert.match(view.text(), /7 of 62 shown\./);
  await view.updateData(dataFor(SAMPLE_STATUS_RANGES));
  assert.equal(view.buttons().length, 1);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, false);
  assert.doesNotMatch(view.text(), /7 of 62|m00001|m04120/);
  await view.pressButton(0);
  assert.match(view.text(), /m04120–m04165/);
  await view.updateData(dataFor(SAMPLE_STATUS_UNCOMPRESSED));
  assert.equal(view.buttons().length, 1);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, false);
  assert.match(view.text(), /未压缩 62 条消息 · 39\.3K token/);
});

test("compression notice stays collapsed for protected groups, renders concise counts/refs/anchor/truncation without user excerpts or cross-group sums", async (t) => {
  const baseCompression = {
    raw: SAMPLE_PLAIN, ranges: ["m00010–m00048"], blocks: 1, tokens: 12500,
    foldedAt: "2026-04-01 10:05:00", mediaCounts: [] as number[], hasOtherWarnings: false,
  };

  // Legacy data without protectedGroups remains valid and renders cleanly
  const legacy = await renderPluginItem(t, "compression-notice", 1, baseCompression, "zh-CN");
  assert.equal(legacy.buttons()[0].props.accessibilityState.expanded, false);
  assert.doesNotMatch(legacy.text(), /已保留/);

  // Single group without anchor/laterCount (zh-CN + en singular)
  const singleZh = await renderPluginItem(t, "compression-notice", 1, {
    ...baseCompression, protectedGroups: [{ refs: ["m00012", "m00015"] }],
  }, "zh-CN");
  assert.equal(singleZh.buttons()[0].props.accessibilityState.expanded, false);
  assert.match(singleZh.text(), /已保留 2 条消息/);
  assert.doesNotMatch(singleZh.text(), /m00012|m00015/);
  await singleZh.pressButton(0);
  assert.match(singleZh.text(), /已保留.*m00012.*m00015/);
  assert.doesNotMatch(singleZh.text(), /锚点|截断/);

  const singleEn = await renderPluginItem(t, "compression-notice", 1, {
    ...baseCompression, protectedGroups: [{ refs: ["m00012"] }],
  }, "en");
  assert.match(singleEn.text(), /1 message kept/);

  // End-to-end protected group with historical quote, anchorRef and laterCount (zh-CN + en)
  const anchoredZh = await renderNotice(t, SAMPLE_PROTECTED_END_TO_END, "zh-CN");
  assert.equal(anchoredZh.buttons()[0].props.accessibilityState.expanded, false);
  assert.match(anchoredZh.text(), /已保留 2 条消息（另有 3 条）/);
  assert.doesNotMatch(anchoredZh.text(), /已保留 5 条|PRIVATE_USER_EXCERPT_DO_NOT_SHOW/);
  await anchoredZh.pressButton(0);
  assert.match(anchoredZh.text(), /m00012.*m00015.*锚点 m00010.*范围在边界处截断，另有 3 条后续消息未压缩/);
  assert.doesNotMatch(anchoredZh.text(), /PRIVATE_USER_EXCERPT_DO_NOT_SHOW/);

  const anchoredEn = await renderPluginItem(t, "compression-notice", 1, {
    ...baseCompression, protectedGroups: [{ refs: ["m00012", "m00015"], anchorRef: "m00010", laterCount: 1 }],
  }, "en");
  assert.match(anchoredEn.text(), /2 messages kept \(\+1 later\)/);
  await anchoredEn.pressButton(0);
  assert.match(anchoredEn.text(), /Kept.*Anchor m00010.*Range truncated; 1 later message kept visible/);

  // Multiple protected groups never blindly sum counts across groups
  const multiData = {
    ...baseCompression,
    ranges: ["m00001–m00020", "m00021–m00050"], blocks: 2, tokens: 34000,
    protectedGroups: [
      { refs: ["m00012", "m00015"], anchorRef: "m00010", laterCount: 2 },
      { refs: ["m00040", "m00041", "m00042"] },
    ],
  };
  const multiZh = await renderPluginItem(t, "compression-notice", 1, multiData, "zh-CN");
  assert.equal(multiZh.buttons()[0].props.accessibilityState.expanded, false);
  assert.match(multiZh.text(), /已保留 2 组消息/);
  assert.doesNotMatch(multiZh.text(), /已保留 [57] 条/);
  await multiZh.pressButton(0);
  assert.match(multiZh.text(), /m00012.*m00015.*锚点 m00010.*另有 2 条.*m00040.*m00041.*m00042/);

  const multiEn = await renderPluginItem(t, "compression-notice", 1, multiData, "en");
  assert.match(multiEn.text(), /2 message groups kept/);
  assert.doesNotMatch(multiEn.text(), /5 messages kept/);

  // Compact mobile hides hint visually while keeping accessibilityLabel; unknown warnings still auto-expand
  const compactProtected = await renderPluginItem(t, "compression-notice", 1, {
    ...baseCompression, protectedGroups: [{ refs: ["m00012", "m00015"] }],
  }, "zh-CN", { compact: true, platform: "ios", omitFontSize: true });
  assert.doesNotMatch(compactProtected.text(), /已保留 2 条消息/);
  assert.match(compactProtected.buttons()[0].props.accessibilityLabel, /已保留 2 条消息/);
  await compactProtected.pressButton(0);
  assert.match(compactProtected.text(), /m00012.*m00015/);

  const withUnknown = await renderPluginItem(t, "compression-notice", 1, {
    ...baseCompression, raw: SAMPLE_OTHER_WARNING, mediaCounts: [3], hasOtherWarnings: true,
    protectedGroups: [{ refs: ["m00012", "m00015"] }],
  }, "zh-CN");
  assert.equal(withUnknown.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(withUnknown.buttons()[1].props.accessibilityState.expanded, true);
  assert.match(withUnknown.text(), /含额外警告.*m00012/);
});

test("compression notice stays collapsed for known skipped ranges, separates remaining ranges, deduplicates shared reasons, and toggles raw text", async (t) => {
  // End-to-end zh-CN: 2 dead skipped ranges + protected ref + historical anchor
  const zh = await renderNotice(t, SAMPLE_SKIPPED_DEAD_PROTECTED, "zh-CN", "streaming");
  assert.equal(zh.buttons().length, 1);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(zh.buttons()[0].props["aria-expanded"], false);
  assert.equal(zh.text(), "已压缩 1 块 · 约省 12,345 个 token · 已跳过 2 段 · 已保留 1 条消息");
  assert.equal(
    zh.buttons()[0].props.accessibilityLabel,
    "已压缩 1 块 · 约省 12,345 个 token · 已跳过 2 段 · 已保留 1 条消息",
  );
  assert.doesNotMatch(zh.text(), /含额外警告|m00001–m00009|SYNTHETIC_ANCHOR_EXCERPT_DO_NOT_SHOW|DEAD/);
  assert.equal(zh.tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "alert").length, 0);

  await zh.pressButton(0);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[0].props["aria-expanded"], true);
  const zhExpanded = zh.text();
  assert.match(zhExpanded, /其余范围m00020–m00029已跳过/);
  assert.match(zhExpanded, /已跳过m00001–m00009失效引用 m00009m00010–m00019失效引用 m00010、m00019/);
  const selectableRanges = zh.tree.root.findAll(
    (node: ReactTestInstance) => String(node.type) === "Text" && node.props.selectable === true && /^m\d+–m\d+$/.test(String(node.props.children)),
  );
  assert.deepEqual(
    selectableRanges.map((node) => node.props.children),
    ["m00020–m00029", "m00001–m00009", "m00010–m00019"],
  );
  const deadReasonZh = "消息已被改写或移除，引用失效，无需重试。";
  assert.equal(zhExpanded.split(deadReasonZh).length - 1, 1);
  assert.match(zhExpanded, /时间2026-04-01 10:15:00/);
  assert.match(zhExpanded, /已保留m00028锚点 m00025/);
  assert.doesNotMatch(zhExpanded, /SYNTHETIC_ANCHOR_EXCERPT_DO_NOT_SHOW|DEAD/);

  // Toggle original notice open and closed
  assert.equal(zh.buttons().length, 2);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "查看原始通知");
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, false);
  assert.equal(zh.buttons()[1].props["aria-expanded"], false);
  await zh.pressButton(1);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "收起原始通知");
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[1].props["aria-expanded"], true);
  assert.match(zh.text(), /its refs m00009 are DEAD.*SYNTHETIC_ANCHOR_EXCERPT_DO_NOT_SHOW/);
  await zh.pressButton(1);
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, false);
  assert.equal(zh.buttons()[1].props["aria-expanded"], false);
  assert.doesNotMatch(zh.text(), /are DEAD|SYNTHETIC_ANCHOR_EXCERPT_DO_NOT_SHOW/);

  // End-to-end en: singular/plural refs and ranges
  const en = await renderNotice(t, SAMPLE_SKIPPED_DEAD_PROTECTED, "en");
  assert.equal(en.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(en.text(), "Compressed 1 block · ~12,345 tokens saved · 2 ranges skipped · 1 message kept");
  assert.equal(
    en.buttons()[0].props.accessibilityLabel,
    "Compressed 1 block · ~12,345 tokens saved · 2 ranges skipped · 1 message kept",
  );
  await en.pressButton(0);
  const enExpanded = en.text();
  assert.match(enExpanded, /Remaining rangesm00020–m00029/);
  assert.match(enExpanded, /Skippedm00001–m00009invalid reference m00009m00010–m00019invalid references m00010, m00019/);
  const deadReasonEn = "The client changed or removed these messages. Retrying won’t restore the references.";
  assert.equal(enExpanded.split(deadReasonEn).length - 1, 1);
  assert.match(enExpanded, /Folded at2026-04-01 10:15:00/);
  assert.match(enExpanded, /Keptm00028Anchor m00025/);
  assert.equal(en.buttons()[1].props.accessibilityLabel, "Show original notice");
  await en.pressButton(1);
  assert.equal(en.buttons()[1].props.accessibilityLabel, "Hide original notice");
  assert.match(en.text(), /its refs m00010, m00019 are DEAD/);

  // Singular skipped range & singular token count in en & zh-CN
  const singleSkippedData = {
    raw: SAMPLE_PLAIN,
    ranges: ["m00001–m00009", "m00010–m00048"],
    blocks: 1,
    tokens: 1,
    foldedAt: "2026-04-01 10:05:00",
    mediaCounts: [] as number[],
    skippedRanges: [{ range: "m00001–m00009", reason: "dead" as const, refs: ["m00001"] }],
    hasOtherWarnings: false,
  };
  const singleEn = await renderPluginItem(t, "compression-notice", 1, singleSkippedData, "en");
  assert.equal(singleEn.text(), "Compressed 1 block · ~1 token saved · 1 range skipped");
  assert.equal(
    singleEn.buttons()[0].props.accessibilityLabel,
    "Compressed 1 block · ~1 token saved · 1 range skipped",
  );
  const singleZh = await renderPluginItem(t, "compression-notice", 1, singleSkippedData, "zh-CN");
  assert.equal(singleZh.text(), "已压缩 1 块 · 约省 1 个 token · 已跳过 1 段");
});

test("compression notice distinguishes dead/overlap/consumed reasons, deducts duplicate ranges by occurrence count, handles compact mode and mixed unknown warnings", async (t) => {
  // Duplicate range m00001–m00009 appears twice in header and once as overlap -> one occurrence remains
  const mixedZh = await renderNotice(t, SAMPLE_SKIPPED_MIXED_REASONS, "zh-CN");
  assert.equal(mixedZh.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(mixedZh.text(), "已压缩 2 块 · 约省 24,000 个 token · 已跳过 3 段");
  await mixedZh.pressButton(0);
  const mixedZhText = mixedZh.text();
  assert.match(mixedZhText, /其余范围m00001–m00009m00030–m00039/);
  assert.match(mixedZhText, /m00010–m00019失效引用 m00010消息已被改写或移除，引用失效，无需重试。/);
  assert.match(mixedZhText, /m00001–m00009与前面的范围重叠，已优先处理前面的范围。/);
  assert.match(mixedZhText, /m00020–m00029已被现有压缩块包含，无需重复压缩。/);

  const mixedEn = await renderNotice(t, SAMPLE_SKIPPED_MIXED_REASONS, "en");
  assert.equal(mixedEn.text(), "Compressed 2 blocks · ~24,000 tokens saved · 3 ranges skipped");
  await mixedEn.pressButton(0);
  const mixedEnText = mixedEn.text();
  assert.match(mixedEnText, /Remaining rangesm00001–m00009m00030–m00039/);
  assert.match(mixedEnText, /m00010–m00019invalid reference m00010The client changed or removed these messages\. Retrying won’t restore the references\./);
  assert.match(mixedEnText, /m00001–m00009An earlier range took priority because the ranges overlap\./);
  assert.match(mixedEnText, /m00020–m00029An existing block already covers this content\./);

  // When all header ranges are accounted for by skippedRanges, omit empty remaining-ranges row
  const allSkippedZh = await renderPluginItem(t, "compression-notice", 1, {
    raw: SAMPLE_PLAIN,
    ranges: ["m00001–m00009"],
    blocks: 1,
    tokens: 0,
    foldedAt: "",
    mediaCounts: [] as number[],
    skippedRanges: [{ range: "m00001–m00009", reason: "consumed" as const }],
    hasOtherWarnings: false,
  }, "zh-CN", { compact: true });
  await allSkippedZh.pressButton(0);
  assert.doesNotMatch(allSkippedZh.text(), /其余范围/);
  assert.match(allSkippedZh.text(), /节省约 0 个 token/);
  assert.match(allSkippedZh.text(), /已跳过m00001–m00009已被现有压缩块包含，无需重复压缩。/);

  // Compact narrow screen abbreviates header to blocks + skipped while keeping token savings in accessibilityLabel and expanded details
  const compactZh = await renderNotice(t, SAMPLE_SKIPPED_DEAD_PROTECTED, "zh-CN", "complete", true);
  assert.equal(compactZh.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(compactZh.text(), "已压缩 1 块 · 已跳过 2 段");
  assert.doesNotMatch(compactZh.text(), /12,345|已保留 1 条消息/);
  assert.equal(
    compactZh.buttons()[0].props.accessibilityLabel,
    "已压缩 1 块 · 约省 12,345 个 token · 已跳过 2 段 · 已保留 1 条消息",
  );
  await compactZh.pressButton(0);
  assert.match(compactZh.text(), /节省约 12,345 个 token/);
  assert.match(compactZh.text(), /其余范围m00020–m00029/);
  assert.match(compactZh.text(), /已保留m00028锚点 m00025/);

  const compactEn = await renderPluginItem(t, "compression-notice", 1, {
    raw: SAMPLE_SKIPPED_DEAD_PROTECTED,
    ranges: ["m00001–m00009", "m00010–m00019", "m00020–m00029"],
    blocks: 1,
    tokens: 1,
    foldedAt: "2026-04-01 10:15:00",
    mediaCounts: [] as number[],
    skippedRanges: [
      { range: "m00001–m00009", reason: "dead" as const, refs: ["m00009"] },
      { range: "m00010–m00019", reason: "dead" as const, refs: ["m00010", "m00019"] },
    ],
    protectedGroups: [{ refs: ["m00028"], anchorRef: "m00025" }],
    hasOtherWarnings: false,
  }, "en", { compact: true, platform: "ios", omitFontSize: true, light: true });
  assert.equal(compactEn.text(), "Compressed 1 block · 2 ranges skipped");
  assert.doesNotMatch(compactEn.text(), /token(?:s)? saved|1 message kept/);
  assert.equal(
    compactEn.buttons()[0].props.accessibilityLabel,
    "Compressed 1 block · ~1 token saved · 2 ranges skipped · 1 message kept",
  );
  await compactEn.pressButton(0);
  assert.match(compactEn.text(), /Saved~1 token/);
  assert.match(compactEn.text(), /Remaining rangesm00020–m00029/);

  // Mixed known skipped + media + unknown warning auto-expands with alert and opens original notice
  const mixedWarningZh = await renderNotice(t, SAMPLE_SKIPPED_WITH_UNKNOWN, "zh-CN", "complete", true);
  assert.equal(mixedWarningZh.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(mixedWarningZh.buttons()[0].props["aria-expanded"], true);
  assert.equal(mixedWarningZh.buttons()[1].props.accessibilityState.expanded, true);
  assert.equal(mixedWarningZh.buttons()[1].props["aria-expanded"], true);
  assert.equal(
    mixedWarningZh.buttons()[0].props.accessibilityLabel,
    "已压缩 1 块 · 约省 6,400 个 token · 已跳过 1 段 · 已保留媒体消息 · 含额外警告",
  );
  const mixedWarningText = mixedWarningZh.text();
  assert.match(mixedWarningText, /^已压缩 1 块 · 已跳过 1 段 · 含额外警告/);
  assert.match(mixedWarningText, /节省约 6,400 个 token/);
  assert.match(mixedWarningText, /其余范围m00010–m00019/);
  assert.match(mixedWarningText, /已跳过m00001–m00009失效引用 m00009/);
  assert.match(mixedWarningText, /已保留 2 条相关消息/);
  assert.match(mixedWarningText, /包含其他未识别的警告/);
  assert.match(mixedWarningText, /Custom synthetic notice m00010–m00019 kept for budget review/);
  assert.equal(mixedWarningZh.tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "alert").length, 1);

  const mixedWarningEn = await renderNotice(t, SAMPLE_SKIPPED_WITH_UNKNOWN, "en");
  assert.equal(mixedWarningEn.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(mixedWarningEn.buttons()[1].props.accessibilityState.expanded, true);
  assert.match(mixedWarningEn.text(), /Compressed 1 block · ~6,400 tokens saved · 1 range skipped · media kept · Extra warnings/);
  assert.match(mixedWarningEn.text(), /Custom synthetic notice m00010–m00019 kept for budget review/);
});

test("standalone Gemini 400 thought_signature error uses concise header, expands merged details by default, and keeps raw error collapsed until toggled", async (t) => {
  const zh = await renderNotice(t, SAMPLE_SIGNATURE_ERROR, "zh-CN", "streaming");
  assert.equal(zh.buttons().length, 2);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[0].props.accessibilityLabel, "Gemini 400 错误 · default_api:read_file · 缺少思考签名");
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, false);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "查看原始错误");

  const initialZh = zh.text();
  assert.match(initialZh, /Gemini 400 错误 · 缺少思考签名/);
  assert.match(initialZh, /工具default_api:read_file位置 2/);
  assert.equal(initialZh.split("default_api:read_file").length - 1, 1);
  assert.match(
    initialZh,
    /Gemini 拒绝了缺少思考签名的工具调用。若在压缩后反复出现，可在 \/bili 中关闭本会话的压缩，再重新加载会话。/,
  );
  assert.doesNotMatch(initialZh, /重新打开面板|aistudio\.google\.com/);
  assert.equal(zh.tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "alert").length, 1);

  // Toggle raw error manually and collapse back
  await zh.pressButton(1);
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "收起原始错误");
  const rawNodes = zh.tree.root.findAll(
    (node: ReactTestInstance) =>
      String(node.type) === "Text"
      && node.props.selectable === true
      && String(node.props.children).includes("https://aistudio.google.com/docs/thought-signatures"),
  );
  assert.equal(rawNodes.length, 1);
  await zh.pressButton(1);
  assert.doesNotMatch(zh.text(), /aistudio\.google\.com/);

  // Collapsing header keeps concise 400 error visible without masking it
  await zh.pressButton(0);
  assert.equal(zh.buttons().length, 1);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(zh.text(), "Gemini 400 错误 · 缺少思考签名");

  // English locale and compact iOS layout without theme.fontSize
  const en = await renderNotice(t, SAMPLE_SIGNATURE_ERROR, "en", "complete");
  assert.equal(en.buttons()[0].props.accessibilityLabel, "Gemini 400 error · default_api:read_file · missing thought signature");
  assert.equal(en.buttons()[1].props.accessibilityLabel, "Show original error");
  assert.match(en.text(), /Gemini 400 error · missing thought signature/);
  assert.match(en.text(), /Tooldefault_api:read_fileposition 2/);
  assert.match(
    en.text(),
    /Gemini rejected a tool call missing a thought signature\. If this repeats after compression, turn off compression for this session in \/bili, then reload the session\./,
  );
  assert.doesNotMatch(en.text(), /reopen the panel|aistudio\.google\.com/i);

  const compactIos = await renderPluginItem(t, "signature-notice", 1, {
    raw: SAMPLE_SIGNATURE_ERROR, tool: "default_api:read_file", position: 2,
  }, "zh-CN", { compact: true, platform: "ios", omitFontSize: true });
  assert.equal(compactIos.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(compactIos.buttons()[1].props.accessibilityState.expanded, false);
  assert.match(compactIos.text(), /Gemini 400 错误 · 缺少思考签名.*default_api:read_file.*位置 2/);
});

test("standalone GOOGLE_SIGNED_BATCH_SPLIT local error starts single-line collapsed, explains local interception without false claims, and toggles raw error", async (t) => {
  for (const phase of ["streaming", "complete"] as const) {
    for (const locale of ["zh-CN", "en"] as const) {
      const en = locale === "en";
      for (const compact of [false, true]) {
        const raw = phase === "complete"
          ? SAMPLE_SIGNED_BATCH_SPLIT.replaceAll("\n", "\r\n")
          : SAMPLE_SIGNED_BATCH_SPLIT;
        const { transformer, findRenderer } = mountClient(t);
        const result = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
          item: { type: "assistant_message", text: raw },
          phase,
        });
        assert.ok(result);
        assert.equal(result.items.length, 1);
        const [item] = result.items;
        assert.equal(item.type, "plugin");
        assert.equal(item.kind, "signature-notice");
        assert.equal(item.version, 1);

        const view = await renderPluginItem(t, item.kind, item.version, item.data, locale, {
          compact,
          platform: compact ? "ios" : "web",
          omitFontSize: compact,
          light: compact,
          findRenderer,
        });

        // Collapsed single-line danger card, no details or raw JSON shown
        const expectedTitle = en
          ? "Blocked by Bili · incomplete tool signature"
          : "Bili 已拦截 · 工具调用签名不完整";
        assert.equal(view.buttons().length, 1);
        const [header] = view.buttons();
        assert.equal(header.props.accessibilityState.expanded, false);
        assert.equal(header.props["aria-expanded"], false);
        assert.equal(header.props.accessibilityLabel, expectedTitle);
        assert.equal(header.findAll((node: ReactTestInstance) => node.props.numberOfLines === 1).length, 1);
        assert.equal(view.text(), expectedTitle);
        assert.doesNotMatch(view.text(), /GOOGLE_SIGNED_BATCH_SPLIT|acp-proxy|Gemini|retryable|position|位置/);
        assert.equal(view.tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "alert").length, 0);

        const rootView = view.tree.root.find((node: ReactTestInstance) => String(node.type) === "View");
        const rootStyle = Object.assign(
          {},
          ...(Array.isArray(rootView.props.style) ? rootView.props.style.filter(Boolean) : [rootView.props.style]),
        );
        assert.equal(rootStyle.borderColor, compact ? "#c22" : "#d44");
        const headerIcon = view.tree.root.find(
          (node: ReactTestInstance) => String(node.type) === "Icon" && node.props.name === "AlertTriangle",
        );
        assert.equal(headerIcon.props.color, compact ? "#c22" : "#d44");

        // Expand details: local interception, history preserved, no blind retry, restore batch or check compatible version; no false claims or fake tool/position
        await view.pressButton(0);
        assert.equal(view.buttons().length, 2);
        assert.equal(view.buttons()[0].props.accessibilityState.expanded, true);
        assert.equal(view.buttons()[1].props.accessibilityState.expanded, false);
        assert.equal(view.buttons()[1].props["aria-expanded"], false);
        assert.equal(view.buttons()[1].props.accessibilityLabel, en ? "Show original error" : "查看原始错误");
        assert.equal(view.tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "alert").length, 1);

        const expanded = view.text();
        if (en) {
          assert.match(expanded, /locally without sending it upstream/i);
          assert.match(expanded, /history is preserved/i);
          assert.match(expanded, /missing its signed first call/i);
          assert.match(expanded, /check for a Bili fork update or restore the folded batch before retrying/i);
          assert.doesNotMatch(expanded, /Gemini|rejected|auto[- ]?fix|new conversation|default_api:|position|GOOGLE_SIGNED_BATCH_SPLIT|acp-proxy/i);
          assert.doesNotMatch(expanded, /\bTool\b/);
        } else {
          assert.ok(
            expanded.includes("Bili 在本机拦下了请求，会话历史已保留。压缩后，这组工具调用缺少带签名的首项。请先检查 Bili 兼容版是否有更新，或恢复对应的压缩批次，再重试。"),
          );
          assert.doesNotMatch(expanded, /Gemini|拒绝|自动修复|新会话|重开|default_api:|位置|GOOGLE_SIGNED_BATCH_SPLIT|acp-proxy/);
        }

        // Toggle raw error explicitly
        await view.pressButton(1);
        assert.equal(view.buttons()[1].props.accessibilityState.expanded, true);
        assert.equal(view.buttons()[1].props["aria-expanded"], true);
        assert.equal(view.buttons()[1].props.accessibilityLabel, en ? "Hide original error" : "收起原始错误");
        const rawNodes = view.tree.root.findAll(
          (node: ReactTestInstance) =>
            String(node.type) === "Text"
            && node.props.selectable === true
            && String(node.props.children) === raw.trim(),
        );
        assert.equal(rawNodes.length, 1);

        // Hide raw error and collapse card cleanly
        await view.pressButton(1);
        assert.doesNotMatch(view.text(), /GOOGLE_SIGNED_BATCH_SPLIT|acp-proxy/);
        await view.pressButton(0);
        assert.equal(view.buttons().length, 1);
        assert.equal(view.text(), expectedTitle);
      }
    }
  }
});

test("signature notice resets expanded and raw state when switching between upstream Gemini 400 and local GOOGLE_SIGNED_BATCH_SPLIT", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const dataFor = (text: string) => {
    const result = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
      item: { type: "assistant_message", text },
      phase: "complete",
    });
    assert.ok(result);
    const [item] = result.items;
    assert.equal(item.type, "plugin");
    assert.equal(item.kind, "signature-notice");
    assert.equal(item.version, 1);
    return item.data;
  };

  // Start on upstream Gemini 400 (expanded by default, raw hidden), open raw
  const view = await renderPluginItem(t, "signature-notice", 1, dataFor(SAMPLE_SIGNATURE_ERROR), "zh-CN", { findRenderer });
  assert.equal(view.buttons().length, 2);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(view.buttons()[1].props.accessibilityState.expanded, false);
  await view.pressButton(1);
  assert.equal(view.buttons()[1].props.accessibilityState.expanded, true);
  assert.match(view.text(), /aistudio\.google\.com/);

  // Switch to local GOOGLE_SIGNED_BATCH_SPLIT -> resets to collapsed with no upstream/raw bleed
  await view.updateData(dataFor(SAMPLE_SIGNED_BATCH_SPLIT));
  assert.equal(view.buttons().length, 1);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(view.text(), "Bili 已拦截 · 工具调用签名不完整");
  assert.doesNotMatch(view.text(), /Gemini|default_api:read_file|aistudio\.google\.com|GOOGLE_SIGNED_BATCH_SPLIT/);

  // Expand local and open raw, then switch to another local raw variant -> resets to collapsed
  await view.pressButton(0);
  await view.pressButton(1);
  assert.match(view.text(), /GOOGLE_SIGNED_BATCH_SPLIT/);
  await view.updateData(dataFor(SAMPLE_SIGNED_BATCH_SPLIT.replaceAll("\n", "\r\n")));
  assert.equal(view.buttons().length, 1);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, false);
  assert.doesNotMatch(view.text(), /GOOGLE_SIGNED_BATCH_SPLIT/);

  // Expand local and open raw, then switch back to upstream Gemini 400 -> resets to expanded with raw hidden
  await view.pressButton(0);
  await view.pressButton(1);
  assert.match(view.text(), /GOOGLE_SIGNED_BATCH_SPLIT/);
  await view.updateData(dataFor(SAMPLE_SIGNATURE_ERROR));
  assert.equal(view.buttons().length, 2);
  assert.equal(view.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(view.buttons()[1].props.accessibilityState.expanded, false);
  assert.match(view.text(), /Gemini 400 错误 · 缺少思考签名.*default_api:read_file.*位置 2/);
  assert.doesNotMatch(view.text(), /Bili 已拦截|GOOGLE_SIGNED_BATCH_SPLIT|aistudio\.google\.com/);
});

test("activity blocks notice summarizes compressed blocks, expands topic/nested/generation/age/count/surface/tiers, and toggles raw text", async (t) => {
  const zh = await renderNotice(t, SAMPLE_ACTIVITY_BLOCKS, "zh-CN", "streaming");
  assert.equal(zh.buttons().length, 1);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, false);
  const collapsedZh = zh.text();
  assert.match(collapsedZh, /已压缩 1 个块 · 34\.4K → 1\.2K/);
  assert.doesNotMatch(collapsedZh, /sample title|b2|nested|\[acp-status\]/);

  await zh.pressButton(0);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, true);
  const expandedZh = zh.text();
  assert.match(expandedZh, /环境.*pack=default \| host=billion-context 0\.1\.219 \(a1b2c3d4\)/);
  assert.match(expandedZh, /b2.*T1.*34\.4K → 1\.2K/);
  assert.match(expandedZh, /主题 sample title/);
  assert.match(expandedZh, /48 条消息 · 已保留 2 轮 · 新块 · 嵌套 b1/);
  assert.doesNotMatch(expandedZh, /存活|代次|\[acp-status\]/);

  assert.equal(zh.buttons().length, 2);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "查看原始通知");
  await zh.pressButton(1);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "收起原始通知");
  const rawNodes = zh.tree.root.findAll(
    (node: ReactTestInstance) =>
      String(node.type) === "Text"
      && node.props.selectable === true
      && String(node.props.children).includes("[acp-status]"),
  );
  assert.equal(rawNodes.length, 1);
  await zh.pressButton(1);
  assert.doesNotMatch(zh.text(), /\[acp-status\]/);

  const en = await renderNotice(t, SAMPLE_ACTIVITY_BLOCKS, "en");
  assert.match(en.text(), /Compressed 1 block · 34\.4K → 1\.2K/);
  await en.pressButton(0);
  assert.match(en.text(), /Surface.*pack=default/);
  assert.match(en.text(), /Topic sample title/);
  assert.match(en.text(), /48 msgs · age 2 · young · nested b1/);
  assert.doesNotMatch(en.text(), /\bgen\b/);

  // Multi-block with tiers, partial rows, long topic, omitted age/generation, light theme and compact iOS
  const longTopic = "Long synthetic topic covering module initialization, state persistence, and retry boundaries across sessions";
  const multiBlocksRaw = [
    "[acp-status]",
    "COMPRESSED — 3 blocks | 98.0K original → 4.2K summary",
    "Tier usage: T1: 60.0K (2 blocks) | T2: 38.0K (1 blocks)",
    "",
    "  b3 (T2)  60.0K→2.5K  90 msgs  age=5 old nested=[b1,b2]",
    `    "${longTopic}"`,
    "  b4 (T1)  38.0K→1.7K  1 msgs",
    '    "compact topic"',
    "",
    "2 of 3 shown.",
    "[/acp-status]",
    "",
  ].join("\n");
  const multiBlocks = {
    kind: "blocks" as const,
    raw: multiBlocksRaw,
    total: 3,
    original: "98.0K",
    summary: "4.2K",
    tiers: "T1: 60.0K (2 blocks) | T2: 38.0K (1 blocks)",
    rows: [
      {
        id: "b3", tier: "T2", original: "60.0K", summary: "2.5K",
        count: 90, age: 5, generation: "old", nested: ["b1", "b2"], topic: longTopic,
      },
      {
        id: "b4", tier: "T1", original: "38.0K", summary: "1.7K",
        count: 1, age: 0, generation: "", nested: [], topic: "compact topic",
      },
    ],
  };
  const lightZh = await renderPluginItem(t, "activity-notice", 1, multiBlocks, "zh-CN", {
    compact: true, platform: "ios", omitFontSize: true, light: true,
  });
  assert.match(lightZh.text(), /已压缩 3 个块 · 98\.0K → 4\.2K/);
  await lightZh.pressButton(0);
  assert.match(lightZh.text(), /已显示 2 \/ 3/);
  assert.match(lightZh.text(), /层级T1 60\.0K（2 个块） · T2 38\.0K（1 个块）/);
  assert.doesNotMatch(lightZh.text(), /\(2 blocks\)|\(1 blocks\)/);
  assert.match(lightZh.text(), new RegExp(longTopic));
  assert.match(lightZh.text(), /90 条消息 · 已保留 5 轮 · 旧块 · 嵌套 b1、b2/);
  assert.match(lightZh.text(), /主题 compact topic1 条消息/);
  assert.doesNotMatch(lightZh.text(), /已保留 0 轮|新块/);
  await lightZh.pressButton(1);
  assert.match(lightZh.text(), /Tier usage: T1: 60\.0K \(2 blocks\) \| T2: 38\.0K \(1 blocks\)/);

  const multiEn = await renderPluginItem(t, "activity-notice", 1, multiBlocks, "en", { light: true });
  assert.match(multiEn.text(), /Compressed 3 blocks · 98\.0K → 4\.2K/);
  await multiEn.pressButton(0);
  assert.match(multiEn.text(), /Showing 2 \/ 3/);
  assert.match(multiEn.text(), /TiersT1 60\.0K \(2 blocks\) · T2 38\.0K \(1 block\)/);
  assert.match(multiEn.text(), /90 msgs · age 5 · old · nested b1, b2/);
  assert.match(multiEn.text(), /Topic compact topic1 msg/);
  assert.doesNotMatch(multiEn.text(), /age 0|\bgen\b/);
});

test("activity search distinguishes block hits from folded originals, clips long queries on narrow screens, and toggles raw text", async (t) => {
  const zhBlocks = await renderNotice(t, SAMPLE_ACTIVITY_SEARCH_BLOCKS, "zh-CN", "streaming");
  assert.equal(zhBlocks.buttons().length, 1);
  assert.equal(zhBlocks.buttons()[0].props.accessibilityState.expanded, false);
  assert.match(zhBlocks.text(), /搜索「example」· 命中 2 个块/);
  await zhBlocks.pressButton(0);
  assert.match(zhBlocks.text(), /查询.*example.*命中.*命中 2 个摘要块/);
  await zhBlocks.pressButton(1);
  assert.match(zhBlocks.text(), /Found 2 block\(s\) for "example":/);

  const zhOriginals = await renderNotice(t, SAMPLE_ACTIVITY_SEARCH_ORIGINALS, "zh-CN");
  assert.match(zhOriginals.text(), /搜索「example」· 仅原文命中 2 条/);
  assert.doesNotMatch(zhOriginals.text(), /命中 2 个块/);
  await zhOriginals.pressButton(0);
  assert.match(zhOriginals.text(), /未命中摘要块，折叠原文命中 2 条/);
  await zhOriginals.pressButton(1);
  assert.match(zhOriginals.text(), /folded original\(s\) match:/);

  const enBlocks = await renderNotice(t, SAMPLE_ACTIVITY_SEARCH_BLOCKS, "en");
  assert.match(enBlocks.text(), /Search “example” · 2 blocks/);
  await enBlocks.pressButton(0);
  assert.match(enBlocks.text(), /Matched 2 summary blocks/);

  const enOriginals = await renderNotice(t, SAMPLE_ACTIVITY_SEARCH_ORIGINALS, "en");
  assert.match(enOriginals.text(), /Search “example” · 2 folded originals/);
  await enOriginals.pressButton(0);
  assert.match(enOriginals.text(), /No summary blocks matched\. 2 folded originals matched\./);

  // Long ASCII and wide CJK queries clip by weighted display width on compact narrow screens while preserving count, accessibilityLabel and expanded details
  const longQuery = "packages/demo-app/src/features/context/compression/long_search_query_name.ts";
  const compactLong = await renderPluginItem(t, "activity-notice", 1, {
    kind: "search",
    raw: `🔍 [ACP] Found 1 block(s) for "${longQuery}":\n`,
    query: longQuery,
    count: 1,
    originals: false,
  }, "zh-CN", { compact: true, platform: "ios", omitFontSize: true, light: true });
  assert.equal(compactLong.text(), "搜索「packages/demo-app…」· 命中 1 个块");
  assert.doesNotMatch(compactLong.text(), /long_search_query_name\.ts/);
  assert.equal(compactLong.buttons()[0].props.accessibilityLabel, `搜索「${longQuery}」· 命中 1 个块`);
  await compactLong.pressButton(0);
  assert.match(compactLong.text(), new RegExp(longQuery.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const cjkLongQuery = "模块搜索路径/".repeat(17);
  const cjkOriginalsRaw = `🔍 [ACP] Found 0 summary block(s) for "${cjkLongQuery}" — but 11 folded original(s) match:\n`;
  const compactZhOriginals = await renderNotice(t, cjkOriginalsRaw, "zh-CN", "complete", true);
  assert.equal(compactZhOriginals.text(), "搜索「模块搜索路径/…」· 仅原文命中 11 条");
  assert.equal(compactZhOriginals.buttons()[0].props.accessibilityLabel, `搜索「${cjkLongQuery}」· 仅原文命中 11 条`);
  await compactZhOriginals.pressButton(0);
  assert.ok(compactZhOriginals.text().includes(cjkLongQuery));

  const compactEnOriginals = await renderNotice(t, cjkOriginalsRaw, "en", "complete", true);
  assert.equal(compactEnOriginals.text(), "Search “模块搜索…” · 11 folded originals");
  assert.equal(compactEnOriginals.buttons()[0].props.accessibilityLabel, `Search “${cjkLongQuery}” · 11 folded originals`);
  await compactEnOriginals.pressButton(0);
  assert.ok(compactEnOriginals.text().includes(cjkLongQuery));

  const compactZhBlocksCjk = await renderNotice(
    t,
    `🔍 [ACP] Found 3 block(s) for "${cjkLongQuery}":\n`,
    "zh-CN",
    "complete",
    true,
  );
  assert.equal(compactZhBlocksCjk.text(), "搜索「模块搜索路径/模块…」· 命中 3 个块");
  assert.equal(compactZhBlocksCjk.buttons()[0].props.accessibilityLabel, `搜索「${cjkLongQuery}」· 命中 3 个块`);

  // English singular for blocks and folded originals
  const enSingleBlock = await renderPluginItem(t, "activity-notice", 1, {
    kind: "search",
    raw: '🔍 [ACP] Found 1 block(s) for "one":\n',
    query: "one",
    count: 1,
    originals: false,
  }, "en");
  assert.match(enSingleBlock.text(), /Search “one” · 1 block$/);
  await enSingleBlock.pressButton(0);
  assert.match(enSingleBlock.text(), /Matched 1 summary block/);

  const enSingleOrig = await renderPluginItem(t, "activity-notice", 1, {
    kind: "search",
    raw: '🔍 [ACP] Found 0 summary block(s) for "one" — but 1 folded original(s) match:\n',
    query: "one",
    count: 1,
    originals: true,
  }, "en");
  assert.match(enSingleOrig.text(), /Search “one” · 1 folded original$/);
  await enSingleOrig.pressButton(0);
  assert.match(enSingleOrig.text(), /No summary blocks matched\. 1 folded original matched\./);
});

test("activity expand notice summarizes block id and count, handles full and ranged restores, and toggles raw text", async (t) => {
  const zh = await renderNotice(t, SAMPLE_ACTIVITY_EXPAND, "zh-CN", "streaming");
  assert.equal(zh.buttons().length, 1);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(zh.text(), "展开块 b2 · 48 条内容");
  await zh.pressButton(0);
  assert.match(zh.text(), /压缩块b2内容48 条/);
  assert.doesNotMatch(zh.text(), /完整内容/);
  await zh.pressButton(1);
  assert.match(zh.text(), /Block b2 content — 48 item\(s\)/);

  const en = await renderNotice(t, SAMPLE_ACTIVITY_EXPAND, "en");
  assert.equal(en.text(), "Expanded block b2 · 48 items");
  await en.pressButton(0);
  assert.match(en.text(), /Blockb2Content48 items/);
  assert.doesNotMatch(en.text(), /full content/);

  const fullExpand = await renderNotice(t, "📤 [ACP] Block b3 content — 1 item(s), full\n", "en");
  assert.equal(fullExpand.text(), "Expanded block b3 · 1 item · full");
  await fullExpand.pressButton(0);
  assert.match(fullExpand.text(), /1 item · full content/);

  const rangedRaw = "📤 [ACP] decompress b5 m00010–m00021: restored 12 item(s) — full content follows\n";
  const desktopRanged = await renderNotice(t, rangedRaw, "zh-CN");
  assert.equal(desktopRanged.text(), "展开块 b5 · 12 条内容 · m00010–m00021");
  await desktopRanged.pressButton(0);
  assert.match(desktopRanged.text(), /12 条 · 完整内容/);
  assert.match(desktopRanged.text(), /范围m00010–m00021/);

  const compactRanged = await renderPluginItem(t, "activity-notice", 1, {
    kind: "expand",
    raw: rangedRaw,
    id: "b5",
    count: 12,
    full: true,
    range: "m00010–m00021",
  }, "en", { compact: true, platform: "ios", omitFontSize: true, light: true });
  assert.doesNotMatch(compactRanged.text(), /m00010–m00021/);
  assert.match(compactRanged.buttons()[0].props.accessibilityLabel, /m00010–m00021/);
  await compactRanged.pressButton(0);
  assert.match(compactRanged.text(), /12 items · full content/);
  assert.match(compactRanged.text(), /Rangem00010–m00021/);
});

test("compression failure notice uses danger tone, starts collapsed, expands concise details without range list, and toggles raw text", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const transformed = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
    item: { type: "assistant_message", text: sampleFailure },
    phase: "complete",
  });
  assert.ok(transformed);
  assert.equal(transformed.items.length, 1);
  const entry = transformed.items[0];
  assert.equal(entry.type, "plugin");
  assert.equal(entry.kind, "failure-notice");
  assert.equal(entry.version, 1);
  const parsed = findRenderer(entry.kind, entry.version).schema.parse(entry.data) as FailureNotice;
  assert.deepEqual(parsed.deadRefs, ["m00018"]);
  assert.equal(parsed.cause, "content-changed");
  assert.ok(parsed.rangeCount >= 2);
  const expectedRange = `${parsed.startRef}–${parsed.endRef}`;

  // Streaming zh-CN: danger styling, collapsed by default, concise single-line header
  const zh = await renderNotice(t, sampleFailure, "zh-CN", "streaming");
  assert.equal(zh.buttons().length, 1);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(zh.buttons()[0].props["aria-expanded"], false);
  assert.equal(zh.buttons()[0].props.accessibilityLabel, "压缩失败 · m00018 已失效");
  assert.equal(zh.text(), "压缩失败 · m00018 已失效");
  assert.doesNotMatch(zh.text(), /Compressible ranges|Context snapshot|Errors:|acp_status/);

  const rootView = zh.tree.root.find((node: ReactTestInstance) => String(node.type) === "View");
  const rootStyle = Object.assign({}, ...(Array.isArray(rootView.props.style) ? rootView.props.style.filter(Boolean) : [rootView.props.style]));
  assert.equal(rootStyle.borderColor, "#d44");
  const headerIcon = zh.tree.root.find((node: ReactTestInstance) => String(node.type) === "Icon" && node.props.name === "AlertTriangle");
  assert.equal(headerIcon.props.color, "#d44");

  // Expand details: range, dead refs, cause, candidate count, advice alert, no big range list, no auto actions
  await zh.pressButton(0);
  assert.equal(zh.buttons().length, 2);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[0].props["aria-expanded"], true);
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, false);
  assert.equal(zh.buttons()[1].props["aria-expanded"], false);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "查看原始通知");

  const expandedZh = zh.text();
  assert.match(expandedZh, new RegExp(`失败范围示例${expectedRange}`));
  assert.match(expandedZh, /失效编号m00018/);
  assert.match(expandedZh, /原因消息已更新，旧编号失效/);
  assert.match(expandedZh, new RegExp(`当时可压缩${parsed.rangeCount.toLocaleString("zh-CN")} 段`));
  assert.match(expandedZh, /请勿重试原范围。运行 acp_status 查看最新可压缩范围。/);
  assert.doesNotMatch(expandedZh, /Compressible ranges|Context snapshot|Errors:|\[tool \d+%/);
  assert.equal(zh.tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "alert").length, 1);

  const selectableMono = zh.tree.root.findAll(
    (node: ReactTestInstance) => String(node.type) === "Text" && node.props.selectable === true,
  ).map((node) => String(node.props.children));
  assert.ok(selectableMono.includes(expectedRange));
  assert.ok(selectableMono.includes("m00018"));

  // Toggle raw notice on and off
  await zh.pressButton(1);
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[1].props["aria-expanded"], true);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "收起原始通知");
  const rawNodes = zh.tree.root.findAll(
    (node: ReactTestInstance) =>
      String(node.type) === "Text"
      && node.props.selectable === true
      && String(node.props.children) === sampleFailure.trim(),
  );
  assert.equal(rawNodes.length, 1);
  await zh.pressButton(1);
  assert.doesNotMatch(zh.text(), /Context snapshot|Errors:/);
  await zh.pressButton(0);
  assert.equal(zh.buttons().length, 1);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, false);

  // Complete (history) en: collapsed by default, expands localized details and toggles raw text
  const en = await renderNotice(t, sampleFailure, "en", "complete");
  assert.equal(en.buttons().length, 1);
  assert.equal(en.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(en.buttons()[0].props.accessibilityLabel, "Compression failed · m00018 invalid");
  assert.equal(en.text(), "Compression failed · m00018 invalid");
  await en.pressButton(0);
  assert.equal(en.buttons().length, 2);
  assert.equal(en.buttons()[1].props.accessibilityLabel, "Show original notice");
  const expandedEn = en.text();
  assert.match(expandedEn, new RegExp(`Example range${expectedRange}`));
  assert.match(expandedEn, /Invalid refm00018/);
  assert.match(expandedEn, /CauseThe messages changed and their old references expired\./);
  assert.match(expandedEn, new RegExp(`Available at failure${parsed.rangeCount.toLocaleString("en")} ranges`));
  assert.match(expandedEn, /Do not retry the original range\. Run acp_status to check the latest compressible ranges\./);
  assert.doesNotMatch(expandedEn, /Compressible ranges|Context snapshot|Errors:/);
  assert.equal(en.tree.root.findAll((node: ReactTestInstance) => node.props.accessibilityRole === "alert").length, 1);
  await en.pressButton(1);
  assert.equal(en.buttons()[1].props.accessibilityLabel, "Hide original notice");
  assert.ok(en.text().includes("Context snapshot"));

  // Verify schema validation passes directly through registered renderer
  assert.equal(findRenderer("failure-notice", 1).schema.safeParse(parsed).success, true);
});

test("compression failure notice keeps multi-ref headers compact and handles zero candidates and other causes", async (t) => {
  const multiFailure = {
    raw: sampleFailure,
    startRef: "m00018",
    endRef: "m00030",
    deadRefs: ["m00018", "m00021", "m00025", "m00030"],
    cause: "substrate-destruction",
    rangeCount: 0,
  };

  // Wide zh-CN: header avoids crowding all refs, details list every dead ref and zero candidates
  const wideZh = await renderPluginItem(t, "failure-notice", 1, multiFailure, "zh-CN");
  assert.equal(wideZh.text(), "压缩失败 · m00018 等 4 个已失效");
  assert.doesNotMatch(wideZh.text(), /m00021|m00025|m00030/);
  await wideZh.pressButton(0);
  assert.match(wideZh.text(), /失败范围示例m00018–m00030/);
  assert.match(wideZh.text(), /失效编号m00018、m00021、m00025、m00030/);
  assert.match(wideZh.text(), /原因会话历史已被改写或外部压缩，旧编号失效/);
  assert.match(wideZh.text(), /当时可压缩0 段(?!（)/);

  // Compact narrow zh-CN on iOS light theme without theme.fontSize
  const compactZh = await renderPluginItem(t, "failure-notice", 1, multiFailure, "zh-CN", {
    compact: true, platform: "ios", omitFontSize: true, light: true,
  });
  assert.equal(compactZh.text(), "压缩失败 · 4 个编号已失效");
  assert.equal(compactZh.buttons()[0].props.accessibilityLabel, "压缩失败 · m00018 等 4 个已失效");
  const lightRoot = compactZh.tree.root.find((node: ReactTestInstance) => String(node.type) === "View");
  const lightStyle = Object.assign({}, ...(Array.isArray(lightRoot.props.style) ? lightRoot.props.style.filter(Boolean) : [lightRoot.props.style]));
  assert.equal(lightStyle.borderColor, "#c22");

  // Wide and compact en
  const wideEn = await renderPluginItem(t, "failure-notice", 1, multiFailure, "en");
  assert.equal(wideEn.text(), "Compression failed · m00018 (4 invalid)");
  assert.doesNotMatch(wideEn.text(), /m00021|m00025|m00030/);
  await wideEn.pressButton(0);
  assert.match(wideEn.text(), /Invalid refsm00018, m00021, m00025, m00030/);
  assert.match(wideEn.text(), /CauseSession history was rewritten or compacted externally, expiring these references\./);
  assert.match(wideEn.text(), /Available at failure0 ranges(?! \()/);

  const compactEn = await renderPluginItem(t, "failure-notice", 1, multiFailure, "en", { compact: true });
  assert.equal(compactEn.text(), "Compression failed · 4 refs invalid");
  assert.equal(compactEn.buttons()[0].props.accessibilityLabel, "Compression failed · m00018 (4 invalid)");

  // Unknown cause and singular candidate count
  const unknownSingle = {
    raw: sampleFailure,
    startRef: "m00010",
    endRef: "m00018",
    deadRefs: ["m00018"],
    cause: "unknown",
    rangeCount: 1,
  };
  const unknownZh = await renderPluginItem(t, "failure-notice", 1, unknownSingle, "zh-CN");
  await unknownZh.pressButton(0);
  assert.match(unknownZh.text(), /原因消息已被改写或移除，旧编号失效/);
  assert.match(unknownZh.text(), /当时可压缩1 段/);

  const unknownEn = await renderPluginItem(t, "failure-notice", 1, unknownSingle, "en");
  await unknownEn.pressButton(0);
  assert.match(unknownEn.text(), /CauseThe messages were rewritten or removed, expiring these references\./);
  assert.match(unknownEn.text(), /Available at failure1 range(?!s)/);

  // Unrecognized and prototype-named cause codes fall back safely without hitting Object.prototype
  for (const cause of ["history-pruned", "constructor"]) {
    const otherCause = { ...unknownSingle, cause, rangeCount: 3 };
    const otherZh = await renderPluginItem(t, "failure-notice", 1, otherCause, "zh-CN");
    await otherZh.pressButton(0);
    assert.match(otherZh.text(), new RegExp(`原因${cause}（旧编号已失效）`));

    const otherEn = await renderPluginItem(t, "failure-notice", 1, otherCause, "en");
    await otherEn.pressButton(0);
    assert.match(otherEn.text(), new RegExp(`Cause${cause} \\(old references are no longer valid\\)`));
  }
});

test("overview notice renders restrained zh-CN and en summaries, separates billed input from local estimates, explains PCK accurately, and keeps raw collapsed until toggled", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const transformed = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
    item: { type: "assistant_message", text: sampleOverview },
    phase: "complete",
  });
  assert.ok(transformed);
  assert.equal(transformed.items.length, 1);
  const entry = transformed.items[0];
  assert.equal(entry.type, "plugin");
  assert.equal(entry.kind, "overview-notice");
  assert.equal(entry.version, 1);
  const parsed = findRenderer(entry.kind, entry.version).schema.parse(entry.data) as OverviewNotice;
  assert.equal(parsed.raw, sampleOverview);

  // Streaming zh-CN: collapsed single-line header, no raw/details leaked
  const zh = await renderNotice(t, sampleOverview, "zh-CN", "streaming");
  assert.equal(zh.buttons().length, 1);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, false);
  assert.equal(zh.buttons()[0].props["aria-expanded"], false);
  assert.equal(zh.text(), "上下文概览 · 输入 21,457 token · 1 个压缩块 · 1 段可压缩");
  assert.equal(
    zh.buttons()[0].props.accessibilityLabel,
    "上下文概览 · 输入 21,457 token · 1 个压缩块 · 1 段可压缩",
  );
  assert.doesNotMatch(zh.text(), /1303\.8K|b7|m00027–m00028|sqlite|prompt_cache_key|\[acp-status\]/);

  // Expand zh-CN: usage separated from local estimate (no inline ratio 0.0×), breakdown, top tools excluding text, single block without duplicate tokens, natural process stats, concise PCK note
  await zh.pressButton(0);
  assert.equal(zh.buttons().length, 2);
  assert.equal(zh.buttons()[0].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, false);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "查看原始通知");
  const expandedZh = zh.text();
  assert.match(expandedZh, /上游计费输入21,457 token/);
  assert.match(expandedZh, /本地估算1,325,700 token/);
  assert.doesNotMatch(expandedZh, /本地估算视图|比值|0\.0×/);
  assert.match(expandedZh, /上下文构成工具1303\.8K100%文本70%摘要3860%/);
  assert.match(expandedZh, /主要工具命令执行 100%压缩块/);
  assert.match(expandedZh, /压缩块1 个b7T21\.2K → 38616 条消息demo planetarium catalog \(#8046\)/);
  assert.equal(expandedZh.split("1.2K → 386").length - 1, 1);
  assert.match(expandedZh, /可压缩范围1 段m00027–m00028728\.4K2 条消息工具 100% · 文本 0%/);
  assert.match(expandedZh, /本次运行 · 压缩 5 次（约 263K token） · 3 分钟内提醒 0 次/);
  assert.doesNotMatch(expandedZh, /提醒空闲|提醒激活/);
  assert.match(expandedZh, /存储sqlite· billion-context 0\.1\.219/);
  assert.doesNotMatch(expandedZh, /pack=example|a1b2c3d4/);
  assert.match(expandedZh, /默认不自动添加缓存键。仅当网关依赖此键分配请求时才需开启。/);
  assert.doesNotMatch(expandedZh, /；|禁用缓存|关闭缓存|\[acp-status\]|PCK SELF-STAMPING/);

  const selectableZh = zh.tree.root
    .findAll((node: ReactTestInstance) => String(node.type) === "Text" && node.props.selectable === true)
    .map((node) => String(node.props.children));
  assert.ok(selectableZh.includes("b7"));
  assert.ok(selectableZh.includes("demo planetarium catalog (#8046)"));
  assert.ok(selectableZh.includes("m00027–m00028"));
  assert.ok(selectableZh.includes("sqlite"));

  // Raw notice expands only on explicit toggle and preserves full raw text including ratio & surface
  await zh.pressButton(1);
  assert.equal(zh.buttons()[1].props.accessibilityState.expanded, true);
  assert.equal(zh.buttons()[1].props.accessibilityLabel, "收起原始通知");
  const rawNodes = zh.tree.root.findAll(
    (node: ReactTestInstance) =>
      String(node.type) === "Text"
      && node.props.selectable === true
      && String(node.props.children) === sampleOverview.trim(),
  );
  assert.equal(rawNodes.length, 1);
  assert.match(String(rawNodes[0].props.children), /ratio 0\.0×/);
  await zh.pressButton(1);
  assert.doesNotMatch(zh.text(), /\[acp-status\]/);

  // Complete en locale
  const en = await renderNotice(t, sampleOverview, "en", "complete");
  assert.equal(en.buttons().length, 1);
  assert.equal(en.text(), "Context overview · 21,457 input tokens · 1 block · 1 compressible range");
  assert.equal(
    en.buttons()[0].props.accessibilityLabel,
    "Context overview · 21,457 input tokens · 1 block · 1 compressible range",
  );
  await en.pressButton(0);
  const expandedEn = en.text();
  assert.match(expandedEn, /Upstream billed21,457 tokens/);
  assert.match(expandedEn, /Local estimate1,325,700 tokens/);
  assert.doesNotMatch(expandedEn, /ratio|0\.0×/);
  assert.match(expandedEn, /Context breakdownTool1303\.8K100%Text70%Summaries3860%/);
  assert.match(expandedEn, /Top toolsexec 100%Compressed blocks/);
  assert.match(expandedEn, /Compressed blocks1b7T21\.2K → 38616 msgsdemo planetarium catalog \(#8046\)/);
  assert.equal(expandedEn.split("1.2K → 386").length - 1, 1);
  assert.match(expandedEn, /Compressible ranges1 rangem00027–m00028728\.4K2 msgstool 100% · text 0%/);
  assert.match(expandedEn, /This run · 5 commits \(~263K tokens\) · 0 nudges in 3 min/);
  assert.doesNotMatch(expandedEn, /nudge idle|pack=example|a1b2c3d4/);
  assert.match(expandedEn, /Storagesqlite· billion-context 0\.1\.219/);
  assert.match(expandedEn, /Cache keys are not added automatically\. Only enable this if your gateway routes requests by key\./);
  assert.doesNotMatch(expandedEn, /;|cache disabled|caching disabled|\[acp-status\]/i);
  assert.equal(en.buttons()[1].props.accessibilityLabel, "Show original notice");
  await en.pressButton(1);
  assert.equal(en.buttons()[1].props.accessibilityLabel, "Hide original notice");
  assert.ok(en.text().includes("PCK SELF-STAMPING OFF BY DEFAULT"));
});

test("overview notice handles compact narrow screens, bounded non-billed input, omitted optional fields, hour durations, active nudge, and long list toggles", async (t) => {
  // Compact narrow screen on iOS light theme without theme.fontSize keeps overview + input visually and full accessibilityLabel
  const compactZh = await renderNotice(t, sampleOverview, "zh-CN", "complete", true);
  assert.equal(compactZh.text(), "上下文概览 · 输入 21,457 token");
  assert.doesNotMatch(compactZh.text(), /1 个压缩块|1 段可压缩/);
  assert.equal(
    compactZh.buttons()[0].props.accessibilityLabel,
    "上下文概览 · 输入 21,457 token · 1 个压缩块 · 1 段可压缩",
  );

  // Bounded overflow estimate must never be labeled as billed/计费; text-only top tools hides row; idle nudge without analysis hides process row
  const boundedData: OverviewNotice = {
    raw: sampleOverview,
    tool: { tokens: "80.0K", percent: 80 },
    text: { tokens: "15.0K", percent: 15 },
    summaries: { tokens: "5.0K", percent: 5 },
    top: [{ name: "text", percent: 15 }],
    blocks: { total: 0, original: "0", summary: "0", rows: [] },
    billed: { input: 64000, ageMinutes: 5, bounded: true },
    nudge: "idle",
    pckOff: false,
  };
  const boundedZh = await renderPluginItem(t, "overview-notice", 1, boundedData, "zh-CN", {
    compact: true, platform: "ios", omitFontSize: true, light: true,
  });
  assert.equal(boundedZh.text(), "上下文概览 · 估算上限 64,000 token");
  assert.doesNotMatch(boundedZh.text(), /计费/);
  await boundedZh.pressButton(0);
  const boundedZhText = boundedZh.text();
  assert.match(boundedZhText, /溢出估算（上限）64,000 token · 5 分钟前测量/);
  assert.doesNotMatch(boundedZhText, /计费|本地估算|主要工具|压缩块|可压缩范围|本次运行|提醒空闲|存储|缓存键/);

  const boundedEn = await renderPluginItem(t, "overview-notice", 1, boundedData, "en", { light: true });
  assert.equal(boundedEn.text(), "Context overview · Bounded est. 64,000 tokens");
  assert.doesNotMatch(boundedEn.text(), /billed|input/i);
  await boundedEn.pressButton(0);
  assert.match(boundedEn.text(), /Overflow est\. \(bounded\)64,000 tokens · measured 5m ago/);
  assert.doesNotMatch(boundedEn.text(), /Upstream billed|Local estimate|Top tools|Compressed blocks|Compressible ranges|This run|Storage|Cache keys/);

  // Minimal notice hides all absent optional sections cleanly
  const minimalData: OverviewNotice = {
    raw: "[acp-status]\nCONTEXT BREAKDOWN\n  0 tool (0%) | 0 text (0%) | 0 summaries (0%)\n[/acp-status]",
    tool: { tokens: "0", percent: 0 },
    text: { tokens: "0", percent: 0 },
    summaries: { tokens: "0", percent: 0 },
    top: [],
    blocks: { total: 0, original: "0", summary: "0", rows: [] },
    pckOff: false,
  };
  const minimalZh = await renderPluginItem(t, "overview-notice", 1, minimalData, "zh-CN");
  assert.equal(minimalZh.text(), "上下文概览");
  await minimalZh.pressButton(0);
  assert.match(minimalZh.text(), /上下文构成工具00%文本00%摘要00%/);
  assert.doesNotMatch(minimalZh.text(), /上游计费|溢出估算|主要工具|压缩块|可压缩范围|本次运行|存储|缓存键/);

  // Long block & range lists cap at 4 rows by default, multi-block header shows aggregate tokens, hour duration & active nudge render cleanly, long tool/topic stay bounded
  const longToolName = "mcp_workspace_context_inspection_super_long_tool_name";
  const longTopic = "synthetic_unbroken_topic_segment_for_352px_wrapping_verification_case";
  const longData: OverviewNotice = {
    raw: `${sampleOverview}\n`,
    tool: { tokens: "210.0K", percent: 70 },
    text: { tokens: "60.0K", percent: 20 },
    summaries: { tokens: "30.0K", percent: 10 },
    top: [{ name: longToolName, percent: 60 }, { name: "text", percent: 20 }],
    blocks: {
      total: 8,
      original: "120.0K",
      summary: "12.0K",
      rows: [1, 2, 3, 4, 5, 6].map((n) => ({
        id: `b${n}`,
        tier: n === 6 ? "T2" : "T1",
        original: `${n * 10}.0K`,
        summary: `${n}.0K`,
        count: n * 3,
        topic: n === 1 ? longTopic : `synthetic block topic ${n}`,
      })),
    },
    analysis: { commits: 1, injects: 1, duration: "1.5h" },
    nudge: "active",
    ranges: {
      total: 6,
      rows: [1, 2, 3, 4, 5, 6].map((n) => ({
        range: `m0000${n}–m0001${n}`,
        count: n + 1,
        tokens: `${n * 5}.0K`,
        toolPercent: 80,
        textPercent: 20,
        ...(n === 5 ? { users: 2 } : {}),
      })),
    },
    pckOff: false,
  };
  const longZh = await renderPluginItem(t, "overview-notice", 1, longData, "zh-CN");
  assert.equal(longZh.text(), "上下文概览 · 8 个压缩块 · 6 段可压缩");
  await longZh.pressButton(0);
  const longCollapsedLists = longZh.text();
  assert.match(longCollapsedLists, new RegExp(`主要工具${longToolName} 60%压缩块`));
  assert.match(longCollapsedLists, /压缩块8 个（120\.0K → 12\.0K）/);
  assert.match(longCollapsedLists, new RegExp(longTopic));
  assert.match(longCollapsedLists, /synthetic block topic 4/);
  assert.doesNotMatch(longCollapsedLists, /synthetic block topic 5|m00005–m00015/);
  assert.match(longCollapsedLists, /本次运行 · 压缩 1 次 · 1\.5 小时内提醒 1 次 · 已触发压缩提醒/);

  // Buttons: [0] header, [1] show more blocks, [2] show more ranges, [3] raw toggle
  assert.equal(longZh.buttons()[1].props.accessibilityLabel, "展开其余 2 个压缩块");
  assert.equal(longZh.buttons()[2].props.accessibilityLabel, "展开其余 2 段范围");
  await longZh.pressButton(1);
  assert.equal(longZh.buttons()[1].props.accessibilityLabel, "收起压缩块列表");
  assert.match(longZh.text(), /synthetic block topic 6/);
  assert.match(longZh.text(), /已显示 6 \/ 8/);
  await longZh.pressButton(2);
  assert.equal(longZh.buttons()[2].props.accessibilityLabel, "收起范围列表");
  assert.match(longZh.text(), /m00005–m0001525\.0K6 条消息工具 80% · 文本 20% · 含 2 条用户消息/);
  assert.match(longZh.text(), /m00006–m00016/);

  const longEn = await renderPluginItem(t, "overview-notice", 1, longData, "en");
  await longEn.pressButton(0);
  assert.match(longEn.text(), /Compressed blocks8 \(120\.0K → 12\.0K\)/);
  assert.equal(longEn.buttons()[1].props.accessibilityLabel, "Show 2 more blocks");
  assert.equal(longEn.buttons()[2].props.accessibilityLabel, "Show 2 more ranges");
  await longEn.pressButton(1);
  assert.match(longEn.text(), /Showing 6 \/ 8/);
  await longEn.pressButton(2);
  assert.match(longEn.text(), /tool 80% · text 20% · 2 user msgs/);
  assert.match(longEn.text(), /This run · 1 commit · 1 nudge in 1\.5 hr · Nudge active/);
});

test("all six NoticeShell renderers align icon/text columns and row height with Paseo ExpandableBadge without shifting on toggle", async (t) => {
  const flatten = (style: unknown): Record<string, number | string> => {
    const resolved = typeof style === "function" ? style({ pressed: false }) : style;
    const out: Record<string, number | string> = {};
    const visit = (entry: unknown) => {
      if (Array.isArray(entry)) {
        for (const item of entry) visit(item);
      } else if (entry && typeof entry === "object") {
        Object.assign(out, entry);
      }
    };
    visit(resolved);
    return out;
  };

  const measure = (tree: ReactTestRenderer) => {
    const containerNode = tree.root.find((node: ReactTestInstance) => String(node.type) === "View");
    const container = flatten(containerNode.props.style);
    const [headerNode, detailsNode] = containerNode.children as ReactTestInstance[];
    const header = flatten(headerNode.props.style);
    const [iconSlotNode, summaryNode, chevronSlotNode] = headerNode.children as ReactTestInstance[];
    const iconSlot = flatten(iconSlotNode.props.style);
    const [iconNudgeNode] = iconSlotNode.children as ReactTestInstance[];
    const iconNudge = flatten(iconNudgeNode.props.style);
    const [iconNode] = iconNudgeNode.children as ReactTestInstance[];
    const summary = flatten(summaryNode.props.style);
    const chevronSlot = flatten(chevronSlotNode.props.style);

    const marginH = Number(container.marginHorizontal ?? 0);
    const borderW = Number(container.borderWidth ?? 0);
    const padH = Number(header.paddingHorizontal ?? 0);
    const padV = Number(header.paddingVertical ?? 0);
    const slotW = Number(iconSlot.width ?? 0);
    const slotH = Number(iconSlot.height ?? 0);
    const slotGap = Number(iconSlot.marginRight ?? 0) + Number(header.gap ?? 0);
    const nudgeLeft = Number(iconNudge.marginLeft ?? 0);
    const iconSize = Number(iconNode.props.size ?? 0);
    const lineH = Number(summary.lineHeight ?? 0);

    const iconSlotLeft = marginH + borderW + padH;
    const iconCenter = iconSlotLeft + (slotW + nudgeLeft) / 2;
    const textStart = iconSlotLeft + slotW + slotGap;
    const rowHeight = borderW * 2 + padV * 2 + Math.max(slotH, lineH);
    const details = detailsNode ? flatten(detailsNode.props.style) : undefined;
    const detailsStart = details ? marginH + borderW + Number(details.paddingHorizontal ?? 0) : undefined;

    return {
      marginH, padH, iconSize, iconCenter, textStart, rowHeight, detailsStart,
      chevronGap: Number(chevronSlot.marginLeft ?? 0),
    };
  };

  for (const [sample, compact] of [
    [SAMPLE_PLAIN, false],
    [SAMPLE_PLAIN, true],
    [SAMPLE_SKIPPED_DEAD_PROTECTED, false],
    [SAMPLE_SKIPPED_DEAD_PROTECTED, true],
    [SAMPLE_STATUS_UNCOMPRESSED, false],
    [SAMPLE_STATUS_UNCOMPRESSED, true],
    [SAMPLE_STATUS_RANGES, false],
    [SAMPLE_STATUS_RANGES, true],
    [SAMPLE_SIGNATURE_ERROR, false],
    [SAMPLE_SIGNATURE_ERROR, true],
    [SAMPLE_SIGNED_BATCH_SPLIT, false],
    [SAMPLE_SIGNED_BATCH_SPLIT, true],
    [SAMPLE_ACTIVITY_BLOCKS, false],
    [SAMPLE_ACTIVITY_BLOCKS, true],
    [SAMPLE_ACTIVITY_SEARCH_BLOCKS, false],
    [SAMPLE_ACTIVITY_SEARCH_ORIGINALS, true],
    [SAMPLE_ACTIVITY_EXPAND, false],
    [sampleFailure, false],
    [sampleFailure, true],
    [sampleOverview, false],
    [sampleOverview, true],
    [heavyOverview, true],
    [largeOverview, true],
  ] as const) {
    const view = await renderNotice(t, sample, "zh-CN", "complete", compact);
    const before = measure(view.tree);
    assert.equal(before.marginH, -13);
    assert.equal(before.iconSize, 12);
    assert.equal(before.iconCenter, 6.5);
    assert.equal(before.textStart, 22);
    assert.equal(before.rowHeight, 32);
    assert.ok(before.padH >= 8);
    assert.ok(before.chevronGap >= 4);
    if (before.detailsStart !== undefined) assert.equal(before.detailsStart, 0);

    await view.pressButton(0);
    const after = measure(view.tree);
    assert.equal(after.iconCenter, before.iconCenter);
    assert.equal(after.textStart, before.textStart);
    assert.equal(after.rowHeight, before.rowHeight);
    if (after.detailsStart !== undefined) assert.equal(after.detailsStart, 0);
  }
});

const unknownOverview = sampleOverview.replace("STORAGE —",
  "FOLD BASE GENERATION MISMATCH — last compress failure: " + staleCause
  + ". The refs that failed do not exist in this session's current ref space; the Compressible-ranges list above was re-derived from the current view — compress only ranges it lists. If refs keep failing, start a fresh conversation.\n\nSTORAGE —",
).replace("[/acp-status]", "\n" + pathsWarning + "\n[/acp-status]");

const unknownStart = unknownFailure(["m00012", "m00017", "start"]);
const unknownEnd = unknownFailure(["m00012", "m00017", "end"])
  .replace("(2, oldest", "(3, oldest")
  .replace(" Do not repeat", "  m00042–m00047  6 msgs  2.4K [tool 67% | text 33%] · 2 user msgs Do not repeat");

test("compression failure notice resets details and original when switching between DEAD and stale-ref", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const dataFor = (text: string) => {
    const result = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
      item: { type: "assistant_message", text }, phase: "complete",
    });
    assert.ok(result);
    const [item] = result.items;
    assert.equal(item.type, "plugin");
    assert.equal(item.kind, "failure-notice");
    assert.equal(item.version, 1);
    return item.data;
  };
  const view = await renderPluginItem(t, "failure-notice", 1, dataFor(sampleFailure), "zh-CN", { findRenderer });
  for (const [index, raw] of [sampleFailure, unknownStart, sampleFailure].entries()) {
    if (index > 0) await view.updateData(dataFor(raw));
    const dead = raw === sampleFailure;
    const current = dead ? /m00018/ : /m00012/;
    const previous = dead ? /m00012|找不到起点/ : /m00018|已失效/;
    assert.equal(view.buttons().length, 1);
    const header = view.buttons()[0].props;
    assert.equal(header.accessibilityState.expanded, false);
    assert.match(header.accessibilityLabel, current);
    assert.doesNotMatch(header.accessibilityLabel, previous);
    assert.match(view.text(), current);
    assert.doesNotMatch(view.text(), previous);
    await view.pressButton(0);
    assert.doesNotMatch(view.text(), previous);
    assert.doesNotMatch(view.text(), /Context snapshot|Errors:/);
    const toggle = view.buttons().findIndex(b => /原始通知/.test(b.props.accessibilityLabel));
    assert.ok(toggle > 0);
    assert.equal(view.buttons()[toggle].props.accessibilityState.expanded, false);
    await view.pressButton(toggle);
    assert.ok(view.text().includes(raw));
  }
});

for (const phase of ["streaming", "complete"] as const) {
  for (const [scenario, sample] of [["start", unknownStart], ["end", unknownEnd], ["overview", unknownOverview]] as const) {
    test(`unknown refs: ${scenario} renders independently in ${phase} and preserves the original`, async (t) => {
      const { transformer, findRenderer } = mountClient(t);
      const raw = phase === "complete" ? sample.replaceAll("\n", "\r\n") : sample;
      const result = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform({
        item: { type: "assistant_message", text: raw }, phase,
      });
      assert.ok(result);
      assert.equal(result.items.length, 1);
      const [item] = result.items;
      assert.equal(item.type, "plugin");
      assert.equal(item.kind, scenario === "overview" ? "overview-notice" : "failure-notice");
      assert.equal(item.version, 1);
      for (const locale of ["zh-CN", "en"]) {
        const en = locale === "en";
        const compact = phase === "streaming";
        const view = await renderPluginItem(t, item.kind, item.version, item.data, locale, { compact, findRenderer });
        const header = () => view.buttons()[0].props;
        const warning = en ? /Unknown refs/i : /编号不可用/;
        assert.equal(view.buttons().length, 1);
        assert.equal(header().accessibilityState.expanded, false);
        if (scenario === "overview") {
          assert.match(header().accessibilityLabel, warning);
          assert.match(view.text(), warning);
        } else {
          const endpoint = scenario === "start" ? (en ? "start" : "起点") : (en ? "end" : "终点");
          const ref = scenario === "start" ? "m00012" : "m00017";
          const title = new RegExp((en ? "Compression failed.*Unknown " : "压缩失败.*找不到") + endpoint + ".*" + ref, "i");
          assert.match(header().accessibilityLabel, title);
          assert.match(view.text(), compact ? new RegExp(ref) : title);
        }
        assert.doesNotMatch(view.text(), /Context snapshot|FOLD BASE|Errors:|UNRECOGNIZED PATHS/);
        await view.pressButton(0);
        assert.equal(header().accessibilityState.expanded, true);
        const details = view.text();
        assert.doesNotMatch(details, /DEAD|已失效|失效编号|历史损坏|已切换模型|expired|history (?:is )?corrupt|model was switched/i);
        assert.doesNotMatch(details, /Context snapshot|FOLD BASE|Errors:|UNRECOGNIZED PATHS/);
        if (scenario !== "overview") {
          assert.match(details, /acp_status/);
          assert.match(details, en ? /guess|probe/i : /猜|试探/);
          assert.match(details, en ? /retry|repeat|resubmit/i : /重试|重复|重发/);
          const count = scenario === "start" ? 2 : 3;
          assert.match(details, new RegExp(en
            ? `(?:available|ranges?)[^0-9]{0,32}${count}(?![0-9])|${count}\\s*ranges?`
            : `(?:当时|可压缩|可用)[^0-9]{0,16}${count}(?![0-9])|${count}\\s*段`, "i"));
          assert.doesNotMatch(details, /m00003|m00027|m00042/);
        }
        const toggle = view.buttons().findIndex(b => /原始通知|original notice/i.test(b.props.accessibilityLabel));
        assert.ok(toggle > 0);
        await view.pressButton(toggle);
        assert.ok(view.text().includes(raw));
        await view.pressButton(toggle);
        assert.equal(view.text(), details);
        await view.pressButton(0);
        assert.equal(header().accessibilityState.expanded, false);
        assert.equal(view.buttons().length, 1);
      }
    });
  }

  test(`unknown refs: malformed and mixed ${phase} messages pass through`, (t) => {
    const { transformer, findRenderer } = mountClient(t);
    const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
    for (const text of [
      unknownStart.slice(0, -1), unknownEnd.split(" Errors:")[0],
      unknownStart.replace("startId=m00012", "startId=m00016"),
      unknownStart.replace("request=1/1", "request=0/1"),
      unknownStart.replace("Current compressible ranges (use these refs exactly as listed):",
        "Current compressible ranges from the last compression check (use these refs exactly as listed; recheck acp_status if one is rejected):")
        .replace(" unchanged; use only the eligible ranges listed here.", " unchanged."),
      unknownStart.replace("newest message is m00060", "newest message is m00059"),
      unknownEnd.replace("… | range", "… | other"),
      unknownEnd.replace("3, oldest", "2, oldest"),
      unknownEnd.replace(staleCause, "unrecognized cause"),
      unknownOverview.replace(staleCause, "unrecognized cause"),
      unknownOverview.slice(0, -4), "Example\n" + unknownStart, unknownEnd + "\nReply",
      unknownOverview + "\nReply",
    ]) {
      assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined);
    }
    const pair = assertLosslessSequence(
      run, findRenderer, unknownStart + "\n" + unknownOverview, phase,
      ["failure-notice", "overview-notice"],
      "unknownStart followed by unknownOverview",
    );
    assert.equal(pair[0].data.raw, unknownStart);
    assert.equal(pair[1].data.raw, "\n" + unknownOverview);
  });
}

const gardenReceipt = "\n📦 [ACP] Compressed m84321–m84339 → 1 block(s), ~1420 tokens saved.] folded at 2035-04-17 12:34:56";
const gardenTitle = "**Garden trial complete!**";
const gardenBody = "\n\n[Notes](https://example.invalid/notes) for `mint`.\n\n- Basil\n- Sage\n\nSee [results](https://example.invalid/results) for `thyme`.\n";

for (const phase of ["streaming", "complete"] as const) {
  for (const newline of ["\n", "\r\n"]) {
    const ending = newline === "\n" ? "LF" : "CRLF";
    const raw = gardenReceipt.replaceAll("\n", newline);
    const body = gardenBody.replaceAll("\n", newline);
    for (const [gap, title] of [[1, gardenTitle], [2, gardenTitle], [1, "Garden trial complete!"]] as const) {
      test(`timestamped receipt before ${title} (${phase}, ${gap} × ${ending})`, async t => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        const trailing = newline.repeat(gap) + title + body;
        const text = raw + trailing;
        const result = run({ item: { type: "assistant_message", text }, phase });
        assert.ok(result);
        assert.equal(result.items.length, 1);
        const [item] = result.items;
        assert.equal(item.type, "plugin");
        assert.equal(item.kind, "compression-notice");
        assert.equal(item.version, 1);
        const data = findRenderer(item.kind, item.version).schema.parse(item.data) as {
          raw: string; trailingMarkdown: string; leadingMarkdown?: string;
        };
        assert.equal(data.leadingMarkdown, undefined);
        assert.equal(data.raw, raw);
        assert.equal(data.trailingMarkdown, trailing);
        assert.equal(data.raw + data.trailingMarkdown, text);
        const view = await renderPluginItem(t, item.kind, item.version, data, "en", { compact: true, findRenderer });
        for (const [expanded, original, press] of [
          [false, false, null], [true, false, 0], [true, true, 1], [true, false, 1], [false, false, 0],
        ] as const) {
          if (press !== null) await view.pressButton(press);
          const [header, toggle] = view.buttons();
          assert.equal(header.props["aria-expanded"], expanded);
          assert.equal(toggle?.props["aria-expanded"], expanded ? original : undefined);
          const markdown = view.tree.root.findAll(n => String(n.type) === "SdkMarkdown");
          assert.deepEqual(markdown.map(n => n.props.children), [trailing]);
          assert.equal(header.parent!.findAll(n => String(n.type) === "SdkMarkdown").length, 0);
          assert.ok(view.text().endsWith(trailing));
          assert.equal(view.text().split(raw.trim()).length - 1, Number(original));
        }
      });
    }

    test(`ambiguous single newline after receipt remains Markdown (${phase}, ${ending})`, t => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      for (const title of [
        "**Garden trial complete!", "⚠ Error: trial failed",
        gardenTitle + body + "Warning: incomplete",
      ]) {
        const text = raw + newline + title + body;
        assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, title);
      }
      const repeated = raw + newline + gardenTitle + body + raw + newline + gardenTitle + body;
      const items = assertLosslessSequence(
        run, findRenderer, repeated, phase,
        ["compression-notice", "receipt-markdown", "compression-notice", "receipt-markdown"],
        `repeated garden receipt (${ending})`,
      );
      assert.deepEqual(items[1].data, { markdown: newline + gardenTitle + body + newline });
      assert.deepEqual(items[3].data, { markdown: newline + gardenTitle + body });
    });
  }
}

const mediaErrorRanges = ["m81001–m81088", "m81089–m81160", "m81161–m81224", "m81225–m81290"];
const mediaErrorCounts = [14, 9, 5, 2];
const mediaErrorStamp = "2036-08-19 15:42:08";
const mediaErrorReceipt =
  `\n📦 [ACP] Compressed ${mediaErrorRanges.join(", ")} → 4 block(s), ~142860 tokens saved. `
  + mediaErrorCounts.map(MEDIA_WARNING).join("; ")
  + `] folded at ${mediaErrorStamp}`;
const overloadedHead = "[System Error] Selected model is at capacity. Please try a different model.";
const overloadedCode = "code: serverOverloaded";
const overloadedTail = `\n${overloadedHead}\n\n${overloadedCode}`;

for (const phase of ["streaming", "complete"] as const) {
  for (const newline of ["\n", "\r\n"]) {
    const ending = newline === "\n" ? "LF" : "CRLF";
    const raw = mediaErrorReceipt.replaceAll("\n", newline);
    const trailing = overloadedTail.replaceAll("\n", newline);
    const text = raw + trailing;

    for (const locale of ["zh-CN", "en"]) {
      const en = locale === "en";
      for (const compact of [true, false]) {
        const width = compact ? "352" : "775";
        test(`4-pass media receipt before overloaded system error keeps trailing Markdown outside (${phase}, ${ending}, ${locale}, ${width})`, async t => {
          const { transformer, findRenderer } = mountClient(t);
          const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
          const result = run({ item: { type: "assistant_message", text }, phase });
          assert.ok(result, `expected plugin card for ${ending} media receipt + system error`);
          assert.equal(result.items.length, 1);
          const [item] = result.items;
          assert.equal(item.type, "plugin");
          assert.equal(item.kind, "compression-notice");
          assert.equal(item.version, 1);
          const data = findRenderer(item.kind, item.version).schema.parse(item.data) as {
            raw: string;
            leadingMarkdown?: string;
            trailingMarkdown?: string;
            ranges: string[];
            blocks: number;
            tokens: number;
            foldedAt: string;
            mediaCounts: number[];
            skippedRanges?: unknown;
            protectedGroups?: unknown;
            hasOtherWarnings: boolean;
          };
          assert.equal(data.leadingMarkdown, undefined);
          assert.equal(data.raw, raw);
          assert.equal(data.trailingMarkdown, trailing);
          assert.equal(data.raw + data.trailingMarkdown, text);
          assert.deepEqual(data.ranges, mediaErrorRanges);
          assert.equal(data.blocks, 4);
          assert.equal(data.tokens, 142860);
          assert.equal(data.foldedAt, mediaErrorStamp);
          assert.deepEqual(data.mediaCounts, mediaErrorCounts);
          assert.equal(data.skippedRanges, undefined);
          assert.equal(data.protectedGroups, undefined);
          assert.equal(data.hasOtherWarnings, false);

          const summary = en
            ? "Compressed 4 blocks · ~142,860 tokens saved"
            : "已压缩 4 块 · 约省 142,860 个 token";
          const mediaHint = en ? "media kept" : "已保留媒体消息";
          const mediaNote = en
            ? "Some media cannot be restored after compression, so those messages were kept. Reported per pass: 14, 9, 5, 2."
            : "部分媒体压缩后无法恢复，已保留相关消息。各次保留 14、9、5、2 条。";

          for (const light of [false, true]) {
            const view = await renderPluginItem(t, item.kind, item.version, data, locale, { compact, light, findRenderer });
            for (const [expanded, original, press] of [
              [false, false, null], [true, false, 0], [true, true, 1], [true, false, 1], [false, false, 0],
            ] as const) {
              if (press !== null) await view.pressButton(press);
              const [header, toggle] = view.buttons();
              assert.equal(view.buttons().length, expanded ? 2 : 1);
              assert.equal(header.props["aria-expanded"], expanded);
              assert.equal(header.props.accessibilityLabel, `${summary} · ${mediaHint}`);
              assert.equal(toggle?.props["aria-expanded"], expanded ? original : undefined);
              if (expanded) {
                assert.equal(
                  toggle.props.accessibilityLabel,
                  en ? (original ? "Hide original notice" : "Show original notice") : (original ? "收起原始通知" : "查看原始通知"),
                );
              }
              const markdown = view.tree.root.findAll(n => String(n.type) === "SdkMarkdown");
              assert.deepEqual(markdown.map(n => n.props.children), [trailing]);
              assert.equal(header.parent!.findAll(n => String(n.type) === "SdkMarkdown").length, 0);

              const rendered = view.text();
              assert.ok(rendered.endsWith(trailing));
              assert.equal(rendered.split(overloadedHead).length, 2);
              assert.equal(rendered.split(overloadedCode).length, 2);
              assert.ok(rendered.includes(summary));
              if (!compact) assert.ok(rendered.includes(mediaHint));
              else assert.ok(!rendered.slice(0, rendered.length - trailing.length).includes(mediaHint));

              for (const range of mediaErrorRanges) {
                assert.equal(rendered.split(range).length - 1, Number(expanded) + Number(original));
              }
              assert.equal(rendered.split(mediaErrorStamp).length - 1, Number(expanded) + Number(original));
              assert.equal(rendered.includes(mediaNote), expanded);
              assert.equal(rendered.includes("billion-context#1188/#2609"), original);
              assert.equal(rendered.split(raw.trim()).length - 1, Number(original));
              if (expanded) {
                const rangeNodes = view.tree.root.findAll(
                  n => String(n.type) === "Text" && n.props.selectable === true && /^m\d+–m\d+$/.test(String(n.props.children)),
                );
                assert.deepEqual(rangeNodes.map(n => n.props.children), mediaErrorRanges);
              }
              if (original) {
                const rawNodes = view.tree.root.findAll(
                  n => String(n.type) === "Text" && n.props.selectable === true && n.props.children === raw.trim(),
                );
                assert.equal(rawNodes.length, 1);
              }
            }
          }
        });
      }
    }

    test(`ambiguous receipt before system error stays Markdown (${phase}, ${ending})`, t => {
      const { transformer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      for (const candidate of [
        raw.slice(0, -3) + trailing,
        raw.replace(/\] folded at .*$/, "") + trailing,
        raw.replace("] folded at", "; Custom synthetic warning.] folded at") + trailing,
        `Garden${newline}${newline}${text}`,
        `Inline ${raw.trim()}${trailing}`,
        `${text}${newline}[acp-status]`,
        `${text}${newline}${raw}`,
        `${raw}${newline}⚠ Error: trial failed`,
      ]) {
        assert.equal(run({ item: { type: "assistant_message", text: candidate }, phase }), undefined, candidate);
      }
    });
  }
}

const retrievalBase = "RETRIEVAL QUALITY — whole-block restores: 2 total";
const retrievalPrecise = `${retrievalBase}, 1 had a cheaper precise path available (50%)`;
const withRetrieval = (line: string, newline: string) =>
  largeOverview.replace("STORAGE —", `${line}\n\nSTORAGE —`).replaceAll("\n", newline);

for (const [variant, rqLine, expectedRq] of [
  ["base", retrievalBase, { total: 2 }],
  ["precise", retrievalPrecise, { total: 2, precise: 1, percent: 50 }],
] as const) {
  for (const phase of ["streaming", "complete"] as const) {
    for (const locale of ["zh-CN", "en"]) {
      const en = locale === "en";
      const newline = en ? "\r\n" : "\n";
      const ending = en ? "CRLF" : "LF";
      for (const compact of [true, false]) {
        const width = compact ? "352" : "775";
        test(`largeOverview renders retrievalQuality (${variant}, ${phase}, ${locale}, ${ending}, ${width})`, async t => {
          const { transformer, findRenderer } = mountClient(t);
          const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
          const raw = withRetrieval(rqLine, newline);
          const result = run({ item: { type: "assistant_message", text: raw }, phase });
          assert.ok(result, `expected overview-notice for retrievalQuality ${variant}`);
          assert.equal(result.items.length, 1);
          const [item] = result.items;
          assert.equal(item.type, "plugin");
          assert.equal(item.kind, "overview-notice");
          assert.equal(item.version, 1);
          const data = findRenderer(item.kind, item.version).schema.parse(item.data) as OverviewNotice & {
            retrievalQuality?: { total: number; precise?: number; percent?: number };
          };
          assert.equal(data.raw, raw);
          assert.equal(data.storage, "sqlite");
          assert.equal(data.pckOff, true);
          assert.equal(data.blocks.total, 68);
          assert.equal(data.ranges?.total, 4);
          assert.deepEqual(data.retrievalQuality, expectedRq);

          for (const light of [false, true]) {
            const view = await renderPluginItem(t, item.kind, item.version, data, locale, { compact, light, findRenderer });
            const title = view.text();
            const [header] = view.buttons();
            assert.equal(view.buttons().length, 1);
            assert.equal(header.props["aria-expanded"], false);
            assert.equal(header.findAll(n => n.props.numberOfLines === 1).length, 1);
            assert.match(title, en ? /Invalid references · Uncovered history/ : /失效编号 · 未覆盖历史/);
            assert.doesNotMatch(title, /RETRIEVAL QUALITY|whole-block restores|cheaper precise path|整块恢复|\[acp-status\]/);

            await view.pressButton(0);
            const details = view.text().slice(title.length);
            assert.match(
              details,
              en ? /(?:whole-block restores?[\s:：·—-]{0,8}2|2\s+whole-block restores?)/i : /(?:整块恢复[\s:：·—-]{0,8}2|2\s*(?:次)?整块恢复)/,
            );
            if (variant === "precise") {
              assert.match(details, /(?:1[^%\n]{0,28}50%|50%[^%\n]{0,28}1)/);
              if (!en) assert.doesNotMatch(details, /had a cheaper precise path available/);
            } else {
              assert.doesNotMatch(details, /50%/);
            }
            assert.doesNotMatch(details, /RETRIEVAL QUALITY|whole-block restores:|1 had a cheaper precise path available|\[acp-status\]/);
            assert.match(details, en ? /sqlite.*Cache keys/ : /sqlite.*缓存键/);
            assert.match(details, /m04000–m04193.*m04350–m04365/);

            assert.equal(view.buttons()[1].props["aria-expanded"], false);
            await view.pressButton(1);
            assert.match(view.text(), /constellation 30.*30 \/ 68/);
            assert.equal(view.buttons()[2].props["aria-expanded"], false);
            await view.pressButton(2);
            assert.equal(view.buttons()[2].props["aria-expanded"], true);
            assert.equal(view.tree.root.findAll(n => n.props.selectable && n.props.children === raw).length, 1);
            assert.equal(view.text().split(rqLine).length, 2);

            await view.pressButton(2);
            assert.equal(view.buttons()[2].props["aria-expanded"], false);
            assert.doesNotMatch(view.text(), /RETRIEVAL QUALITY|whole-block restores:|1 had a cheaper precise path available|\[acp-status\]/);
            await view.pressButton(0);
            assert.equal(view.buttons().length, 1);
            assert.equal(view.buttons()[0].props["aria-expanded"], false);
            assert.equal(view.text(), title);
          }
        });
      }
    }
  }
}

for (const phase of ["streaming", "complete"] as const) {
  test(`malformed or misordered RETRIEVAL QUALITY sections pass through (${phase})`, t => {
    const { transformer } = mountClient(t);
    const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
    for (const bad of [
      withRetrieval("RETRIEVAL QUALITY — whole-block restores: 0 total", "\n"),
      withRetrieval(`${retrievalBase}, 0 had a cheaper precise path available (0%)`, "\n"),
      withRetrieval(`${retrievalBase}, 3 had a cheaper precise path available (150%)`, "\n"),
      withRetrieval(`${retrievalBase}, 1 had a cheaper precise path available (49%)`, "\n"),
      withRetrieval(`${retrievalBase}, 1 had a cheaper precise path available`, "\n"),
      withRetrieval(`${retrievalBase} extra`, "\n"),
      withRetrieval(retrievalBase.slice(0, -2), "\n"),
      withRetrieval(`${retrievalBase}\n\n${retrievalBase}`, "\n"),
      largeOverview.replace("\n[/acp-status]", `\n\n${retrievalBase}\n[/acp-status]`),
      largeOverview.replace(dead, `${dead}\n${retrievalBase}`),
    ]) {
      assert.equal(run({ item: { type: "assistant_message", text: bad }, phase }), undefined, bad);
    }
  });
}

const historyArchiveSection =
  "PRE-COMPACTION ARCHIVE — 741 block(s): content left the session history (client native compaction or an unannounced history rewrite) and decompress is unavailable.\n"
  + "  741: covered substrate destroyed by unannounced client history rewrite (#2695)\n"
  + "  per-block ids + reasons: acp_status({ archiveDetail: true })";
const historyConflictsStart = historyOverview.indexOf("COMPRESSION CONFLICTS —");
const historyConflictsEnd = historyOverview.indexOf("\n\nPCK SELF");
const historyConflictsBlock = historyOverview.slice(historyConflictsStart, historyConflictsEnd);
const [historyConflictsSection, historyConflictsFix] = historyConflictsBlock.split("\n\nFix (codex):");
const historyConflictsFixFull = "Fix (codex):" + historyConflictsFix;
const historyPathsSection = historyOverview.slice(historyOverview.indexOf("UNRECOGNIZED PATHS"), historyOverview.indexOf("\n[/acp-status]"));
const historyIdLeak = /\bb(?:101|104|2189|2309)\b|orphan-reap|archiveDetail|BILI_CODEX_COMPACT|SUMMARIZATION_PROMPT|PRE-COMPACTION ARCHIVE|COMPRESSION CONFLICTS|\[acp-status\]/;
const historyPathLeak = /\/demo\/stars|\/demo\/moons|GET \/__bili\/stats|docs\/configuration\.md/;

for (const phase of ["streaming", "complete"] as const) {
  for (const locale of ["zh-CN", "en"]) {
    const en = locale === "en";
    const newline = en ? "\r\n" : "\n";
    const ending = en ? "CRLF" : "LF";
    for (const compact of [true, false]) {
      const width = compact ? "352" : "775";
      test(`historyOverview surfaces archive and unconfirmed conflicts without ID/path leaks (${phase}, ${locale}, ${ending}, ${width})`, async t => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        const raw = historyOverview.replaceAll("\n", newline);
        const result = run({ item: { type: "assistant_message", text: raw }, phase });
        assert.ok(result, `expected overview-notice for historyOverview (${ending})`);
        assert.equal(result.items.length, 1);
        const [item] = result.items;
        assert.equal(item.type, "plugin");
        assert.equal(item.kind, "overview-notice");
        assert.equal(item.version, 1);
        const data = findRenderer(item.kind, item.version).schema.parse(item.data) as OverviewNotice;
        assert.equal(data.raw, raw);
        assert.deepEqual(data.archive, { total: 741 });
        assert.deepEqual(data.conflicts, { total: 2, active: 2, historical: 0, reaped: 698 });
        assert.deepEqual(data.unrecognizedPaths, { requests: 5, paths: 2 });
        assert.equal(data.blocks.total, 68);
        assert.equal(data.ranges?.total, 4);
        assert.equal(data.deadRefs?.total, 7);
        assert.equal(data.uncoveredHistory?.messages, 51);
        assert.equal(data.uncoveredHistory?.runs, 9);
        assert.equal(data.billed?.input, 185040);
        assert.equal(data.storage, "sqlite");
        assert.equal(data.pckOff, true);

        const archiveTitle = en ? (compact ? "No archive restore" : "Unrestorable archive") : "归档不可解压";
        const conflictTitle = en ? (compact ? "Conflict cause unclear" : "Conflict cause unconfirmed") : "冲突原因未确认";
        const assertNoLeaks = (text: string) => {
          assert.doesNotMatch(text, historyIdLeak);
          assert.doesNotMatch(text, historyPathLeak);
        };

        for (const light of [false, true]) {
          const view = await renderPluginItem(t, item.kind, item.version, data, locale, { compact, light, findRenderer });
          const collapsedText = view.text();
          const [header] = view.buttons();
          const headerLabel = String(header.props.accessibilityLabel);
          assert.equal(view.buttons().length, 1);
          assert.equal(header.props["aria-expanded"], false);
          assert.equal(header.findAll(n => n.props.numberOfLines === 1).length, 1);
          assert.ok(collapsedText.includes(archiveTitle), collapsedText);
          assert.ok(collapsedText.includes(conflictTitle), collapsedText);
          if (compact) assert.equal(collapsedText, `${archiveTitle} · ${conflictTitle}`);
          assert.match(headerLabel, en ? /Unrestorable archive \(741 blocks\)/ : /归档不可解压（741 块）/);
          assert.match(headerLabel, en ? /Conflict cause unconfirmed \(2 events\)/ : /冲突原因未确认（2 次事件）/);
          assert.match(headerLabel, en ? /Unrecognized paths · Invalid references · Uncovered history/ : /未识别路径 · 失效编号 · 未覆盖历史/);
          assert.match(headerLabel, en ? /185,040 input tokens · 68 blocks · 4 compressible ranges/ : /输入 185,040 token · 68 个压缩块 · 4 段可压缩/);
          assertNoLeaks(headerLabel);
          assertNoLeaks(collapsedText);

          await view.pressButton(0);
          const details = view.text().slice(collapsedText.length);
          assert.equal(view.buttons().length, 3);
          assert.equal(view.buttons()[1].props["aria-expanded"], false);
          assert.equal(view.buttons()[2].props["aria-expanded"], false);
          assert.match(details, en ? /741 archived blocks/ : /741 个归档块/);
          assert.match(details, en ? /cannot restore these archived blocks with decompress/i : /无法用 decompress 恢复这些归档块/);
          assert.match(details, en ? /68 active blocks/ : /68 个压缩块/);
          assert.match(details, en ? /2 events/ : /2 次事件/);
          assert.match(details, en ? /2 in last 7 days · 0 earlier · 698 blocks affected/ : /近 7 天 2 次 · 更早 0 次 · 涉及 698 个块/);
          assert.match(details, en ? /cause is unconfirmed/i : /原因尚未确认/);
          assert.match(details, en ? /do not disable read-only tools/i : /不要仅凭此记录停用只读工具/);
          assert.match(details, en ? /5 requests.*2 (?:unrecognized )?paths/i : /5 个请求.*2 条未识别路径/);
          assert.match(details, en ? /7 references have expired/ : /7 个编号已失效/);
          assert.match(details, /m03002, m03011–m03013, m03018, m03025–m03026/);
          assert.match(details, en ? /51 msgs · 9 runs · ~8\.5K tokens/ : /51 条消息 · 9 段 · ~8\.5K token/);
          assert.match(details, /m04000–m04193.*m04350–m04365/);
          assert.match(details, en ? /sqlite.*Cache keys/ : /sqlite.*缓存键/);
          assertNoLeaks(view.text());

          await view.pressButton(1);
          assert.equal(view.buttons()[1].props["aria-expanded"], true);
          assert.match(view.text(), /constellation 30.*30 \/ 68/);
          assertNoLeaks(view.text());

          await view.pressButton(2);
          assert.equal(view.buttons()[2].props["aria-expanded"], true);
          assert.equal(view.tree.root.findAll(n => n.props.selectable && n.props.children === raw).length, 1);
          await view.pressButton(2);
          assert.equal(view.buttons()[2].props["aria-expanded"], false);
          assertNoLeaks(view.text());

          await view.pressButton(0);
          assert.equal(view.buttons().length, 1);
          assert.equal(view.buttons()[0].props["aria-expanded"], false);
          assert.equal(view.text(), collapsedText);
        }
      });
    }
  }

  test(`malformed or truncated archive and conflict warnings pass through (${phase})`, t => {
    const { transformer, findRenderer } = mountClient(t);
    const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
    const overviewSchema = findRenderer("overview-notice", 1).schema;
    for (const bad of [
      historyOverview.replace(historyArchiveSection, historyArchiveSection.slice(0, -1)),
      historyOverview.replace("741: covered", "740: covered"),
      historyOverview.replaceAll("741", "0"),
      historyOverview.replaceAll("741", "0741"),
      historyOverview.replace("unannounced client history rewrite", "native compaction"),
      historyOverview.replace("  per-block ids", "  b101 — unknown\n  per-block ids"),
      historyOverview.replace(historyArchiveSection, `${historyArchiveSection}\n\n${historyArchiveSection}`),
      historyOverview.replace("STORAGE —", `${historyArchiveSection}\n\nSTORAGE —`),
      historyOverview.replace(historyPathsSection, `${historyPathsSection}\n\n${historyArchiveSection}`),
      historyOverview.replace(historyConflictsFixFull, ""),
      historyOverview.replace(historyConflictsFixFull, historyConflictsFixFull.split("\n")[0]),
      historyOverview.replace("orphan-reap", "third-party-plugin"),
      historyOverview.replace("UNCONFIRMED", "CONFIRMED"),
      historyOverview.replace("2 event(s)", "3 event(s)"),
      historyOverview.replace("2 active · 0 historical", "1 active · 0 historical"),
      historyOverview.replace("2 active · 0 historical", "0 active · 2 historical"),
      historyOverview.replace("697 zombie", "696 zombie"),
      historyOverview.replace("b101, b104", "b101, b101"),
      historyOverview.replace("b2309", "b0"),
      historyOverview.replace("b2309", "b01"),
      historyOverview.replace("2032-02-29", "2031-02-29"),
      historyOverview.replace("21:32:10Z", "24:32:10Z"),
      historyOverview.replace(
        historyConflictsSection,
        historyConflictsSection.replace("Every event above", "  … 1 earlier event(s); full list: the conflicts field of GET /__bili/stats\nEvery event above"),
      ),
      historyOverview.replace(historyConflictsSection, `${historyConflictsSection}\nWARNING`),
      historyOverview.replace(historyConflictsBlock, `${historyConflictsBlock}\n\n${historyConflictsBlock}`),
      historyOverview.replace(historyConflictsBlock, historyConflictsBlock.slice(0, -1)),
      historyOverview.replace(historyPathsSection, `${historyPathsSection}\n\n${historyConflictsBlock}`),
      historyOverview + "\n\nFollow-up",
    ]) {
      assert.equal(run({ item: { type: "assistant_message", text: bad }, phase }), undefined, bad.slice(0, 120));
    }
    const result = run({ item: { type: "assistant_message", text: historyOverview }, phase });
    const item = result?.items[0];
    assert.ok(item?.type === "plugin" && item.kind === "overview-notice");
    const baseData = overviewSchema.parse(item.data) as OverviewNotice;
    for (const invalid of [
      { ...baseData, archive: { total: 0 } },
      { ...baseData, archive: { total: 741, extra: true } },
      { ...baseData, conflicts: { total: 11, active: 11, historical: 0, reaped: 11 } },
      { ...baseData, conflicts: { total: 2, active: 1, historical: 0, reaped: 698 } },
      { ...baseData, conflicts: { total: 2, active: 2, historical: 0, reaped: 1 } },
      { ...baseData, conflicts: { total: 2, active: 2, historical: 0, reaped: 698, extra: 1 } },
    ]) {
      assert.equal(overviewSchema.safeParse(invalid).success, false);
    }
  });
}

const codeReceiptRanges = ["m96201–m96234", "m96240–m96268"];
const codeReceiptStamp = "2035-07-19 11:24:09";
const codeReceiptRaw = `\n📦 [ACP] Compressed ${codeReceiptRanges.join(", ")} → 2 block(s), ~34820 tokens saved.] folded at ${codeReceiptStamp}`;
const codeReceiptSamples = [
  ["prose", "`garden/check.cjs` is ready, and `garden/task` (test `demo/{a,b}`) is running (`job-14`). Waiting before the `size / 1.5×` `test` run."],
  [
    "long-path",
    "`garden/very/long/continuous/path/segment_alpha/segment_beta/segment_gamma/segment_delta/segment_epsilon/check.cjs` is ready, "
      + "and `garden/task/unbroken_identifier_abcdefghijklmnopqrstuvwxyz0123456789` (test `demo/{alpha,beta}`) is running (`job-14`). "
      + "Waiting before the `size / 1.5×` `test` run.",
  ],
  ["zh-prose", "`garden/check.cjs` 已就绪，`garden/task`（测试 `demo/{a,b}`）正在运行（`job-14`），等待 `size / 1.5×` 的 `test` 执行。"],
] as const;

const progressZh = "温室里的第 3 批种子已经完成分组，A/B 两区的记录都已整理完毕。接下来我会核对剩余的 12 份样本，按照每组的发芽时间更新观察表，再把每天的温度和湿度变化整理成图表，方便大家查阅。";
const progressEn = "We sorted 12 trays in zones A/B. The `mint` plot is ready for **round 3**.";
const gardenListZh = [
  "温室育苗进度已达到 100%，接下来分两组养护：", "",
  "1. **薄荷苗床**", "   - 将 `mint-7` 移到 `east` 区。", "   - 标记 **`dew`**。", "",
  "2. **鸢尾花圃**", "   - 在 `iris-8` 旁放置 `gauge`。", "",
  "明早再检查一次土壤湿度。",
].join("\n");
const gardenListEn = [
  "The nursery is at 100% germination. Follow these steps:", "",
  "1. **Mint tray**", "    - Move `mint-7` to `east`.", "    - Mark **`dew`**.",
  "2. **Iris bed**", "    - Set `gauge` beside `iris-8`.", "",
  "Check soil moisture tomorrow morning.",
].join("\n");
const nurseryFiles = ["mint", "lily", "dill", "rose", "basil", "sage"].map(name => name + ".json");
const nurseryHashes = nurseryFiles.map((_, i) => ("abcdef".charAt(i) + i + "ea").repeat(16));
const nurseryEntries = nurseryFiles.map((file, i) =>
  `\`${file}\`：\`${nurseryHashes[i]}\`（${i % 2 ? (i + 3) + " KiB" : "\`pot-" + i + "\`"}）`,
);

for (const phase of ["streaming", "complete"] as const) {
  for (const nl of ["\n", "\r\n"]) {
    const suffix = `${phase}, ${nl === "\n" ? "LF" : "CRLF"}`;
    const raw = nl.repeat(3) + "📦 [ACP] Compressed m87342–m87394 → 1 block(s), ~18427 tokens saved.] folded at 2038-06-18 09:27:45";
    const intro = "Sprout 8 已完成 `meadow` 苗床记录：";
    const closing = "明早再检查 `rain`、`sun` 和 `soil`。";
    const list = nurseryEntries.map(entry => "- " + entry).join(nl);
    const trailing = nl + [intro, list, closing].join(nl + nl);

    test(`unordered nursery records stay intact outside the receipt (${suffix})`, async t => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      for (const marker of ["-", "*", "+"]) {
        for (const body of [
          trailing.replaceAll(nl + "- ", nl + marker + " "),
          nl + "Sprout 8 has two beds:" + nl + nl + marker + " Mint" + nl + marker + " Dill",
        ]) {
          const text = raw + body;
          const result = run({ item: { type: "assistant_message", text }, phase });
          assert.ok(result);
          assert.equal(result.items.length, 1);
          const [item] = result.items;
          assert.equal(item.type, "plugin");
          assert.equal(item.kind, "compression-notice");
          assert.equal(item.version, 1);
          const data = findRenderer(item.kind, item.version).schema.parse(item.data) as CompressionNotice;
          assert.deepEqual(data, {
            raw, trailingMarkdown: body, ranges: ["m87342–m87394"], blocks: 1, tokens: 18427,
            foldedAt: "2038-06-18 09:27:45", mediaCounts: [], hasOtherWarnings: false,
          });
          assert.equal(data.raw + data.trailingMarkdown, text);
          if (body !== trailing) continue;
          for (const locale of ["zh-CN", "en"]) {
            for (const compact of [true, false]) {
              for (const light of [false, true]) {
                const view = await renderPluginItem(t, item.kind, item.version, data, locale, { compact, light, findRenderer });
                for (const [expanded, original, press] of [
                  [false, false, null], [true, false, 0], [true, true, 1], [true, false, 1], [false, false, 0],
                ] as const) {
                  if (press !== null) await view.pressButton(press);
                  const [header, toggle] = view.buttons();
                  assert.equal(view.buttons().length, expanded ? 2 : 1);
                  assert.equal(header.props["aria-expanded"], expanded);
                  assert.equal(toggle?.props["aria-expanded"], expanded ? original : undefined);
                  const markdown = view.tree.root.findAll(n => String(n.type) === "SdkMarkdown");
                  assert.deepEqual(markdown.map(n => n.props.children), [body]);
                  assert.equal(header.parent!.findAll(n => String(n.type) === "SdkMarkdown").length, 0);
                  const visible = view.text();
                  assert.ok(visible.endsWith(body));
                  for (const token of [body, intro, closing, ...nurseryFiles, ...nurseryHashes]) {
                    assert.equal(visible.split(token).length - 1, 1);
                  }
                  assert.equal(visible.split(raw.trim()).length - 1, Number(original));
                }
              }
            }
          }
        }
      }
    });

    test(`ambiguous and unfinished nursery lists stay native (${suffix})`, t => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      const text = raw + trailing;
      for (const bad of [
        raw.slice(0, -1) + trailing, raw + nl + intro + nl + nl + "- Mint",
        "Example:" + text, text.replace(intro, "回执示例："), text.replace(intro, "Diagnostic:"),
        text.replace("] folded", " Unknown detail.] folded"), text.replace("] folded", " " + MEDIA_WARNING(1) + "] folded"),
        text.replace("- ", "1. "), text.replace("- `lily.json`", "2. Mint"), text.replace("- ", "* "),
        text.replace("`meadow`", "`meadow"), text.replace("`soil`", "`soil"), text.replace("`dill.json`", "`dill.json"),
        text.slice(0, text.indexOf(nurseryHashes[3]!) + 11), text.slice(0, text.indexOf("`sage.json`")),
        text + nl + "Warnings: frost", text + nl + "⚠ pending", text + nl + "[acp-status]",
      ]) assert.equal(run({ item: { type: "assistant_message", text: bad }, phase }), undefined, bad);

      const items = assertLosslessSequence(
        run, findRenderer, text + raw, phase,
        ["compression-notice", "receipt-markdown", "compression-notice"],
        `nursery list between receipts (${suffix})`,
      );
      assert.deepEqual(items[1].data, { markdown: trailing + nl.repeat(3) });
      assert.equal(items[0].data.raw, raw);
      assert.equal(items[2].data.raw, raw.trimStart());
    });
  }
}

const progressSamples = [
  ["ordered-zh", gardenListZh, 3],
  ["ordered-en", gardenListEn, 3],
  ["progress-zh", progressZh, 3],
  ["progress-en", progressEn, 3],
  ["progress-digit", "12 trays are ready for the next round!", 0],
  ["progress-single", "两组数据都已保存，下一步核对结果。", 1],
] as const;

for (const [sampleName, sampleBody, leading] of [...codeReceiptSamples, ...progressSamples]) {
  for (const phase of ["streaming", "complete"] as const) {
    for (const newline of ["\n", "\r\n"]) {
      const ending = newline === "\n" ? "LF" : "CRLF";
      const body = sampleBody.replaceAll("\n", newline);
      const trailing = newline + body;
      const raw = leading === undefined ? codeReceiptRaw : newline.repeat(leading) + codeReceiptRaw.trimStart();
      const text = raw + trailing;
      for (const locale of ["zh-CN", "en"]) {
        const en = locale === "en";
        for (const compact of [true, false]) {
          const width = compact ? "352" : "775";
          test(`clean receipt keeps prose outside (${sampleName}, ${phase}, ${ending}, ${locale}, ${width})`, async t => {
            const { transformer, findRenderer } = mountClient(t);
            const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
            const result = run({ item: { type: "assistant_message", text }, phase });
            assert.ok(result, `expected compression-notice for ${sampleName} (${ending})`);
            assert.equal(result.items.length, 1);
            const [item] = result.items;
            assert.equal(item.type, "plugin");
            assert.equal(item.kind, "compression-notice");
            assert.equal(item.version, 1);
            const data = findRenderer(item.kind, item.version).schema.parse(item.data) as CompressionNotice;
            assert.equal(data.leadingMarkdown, undefined);
            assert.equal(data.raw, raw);
            assert.equal(data.trailingMarkdown, trailing);
            assert.equal(data.raw + data.trailingMarkdown, text);
            assert.deepEqual(data.ranges, codeReceiptRanges);
            assert.equal(data.blocks, 2);
            assert.equal(data.tokens, 34820);
            assert.equal(data.foldedAt, codeReceiptStamp);
            assert.deepEqual(data.mediaCounts, []);
            assert.equal(data.skippedRanges, undefined);
            assert.equal(data.protectedGroups, undefined);
            assert.equal(data.hasOtherWarnings, false);

            const summary = en ? "Compressed 2 blocks · ~34,820 tokens saved" : "已压缩 2 块 · 约省 34,820 个 token";
            for (const light of [false, true]) {
              const view = await renderPluginItem(t, item.kind, item.version, data, locale, { compact, light, findRenderer });
              for (const [expanded, original, press] of [
                [false, false, null], [true, false, 0], [true, true, 1], [true, false, 1], [false, false, 0],
              ] as const) {
                if (press !== null) await view.pressButton(press);
                const [header, toggle] = view.buttons();
                assert.equal(view.buttons().length, expanded ? 2 : 1);
                assert.equal(header.props["aria-expanded"], expanded);
                assert.equal(toggle?.props["aria-expanded"], expanded ? original : undefined);
                const markdown = view.tree.root.findAll(n => String(n.type) === "SdkMarkdown");
                assert.deepEqual(markdown.map(n => n.props.children), [trailing]);
                assert.equal(header.parent!.findAll(n => String(n.type) === "SdkMarkdown").length, 0);
                const rendered = view.text();
                assert.ok(rendered.startsWith(summary));
                assert.ok(rendered.endsWith(trailing));
                assert.equal(rendered.split(body).length, 2);
                for (const part of [...codeReceiptRanges, codeReceiptStamp]) {
                  assert.equal(rendered.split(part).length - 1, Number(expanded) + Number(original));
                }
                assert.equal(rendered.split(raw.trim()).length - 1, Number(original));
                if (original) {
                  assert.equal(
                    view.tree.root.findAll(
                      n => String(n.type) === "Text" && n.props.selectable === true && n.props.children === raw.trim(),
                    ).length,
                    1,
                  );
                }
              }
            }
          });
        }
      }
    }
  }
}

for (const phase of ["streaming", "complete"] as const) {
  for (const newline of ["\n", "\r\n"]) {
    const ending = newline === "\n" ? "LF" : "CRLF";
    test(`malformed or truncated inline-code prose and receipts pass through (${phase}, ${ending})`, t => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      const body = codeReceiptSamples[0][1];
      for (const bad of [
        codeReceiptRaw + newline + " " + body,
        codeReceiptRaw + newline + "\t" + body,
        codeReceiptRaw + newline + "> " + body,
        codeReceiptRaw + newline + "`garden/check.cjs is ready.",
        codeReceiptRaw + newline + "`garden/check.cjs` and `job-14 is running.",
        codeReceiptRaw + newline + "`` is ready.",
        codeReceiptRaw + newline + "`   ` is ready.",
        codeReceiptRaw + newline + "`garden/check.cjs`` is ready.",
        codeReceiptRaw + newline + "`garden/check.cjs\\` is ready.",
        codeReceiptRaw + newline + "`garden/check.cjs`",
        codeReceiptRaw + newline + "`garden/check.cjs` / `job-14`.",
        codeReceiptRaw + newline + "`garden/check.cjs`\n\nNext paragraph.",
        codeReceiptRaw + newline + "```js\ncheck()\n```",
        codeReceiptRaw + newline + "`garden/\ncheck.cjs` is ready.",
        codeReceiptRaw + newline + "`garden/check.cjs` example output.",
        codeReceiptRaw + newline + "`garden/check.cjs` 回执示例。",
        codeReceiptRaw + newline + "`garden/check.cjs` failed.",
        codeReceiptRaw + newline + "`garden/check.cjs` warning: stopped.",
        codeReceiptRaw + newline + body + "\n⚠ pending",
        codeReceiptRaw + newline + body + "\n[acp-status]",
        codeReceiptRaw + "\r" + body,
        codeReceiptRaw + newline + body + "\u2028next",
        codeReceiptRaw.slice(0, -3) + newline + body,
        codeReceiptRaw.replace("2035-07-19", "2035-02-29") + newline + body,
        codeReceiptRaw.replace("11:24:09", "24:00:00") + newline + body,
        codeReceiptRaw.replace("] folded at " + codeReceiptStamp, "") + newline + body,
        codeReceiptRaw.replace("] folded at", "; " + MEDIA_WARNING(1) + "] folded at") + newline + body,
        codeReceiptRaw.replace("] folded at", "; Custom synthetic warning.] folded at") + newline + body,
        "Inline " + codeReceiptRaw.trim() + newline + body,
      ]) {
        assert.equal(run({ item: { type: "assistant_message", text: bad }, phase }), undefined, bad);
      }
      const repeated = codeReceiptRaw + "\n" + codeReceiptRaw + newline + body;
      const items = assertLosslessSequence(
        run, findRenderer, repeated, phase,
        ["compression-notice", "compression-notice", "receipt-markdown"],
        `duplicate inline-code receipt (${ending})`,
      );
      assert.deepEqual(items[2].data, { markdown: newline + body });
    });
  }
}

test("adjacent Markdown wrap container is web-only and preserves exact text", async t => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const trailingBody = codeReceiptSamples[1][1];
  const trailingText = codeReceiptRaw + "\n" + trailingBody;
  const leadingBody = "`garden/task/unbroken_identifier_abcdefghijklmnopqrstuvwxyz0123456789` ready.\n";
  const leadingText = leadingBody + codeReceiptRaw.slice(1);

  for (const [label, text, expectedMarkdown] of [
    ["trailing", trailingText, "\n" + trailingBody],
    ["leading", leadingText, leadingBody],
  ] as const) {
    const result = run({ item: { type: "assistant_message", text }, phase: "complete" });
    assert.ok(result, `expected compression-notice for ${label}`);
    const [item] = result.items;
    assert.ok(item?.type === "plugin" && item.kind === "compression-notice");
    const data = findRenderer(item.kind, item.version).schema.parse(item.data) as CompressionNotice;

    for (const platform of ["web", "ios", "android"] as const) {
      const view = await renderPluginItem(t, item.kind, item.version, data, "en", {
        compact: true,
        platform,
        findRenderer,
      });
      const markdownNodes = view.tree.root.findAll(n => String(n.type) === "SdkMarkdown");
      assert.equal(markdownNodes.length, 1);
      const [markdown] = markdownNodes;
      assert.equal(markdown.props.children, expectedMarkdown);
      assert.equal(view.buttons()[0].parent!.findAll(n => String(n.type) === "SdkMarkdown").length, 0);
      const wrapViews = view.tree.root.findAll(
        n => String(n.type) === "View" && n.props.style?.overflowWrap === "anywhere",
      );
      if (platform === "web") {
        assert.equal(wrapViews.length, 1);
        assert.equal(markdown.parent, wrapViews[0]);
        assert.deepEqual(wrapViews[0].props.style, {
          minWidth: 0,
          maxWidth: "100%",
          overflowWrap: "anywhere",
        });
      } else {
        assert.equal(wrapViews.length, 0);
        assert.notEqual(String(markdown.parent?.type), "View");
      }
    }
  }
});

for (const phase of ["streaming", "complete"] as const) {
  for (const nl of ["\n", "\r\n"]) {
    test(`ordinary progress rejects fragments and diagnostics (${phase}, ${nl === "\n" ? "LF" : "CRLF"})`, t => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      const line = codeReceiptRaw.trimStart();
      const raw = nl.repeat(3) + line;
      for (const text of [
        ...[
          "Plain text", "Garden", progressZh.slice(0, -1), "We reviewed `mint today.",
          "Example output follows.", "这是一个回执示例。", "> The trial ended.",
          "Warning: skipped range.", "警告：记录未保存。", "The task failed.",
          "System Error: busy.", overloadedHead, "code: serverOverloaded.",
          progressEn + nl + "Warning: skipped range.", progressZh + nl + "[acp-status]",
        ].map(body => raw + nl + body),
        "> " + line + nl + progressZh,
        "Inline " + line + nl + progressEn,
        raw.slice(0, -1) + nl + progressZh,
        raw.replace("] folded at", "; " + MEDIA_WARNING(1) + "] folded at") + nl + progressEn,
      ]) {
        assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, text);
      }

      const interleaved = assertLosslessSequence(
        run, findRenderer, raw + nl + progressZh + nl + line + nl + progressEn, phase,
        ["compression-notice", "receipt-markdown", "compression-notice", "receipt-markdown"],
        "progressZh + receipt + progressEn",
      );
      assert.deepEqual(interleaved[1].data, { markdown: nl + progressZh + nl });
      assert.deepEqual(interleaved[3].data, { markdown: nl + progressEn });

      const led = assertLosslessSequence(
        run, findRenderer, "Intro." + raw + nl + progressZh, phase,
        ["receipt-markdown", "compression-notice", "receipt-markdown"],
        "Intro. + receipt + progressZh",
      );
      assert.deepEqual(led[0].data, { markdown: "Intro." + nl.repeat(3) });
      assert.deepEqual(led[2].data, { markdown: nl + progressZh });
    });

    test(`numbered replies wait for a clean receipt and complete list markup (${phase}, ${nl === "\n" ? "LF" : "CRLF"})`, t => {
      const { transformer, findRenderer } = mountClient(t);
      const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
      const raw = nl.repeat(3) + codeReceiptRaw.trimStart();
      const trailing = nl + gardenListZh.replaceAll("\n", nl);
      for (const text of [
        raw.slice(0, -1) + trailing, raw.replace(codeReceiptStamp, "2035-02-29 11:24:09") + trailing,
        raw.replace("] folded", " " + MEDIA_WARNING(1) + "] folded") + trailing,
        raw.replace("] folded", " Unknown detail.] folded") + trailing,
        "Example:" + raw + trailing, "> " + raw.trim() + trailing,
        raw + trailing.split(nl + nl)[0], raw + trailing.replace("1. ", "1."),
        raw + trailing.slice(0, trailing.indexOf("2. ") + 2),
        raw + trailing.replace("**薄荷苗床**", "**[UNKNOWN]** pending"),
        raw + trailing.replace("100%", "回执示例"), raw + trailing.replace("100%", "Diagnostic"),
        raw + trailing.replace("**`dew`**", "**`dew`"), raw + trailing.replace("`mint-7`", "`mint-7"),
        raw + trailing.replace("   - 标记", "    标记"), raw + trailing + nl + "    - More",
        raw + trailing + nl + "⚠ pending", raw + trailing + nl + "[acp-status]",
        raw + trailing + nl + "Warnings: partial", raw + trailing + nl + "[System Error] Busy.",
      ]) assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, text);

      const items = assertLosslessSequence(
        run, findRenderer, raw + trailing + raw, phase,
        ["compression-notice", "receipt-markdown", "compression-notice"],
        "numbered list between duplicate receipts",
      );
      assert.deepEqual(items[1].data, { markdown: trailing + nl.repeat(3) });
    });
  }
}

const protectedHeadingSamples = [
  {
    name: "zh",
    ranges: ["m97101–m97136"],
    blocks: 1,
    tokens: 24680,
    protectedRef: "m97135",
    anchorRef: "m97132",
    quote: "保留草稿 <TOKEN> 仅供核对",
    foldedAt: "2036-11-08 09:42:17",
    leadingBlankLines: 2,
    heading: "### 🚀 温室 **`garden`** 已就绪，`check` 通过！",
    diagLine: "常规的叶片诊断记录只用于比较生长速度，便于安排后续照料。",
    secondLine: "第二行说明仍留在同一段落，引用 `nursery/log`。",
    h4: "#### 下一步观察",
    listLines: ["- 种子区", "  - 分组 `A/B` 已标记", "  - 湿度记录已归档", "- 灌溉表"],
    closing: "请保留 **早班** 巡检并运行 `garden/run`。",
    pseudoHeadings: [
      "###温室 已就绪",
      "####### 温室 已就绪",
      "    ### 温室 已就绪",
      "> ### 温室 已就绪",
      "###",
      "### ",
      "### 🚀 温室 **garden 已就绪",
      "### 🚀 温室 `check 通过",
    ],
    badHeadings: [
      "### 诊断：发现异常",
      "### ⚠ 警告：任务失败",
      "### 回执示例",
    ],
    trailingDiagnostics: [
      "警告：记录未保存。",
      "错误：检查未通过。",
      "失败：配置校验中止。",
      "⚠ Error: trial failed",
      "Warning: skipped range.",
      "[acp-status]\nUNCOMPRESSED — 1.0K | 2 msgs\n[/acp-status]",
      "[System Error] Selected model is at capacity.\n\ncode: serverOverloaded",
    ],
  },
  {
    name: "en",
    ranges: ["m98412–m98459"],
    blocks: 2,
    tokens: 31940,
    protectedRef: "m98458",
    anchorRef: "m98441",
    quote: "Draft <TOKEN> keep for review",
    foldedAt: "2037-03-14 16:05:42",
    leadingBlankLines: 1,
    heading: "### 🌿 Orchard **`harbor`** is ready, `verify` passed!",
    diagLine: "Routine leaf diagnostic notes help compare growth curves across both benches.",
    secondLine: "Second line stays in the same paragraph with `tray-2`.",
    h4: "#### Next checks",
    listLines: ["- Bench layout", "  - Label `plot-a` updated", "  - Moisture log saved", "- Irrigation timer"],
    closing: "Keep the **morning** pass on `harbor/run`.",
    pseudoHeadings: [
      "###Orchard ready",
      "####### Orchard ready",
      "    ### Orchard ready",
      "> ### Orchard ready",
      "###",
      "### ",
      "### 🌿 Orchard **harbor ready",
      "### 🌿 Orchard `verify passed",
    ],
    badHeadings: [
      "### Diagnostic: check failed",
      "### ⚠ Warning: stopped",
      "### Example receipt",
    ],
    trailingDiagnostics: [
      "Warning: skipped range.",
      "Error: failed to save.",
      "⚠ Error: trial failed",
      "[acp-status]\nUNCOMPRESSED — 1.0K | 2 msgs\n[/acp-status]",
      "[System Error] Selected model is at capacity.\n\ncode: serverOverloaded",
    ],
  },
] as const;

type ProtectedHeadingSample = (typeof protectedHeadingSamples)[number];

function buildProtectedHeadingReceipt(
  sample: ProtectedHeadingSample,
  overrides: {
    protectedCount?: number;
    quote?: string;
    foldedAt?: string | null;
    extraWarning?: string;
  } = {},
) {
  const protectedCount = overrides.protectedCount ?? 1;
  const quote = overrides.quote ?? sample.quote;
  const foldedAt = overrides.foldedAt === undefined ? sample.foldedAt : overrides.foldedAt;
  const extraWarning = overrides.extraWarning ? `; ${overrides.extraWarning}` : "";
  const stamp = foldedAt === null ? "" : `] folded at ${foldedAt}`;
  return (
    `📦 [ACP] Compressed ${sample.ranges.join(", ")} → ${sample.blocks} block(s), ~${sample.tokens} tokens saved. `
    + `Excluded ${protectedCount} protected message(s) ${sample.protectedRef} from compression range (recent/last-user zone) — `
    + "they stay visible outside the new block; do not target them in another compress call. "
    + `Last-user anchor (historical quote, NOT a new user message): ${sample.anchorRef} "${quote}".`
    + extraWarning
    + stamp
  );
}

function buildProtectedHeadingBody(sample: ProtectedHeadingSample, newline: string) {
  const rest = [
    `${sample.diagLine}${newline}${sample.secondLine}`,
    sample.h4,
    sample.listLines.join(newline),
    "---",
    sample.closing,
  ].join(newline + newline);
  return { rest, body: `${sample.heading}${newline}${newline}${rest}${newline}` };
}

function assertNoQuoteOutsideRaw(
  root: ReactTestInstance,
  needles: readonly string[],
  allowedRawNode?: ReactTestInstance,
) {
  const checkValue = (value: unknown, context: string) => {
    if (typeof value === "string") {
      for (const needle of needles) {
        assert.equal(value.includes(needle), false, `${context} leaked ${JSON.stringify(needle)}`);
      }
      return;
    }
    if (Array.isArray(value)) {
      for (const entry of value) checkValue(entry, context);
    }
  };
  for (const node of root.findAll(() => true)) {
    if (typeof node.type !== "string") continue;
    for (const [key, value] of Object.entries(node.props)) {
      if (key === "children" && node === allowedRawNode) continue;
      checkValue(value, `<${node.type} ${key}>`);
    }
  }
}

for (const sample of protectedHeadingSamples) {
  assert.ok(sample.quote.length <= 40, `${sample.name} quote exceeds 40 UTF-16 units`);
  assert.notEqual(sample.protectedRef, sample.anchorRef, `${sample.name} protectedRef must differ from anchorRef`);
  const forbidden = [sample.quote, "<TOKEN>", "&lt;TOKEN&gt;"];

  for (const phase of ["streaming", "complete"] as const) {
    for (const newline of ["\n", "\r\n"]) {
      const ending = newline === "\n" ? "LF" : "CRLF";
      const receiptLine = buildProtectedHeadingReceipt(sample);
      const raw = newline.repeat(sample.leadingBlankLines) + receiptLine;
      const { body } = buildProtectedHeadingBody(sample, newline);
      const trailing = newline + body;
      const text = raw + trailing;

      for (const locale of ["zh-CN", "en"]) {
        const en = locale === "en";
        for (const compact of [true, false]) {
          const width = compact ? "352" : "775";
          test(`protected anchor receipt keeps single-newline ATX heading Markdown outside (${sample.name}, ${phase}, ${ending}, ${locale}, ${width})`, async (t) => {
            const { transformer, findRenderer } = mountClient(t);
            const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
            const result = run({ item: { type: "assistant_message", text }, phase });
            assert.ok(result, `expected compression-notice for ${sample.name} (${ending})`);
            assert.equal(result.items.length, 1);
            const [item] = result.items;
            assert.equal(item.type, "plugin");
            assert.equal(item.kind, "compression-notice");
            assert.equal(item.version, 1);
            const data = findRenderer(item.kind, item.version).schema.parse(item.data) as CompressionNotice;
            assert.equal(data.leadingMarkdown, undefined);
            assert.equal(data.raw, raw);
            assert.equal(data.trailingMarkdown, trailing);
            assert.equal(data.raw + data.trailingMarkdown, text);
            assert.deepEqual(data.ranges, sample.ranges);
            assert.equal(data.blocks, sample.blocks);
            assert.equal(data.tokens, sample.tokens);
            assert.equal(data.foldedAt, sample.foldedAt);
            assert.deepEqual(data.mediaCounts, []);
            assert.equal(data.skippedRanges, undefined);
            assert.deepEqual(data.protectedGroups, [{ refs: [sample.protectedRef], anchorRef: sample.anchorRef }]);
            assert.equal(data.hasOtherWarnings, false);

            const blocksText = en
              ? (sample.blocks === 1 ? "Compressed 1 block" : `Compressed ${sample.blocks} blocks`)
              : `已压缩 ${sample.blocks} 块`;
            const tokensFormatted = sample.tokens.toLocaleString(locale);
            const savedText = en ? `~${tokensFormatted} tokens saved` : `约省 ${tokensFormatted} 个 token`;
            const protectedHint = en ? "1 message kept" : "已保留 1 条消息";
            const summaryText = `${blocksText} · ${savedText}`;
            const headerLabel = `${summaryText} · ${protectedHint}`;
            const visibleHeader = compact ? summaryText : headerLabel;

            for (const light of [false, true]) {
              const view = await renderPluginItem(t, item.kind, item.version, data, locale, {
                compact,
                light,
                findRenderer,
              });
              for (const [expanded, original, press] of [
                [false, false, null],
                [true, false, 0],
                [true, true, 1],
                [true, false, 1],
                [false, false, 0],
              ] as const) {
                if (press !== null) await view.pressButton(press);
                const [header, toggle] = view.buttons();
                assert.equal(view.buttons().length, expanded ? 2 : 1);
                assert.equal(header.props["aria-expanded"], expanded);
                assert.equal(header.props.accessibilityState.expanded, expanded);
                assert.equal(header.props.accessibilityLabel, headerLabel);
                assert.equal(toggle?.props["aria-expanded"], expanded ? original : undefined);

                const markdown = view.tree.root.findAll((n) => String(n.type) === "SdkMarkdown");
                assert.deepEqual(markdown.map((n) => n.props.children), [trailing]);
                assert.equal(header.parent!.findAll((n) => String(n.type) === "SdkMarkdown").length, 0);
                const wrapViews = view.tree.root.findAll(
                  (n) => String(n.type) === "View" && n.props.style?.overflowWrap === "anywhere",
                );
                assert.equal(wrapViews.length, 1);
                assert.equal(markdown[0].parent, wrapViews[0]);

                const rendered = view.text();
                assert.ok(rendered.startsWith(visibleHeader));
                assert.ok(rendered.endsWith(trailing));
                assert.equal(rendered.split(body).length, 2);
                assert.equal(rendered.split(sample.diagLine).length, 2);
                for (const part of [...sample.ranges, sample.foldedAt, sample.protectedRef, sample.anchorRef]) {
                  assert.equal(rendered.split(part).length - 1, Number(expanded) + Number(original));
                }
                if (expanded) {
                  assert.match(rendered, en ? /Kept/ : /已保留/);
                  assert.match(rendered, en ? /Anchor/ : /锚点/);
                  assert.doesNotMatch(rendered, en ? /later message/i : /后续消息/);
                } else {
                  assert.equal(rendered, visibleHeader + trailing);
                }

                const rawNodes = view.tree.root.findAll(
                  (n) => String(n.type) === "Text" && n.props.selectable === true && n.props.children === receiptLine,
                );
                assert.equal(rawNodes.length, Number(original));
                assert.equal(rendered.split(receiptLine).length - 1, Number(original));
                assert.equal(rendered.split(sample.quote).length - 1, Number(original));
                assert.equal(rendered.split("<TOKEN>").length - 1, Number(original));
                assertNoQuoteOutsideRaw(view.tree.root, forbidden, original ? rawNodes[0] : undefined);
              }
            }
          });
        }
      }
    }
  }
}

test("protected anchor receipt preserves 0 to 3 leading blank lines in raw losslessly", (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const schema = findRenderer("compression-notice", 1).schema;
  for (const sample of protectedHeadingSamples) {
    const receiptLine = buildProtectedHeadingReceipt(sample);
    for (const newline of ["\n", "\r\n"]) {
      const { body } = buildProtectedHeadingBody(sample, newline);
      const trailing = newline + body;
      for (const count of [0, 1, 2, 3]) {
        const raw = newline.repeat(count) + receiptLine;
        const text = raw + trailing;
        const result = run({ item: { type: "assistant_message", text }, phase: "complete" });
        assert.ok(result, `${sample.name} leading=${count} ${JSON.stringify(newline)}`);
        const [item] = result.items;
        assert.ok(item?.type === "plugin" && item.kind === "compression-notice");
        const data = schema.parse(item.data) as CompressionNotice;
        assert.equal(data.leadingMarkdown, undefined);
        assert.equal(data.raw, raw);
        assert.equal(data.trailingMarkdown, trailing);
        assert.equal(data.raw + data.trailingMarkdown, text);
      }
    }
  }
});

for (const sample of protectedHeadingSamples) {
  for (const phase of ["streaming", "complete"] as const) {
    for (const newline of ["\n", "\r\n"]) {
      const ending = newline === "\n" ? "LF" : "CRLF";
      test(`protected anchor receipt rejects truncated, pseudo-heading and diagnostic counterexamples (${sample.name}, ${phase}, ${ending})`, (t) => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        const receiptLine = buildProtectedHeadingReceipt(sample);
        const raw = newline.repeat(sample.leadingBlankLines) + receiptLine;
        const { rest, body } = buildProtectedHeadingBody(sample, newline);
        const trailing = newline + body;
        const secondReceipt = `📦 [ACP] Compressed m97001–m97005 → 1 block(s), ~100 tokens saved.] folded at ${sample.foldedAt}`;
        for (const bad of [
          raw.slice(0, -1) + trailing,
          raw.slice(0, -4) + trailing,
          newline.repeat(sample.leadingBlankLines) + buildProtectedHeadingReceipt(sample, { foldedAt: null }) + trailing,
          newline.repeat(sample.leadingBlankLines) + receiptLine.slice(0, receiptLine.indexOf('".]')) + trailing,
          newline.repeat(sample.leadingBlankLines) + buildProtectedHeadingReceipt(sample, { protectedCount: 2 }) + trailing,
          newline.repeat(sample.leadingBlankLines) + buildProtectedHeadingReceipt(sample, { extraWarning: "Custom synthetic warning." }) + trailing,
          newline.repeat(sample.leadingBlankLines) + buildProtectedHeadingReceipt(sample, { foldedAt: "2036-02-30 09:42:17" }) + trailing,
          newline.repeat(sample.leadingBlankLines) + buildProtectedHeadingReceipt(sample, { quote: "x".repeat(41) }) + trailing,
          `Inline ${receiptLine}${trailing}`,
          `${raw}\r${body}`,
          ...sample.pseudoHeadings.map((h) => `${raw}${newline}${h}${newline}${newline}${rest}${newline}`),
          `${raw}${newline}\`\`\`md${newline}${sample.heading}${newline}\`\`\`${newline}`,
          ...sample.badHeadings.map((h) => `${raw}${newline}${h}${newline}${newline}${rest}${newline}`),
          ...sample.trailingDiagnostics.map((d) => `${raw}${newline}${sample.heading}${newline}${newline}${d}${newline}`),
        ]) {
          assert.equal(run({ item: { type: "assistant_message", text: bad }, phase }), undefined, bad.slice(0, 140));
        }

        const withIntro = assertLosslessSequence(
          run, findRenderer, `Intro paragraph.${newline}${newline}${receiptLine}${trailing}`, phase,
          ["receipt-markdown", "compression-notice", "receipt-markdown"],
          `intro before protected receipt (${sample.name}, ${ending})`,
        );
        assert.deepEqual(withIntro[0].data, { markdown: `Intro paragraph.${newline}${newline}` });
        assert.deepEqual(withIntro[2].data, { markdown: trailing });
        assert.equal(String(withIntro[2].data.markdown).includes(sample.quote), false);

        const withTail = assertLosslessSequence(
          run, findRenderer, `${raw}${trailing}${newline}${secondReceipt}`, phase,
          ["compression-notice", "receipt-markdown", "compression-notice"],
          `protected receipt + body + second receipt (${sample.name}, ${ending})`,
        );
        assert.deepEqual(withTail[1].data, { markdown: trailing + newline });
        assert.equal(String(withTail[1].data.markdown).includes(sample.quote), false);
      });
    }
  }
}

function mixedHeadingSample(lang: "grove" | "orchard", eol: "LF" | "CRLF") {
  const nl=eol==="LF"?"\n":"\r\n", en=lang==="orchard";
  const intro=en?"The `cedar` survey is ready (including `pond`):":"林场已完成 `cedar` 调查（含 `pond`）：";
  const headings=en?["Field guides","Planting schedule"]:["现场手册","栽种安排"];
  const lines=en?[
    "- Read [Map](docs/map.md) and [Notes](docs/notes.md) in `plans/north.json`.",
    "- Save [Log](docs/log.md) beside `plans/south.json`.",
    "1. **Sort `acorn`** by size.",
    "   - Match `tray-*` with `sieve`.",
    "2. **Water `willow`** at dusk.",
    "   - Use `hose` for `row-*`."
  ]:[
    "- 参阅 [地图](docs/map.md) 和 [笔记](docs/notes.md)，核对 `plans/north.json`。",
    "- 归档 [日志](docs/log.md)，更新 `plans/south.json`。",
    "1. **筛选 `acorn`** 并分级。",
    "   - 用 `sieve` 核对 `tray-*`。",
    "2. **浇灌 `willow`** 并记录。",
    "   - 将 `hose` 接到 `row-*`。"
  ];
  const closing=en?"Archive the final `ledger` tonight.":"今晚归档最终的 `ledger`。";
  const body=[intro,"","### "+headings[0],...lines.slice(0,2),"","### "+headings[1],...lines.slice(2),"",closing].join(nl);
  const s={intro,headings,lines,closing,ranges:["m84301–m84326","m84333–m84391"],blocks:2,tokens:21875,foldedAt:"2035-04-18 14:10:35",
    codes:[...body.matchAll(/`([^`]+)`/g)].map(m=>m[1])};
  const header="📦 [ACP] Compressed "+s.ranges.join(", ")+" → 2 block(s), ~21875 tokens saved.";
  const receiptLine=header+"] folded at "+s.foldedAt;
  const raw=nl+receiptLine,trailing=nl+body,input=raw+trailing;
  const negatives=[
    raw.slice(0,-1)+trailing,header+trailing,"Example:"+input,"> "+receiptLine+trailing,
    input.replace("] folded"," Unexpected warning.] folded"),input.replace(intro,"回执示例："),
    input.replace(intro,"Diagnostic:"),input.replace(intro,"Example:"),
    raw+nl+intro, input.slice(0,input.indexOf(lines[0])),input.slice(0,input.indexOf(lines[2])),
    input.replace("### ","###"),input.replace("### "+headings[1],"####### Invalid"),
    input.replace("### "+headings[0],"### "),input.replace("`pond`","`pond"),
    input.replace("acorn`**","acorn`"),input.replace("](docs/log.md)","](docs/log.md"),
    input.replace("`ledger`","`ledger"),input.replace("`row-*`","`row-*"),
    ...["⚠ pending","[WARN] pause","[acp-status]","📦 [ACP] Compre","```js"].map(x=>input+nl+x)
  ];
  return { s, raw, receiptLine, trailing, input, negatives };
}

for (const lang of ["grove", "orchard"] as const) {
  for (const eol of ["LF", "CRLF"] as const) {
    for (const phase of ["streaming", "complete"] as const) {
      const sample = mixedHeadingSample(lang, eol);
      test(`mixed heading receipt preserves Markdown outside the card (${lang}, ${eol}, ${phase})`, async (t) => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        const { input, raw, trailing, receiptLine, s } = sample;
        const result = run({ item: { type: "assistant_message", text: input }, phase });
        assert.ok(result);
        assert.equal(result.items.length, 1);
        const [item] = result.items;
        assert.ok(item?.type === "plugin" && item.kind === "compression-notice" && item.version === 1);
        const data = findRenderer(item.kind, item.version).schema.parse(item.data) as CompressionNotice;
        assert.deepEqual(data, {
          raw, trailingMarkdown: trailing, ranges: s.ranges, blocks: 2, tokens: s.tokens,
          foldedAt: s.foldedAt, mediaCounts: [], hasOtherWarnings: false,
        });
        assert.equal(data.raw + data.trailingMarkdown, input);
        const view = await renderPluginItem(t, item.kind, item.version, data, lang === "grove" ? "zh-CN" : "en", {
          compact: phase === "streaming", light: eol === "LF", findRenderer,
        });
        for (const [button, expanded, original] of [
          [null, false, false], [0, true, false], [1, true, true], [1, true, false], [0, false, false],
        ] as const) {
          if (button !== null) await view.pressButton(button);
          const [header] = view.buttons();
          assert.equal(header.props["aria-expanded"], expanded);
          const markdown = (node: ReactTestInstance) => String(node.type) === "SdkMarkdown";
          assert.deepEqual(view.tree.root.findAll(markdown).map((n) => n.props.children), [trailing]);
          assert.equal(header.parent!.findAll(markdown).length, 0);
          const rendered = view.text();
          assert.ok(rendered.endsWith(trailing));
          assert.equal(rendered.split(receiptLine).length - 1, Number(original));
          for (const part of [s.intro, ...s.headings, ...s.lines, ...s.codes, s.closing]) {
            assert.equal(rendered.split(part).length - 1, 1, part);
          }
        }
      });

      test(`mixed heading receipt rejects ambiguous or incomplete Markdown (${lang}, ${eol}, ${phase})`, (t) => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        for (const [i, text] of sample.negatives.entries()) {
          assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, `negative ${i}`);
        }
        const nl = eol === "LF" ? "\n" : "\r\n";
        const items = assertLosslessSequence(
          run, findRenderer, sample.input + nl + sample.receiptLine, phase,
          ["compression-notice", "receipt-markdown", "compression-notice"],
          `mixed heading with trailing receipt (${lang}, ${eol})`,
        );
        assert.deepEqual(items[1].data, { markdown: sample.trailing + nl });
      });
    }
  }
}

function nestedListSample(lang: "canopy" | "conservatory", eol: "LF" | "CRLF") {
  const nl = eol === "LF" ? "\n" : "\r\n";
  const en = lang === "conservatory";
  const intro = en
    ? "Completed the **spring pruning** pass for `fern-box` and `moss-bed`:"
    : "已完成 `fern-box` 与 `moss-bed` 的 **春季整枝** 核查，整理结果如下：";
  const longPath1 = "plots/north-seed-bed/watering/schedule-spring.json";
  const longPath2 = en
    ? "greenhouse/wing_alpha/bench_clover/section_jasmine/cycle_spring/records/daily_moisture_snapshot_20390621.json"
    : "greenhouse/wing_alpha/bench_clover/section_jasmine/cycle_spring/records/daily_moisture_snapshot_20390512.json";
  const longPath3 = "greenhouse/catalog/labels/unbroken_botanical_index_abcdefghijklmnopqrstuvwxyz0123456789/index.json";
  const linkLabel = en ? "Care notes" : "养护记录";
  const linkHref = "docs/nursery-care.md";
  const item1Lines = en
    ? [
      "1. **Trim `fern-box` edges**",
      "   - Move `fern-a` onto the airy rack.",
      "   - Log spacing for `tray-01`.",
    ]
    : [
      "1. **修剪 `fern-box` 边沿**",
      "   - 将 `fern-a` 移入通风架。",
      "   - 记录 `tray-01` 的浇水间距。",
    ];
  const item2Children = en
    ? [
      "   - Check watering duration for the south shelf and add tags.",
      `   - Update the entries in [${linkLabel}](${linkHref}):`,
    ]
    : [
      "   - 核对南侧苗架的灌溉时长并补齐标牌。",
      `   - 更新 [${linkLabel}](${linkHref}) 中的明细：`,
    ];
  const item2Grand = en
    ? [
      `     - **North trough**: inspect moisture in \`${longPath1}\`.`,
      "     - **South tray**: align readings for `tray-04` and `probe-b`.",
      `     - **Long path check**: save \`${longPath2}\`.`,
      "     - **Potting batch**: top up mix for `basil-12` and `thyme-08`.",
      `     - **Label index**: export \`${longPath3}\`.`,
      "     - **Vent log**: adjust open hours for `vents/east-row`.",
      "     - **Spare trays**: count empty slots on `shelf-03`.",
    ]
    : [
      `     - **北侧苗槽**：检查 \`${longPath1}\` 湿度。`,
      "     - **南侧育苗盘**：校准 `tray-04` 与 `probe-b` 的读数。",
      `     - **长路径核验**：归档 \`${longPath2}\`。`,
      "     - **换盆批次**：为 `basil-12` 和 `thyme-08` 补充基质。",
      `     - **标签索引**：导出 \`${longPath3}\`。`,
      "     - **通风记录**：更新 `vents/east-row` 的开启时段。",
      "     - **周转托盘**：清点 `shelf-03` 的空槽编号。",
    ];
  const item3Head = en ? "3. **Next care steps**" : "3. **后续养护安排**";
  const item3Child1 = en
    ? "   - Prepare this week's potting checklist for the morning shift:"
    : "   - 整理本周分苗清单并同步给早班：";
  const item3Grand = en
    ? [
      "     - **Morning mist**: confirm even spray from `mist-01`.",
      "     - **Shade cloth**: open the half curtain on `shade-02`.",
      "     - **Mix stock**: check reserve for `soil/peat-mix`.",
      "     - **Gutter flush**: clear flow along `drain/west-gutter`.",
    ]
    : [
      "     - **早间巡检**：确认 `mist-01` 喷头覆盖均匀。",
      "     - **遮阳调节**：在 `shade-02` 开启半幅帘幕。",
      "     - **基质补货**：核对 `soil/peat-mix` 余量。",
      "     - **排水槽清理**：检查 `drain/west-gutter` 流通情况。",
    ];
  const item3Child2 = en
    ? "   - Move the **new seedlings** to `bed-09` once sprouts appear."
    : "   - 待 **新一批种子** 露芽后再统一移栽至 `bed-09`。";
  const closing = en
    ? "Once these steps finish, keep the **evening check** schedule unchanged."
    : "全部步骤完成后，请保持 **晚间巡检** 频率不变。";
  const item2Lines = [en ? "2. **Greenhouse archive**" : "2. **温室分区归档**", ...item2Children, ...item2Grand];
  const item3Lines = [item3Head, item3Child1, ...item3Grand, item3Child2];
  const body = [intro, "", ...item1Lines, "", ...item2Lines, "", ...item3Lines, "", closing].join(nl);
  const s = en
    ? { ranges: ["m86211–m86248", "m86259–m86297"], tokens: 28390, foldedAt: "2039-06-21 15:42:18" }
    : { ranges: ["m86104–m86142", "m86151–m86189"], tokens: 27460, foldedAt: "2039-05-12 08:19:43" };
  const allLines = [intro, ...item1Lines, ...item2Lines, ...item3Lines, closing];
  const codes = [...body.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  const header = `📦 [ACP] Compressed ${s.ranges.join(", ")} → 2 block(s), ~${s.tokens} tokens saved.`;
  const stamp = `] folded at ${s.foldedAt}`;
  const receiptLine = header + stamp;
  const raw = nl + receiptLine;
  const trailing = nl + body;
  const input = raw + trailing;
  const protection = " Excluded 1 protected message(s) m86120 from compression range (recent/last-user zone) — "
    + "they stay visible outside the new block; do not target them in another compress call.";
  const protectedRaw = header + protection + stamp;
  const negatives = [
    raw.slice(0, -1) + trailing,
    header + trailing,
    header + stamp + stamp + trailing,
    raw.replace(s.foldedAt, "2039-02-29 08:19:43") + trailing,
    raw.replace(s.foldedAt, "2039-05-12 24:00:00") + trailing,
    protectedRaw.replace("1 protected", "2 protected") + trailing,
    header + " Unknown detail." + stamp + trailing,
    "Example:" + raw + trailing,
    "    " + receiptLine + trailing,
    "> " + receiptLine + trailing,
    raw + "\r" + body,
    input.replace(intro, "回执示例："),
    input.replace(intro, "Example:"),
    input.replace(intro, "Diagnostic:"),
    raw + nl + intro,
    raw + nl + intro + nl + nl + "- Mint",
    raw + nl + intro + nl + nl + "1.",
    raw + nl + intro + nl + nl + "        plant()",
    raw + nl + intro + nl + nl + "     - Mint",
    raw + nl + intro + nl + nl + "        - orphan",
    input.replace("1. ", "1."),
    input.replace("1. ", "    1. "),
    input.replace("1. ", "- "),
    input.replace(item2Children[0], "        plant()"),
    input.replace(item2Grand[0], "        plant()"),
    input.replace(item2Grand[1], "\t- orphan"),
    input.replace(item2Grand[2], "     -"),
    input.slice(0, input.indexOf(item2Lines[0]) + 2),
    input.slice(0, input.indexOf(item2Grand[3]) + 10),
    input.slice(0, -1),
    input.replace("`fern-box`", "`fern-box"),
    input.replace("`moss-bed`", "`moss-bed"),
    input.replace(item1Lines[0], item1Lines[0].slice(0, -2)),
    input.replace(`](${linkHref})`, `](${linkHref}`),
    input.replace("1. ", "1. **[UNKNOWN]** "),
    input.replace(item2Grand[0], "     - Warning: " + item2Grand[0].slice(7)),
    input.replace(item3Grand[0], "     - 警告：" + item3Grand[0].slice(7)),
    ...[
      "⚠ pending",
      "告警：中断",
      "[WARN] busy",
      "Unknown diagnostic.",
      "[System Error] busy.",
      "[acp-status]",
      "📦 [ACP] Compre",
      "        plant()",
      "   - More",
      "```js",
    ].map((x) => input + nl + x),
  ];
  const threeSpaceControl = input.replaceAll(`${nl}     - `, `${nl}   - `);
  return { s, raw, protectedRaw, receiptLine, trailing, input, allLines, codes, negatives, threeSpaceControl };
}

for (const lang of ["canopy", "conservatory"] as const) {
  for (const eol of ["LF", "CRLF"] as const) {
    for (const phase of ["streaming", "complete"] as const) {
      const sample = nestedListSample(lang, eol);
      test(`nested 5-space list receipt preserves Markdown outside the card (${lang}, ${eol}, ${phase})`, async (t) => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        const { input, raw, protectedRaw, trailing, receiptLine, s, allLines, codes, threeSpaceControl } = sample;
        assert.ok(run({ item: { type: "assistant_message", text: threeSpaceControl }, phase }));
        const [card, body] = assertLosslessSequence(run, findRenderer, protectedRaw + trailing, phase,
          ["compression-notice", "receipt-markdown"]);
        assert.equal(card.data.raw, protectedRaw);
        assert.deepEqual(card.data.protectedGroups, [{ refs: ["m86120"] }]);
        assert.deepEqual(body.data, { markdown: trailing });
        const result = run({ item: { type: "assistant_message", text: input }, phase });
        assert.ok(result, `expected compression-notice for ${lang} (${eol}, ${phase})`);
        assert.equal(result.items.length, 1);
        const [item] = result.items;
        assert.ok(item?.type === "plugin" && item.kind === "compression-notice" && item.version === 1);
        const data = findRenderer(item.kind, item.version).schema.parse(item.data) as CompressionNotice;
        assert.deepEqual(data, {
          raw, trailingMarkdown: trailing, ranges: s.ranges, blocks: 2, tokens: s.tokens,
          foldedAt: s.foldedAt, mediaCounts: [], hasOtherWarnings: false,
        });
        assert.equal(data.raw + data.trailingMarkdown, input);
        for (const locale of ["zh-CN", "en"]) {
          const en = locale === "en";
          const summary = en
            ? `Compressed 2 blocks · ~${s.tokens.toLocaleString(locale)} tokens saved`
            : `已压缩 2 块 · 约省 ${s.tokens.toLocaleString(locale)} 个 token`;
          for (const compact of [true, false]) {
            for (const light of [false, true]) {
              const view = await renderPluginItem(t, item.kind, item.version, data, locale, {
                compact, light, findRenderer,
              });
              for (const [button, expanded, original] of [
                [null, false, false], [0, true, false], [1, true, true], [1, true, false], [0, false, false],
              ] as const) {
                if (button !== null) await view.pressButton(button);
                const [header, toggle] = view.buttons();
                assert.equal(view.buttons().length, expanded ? 2 : 1);
                assert.equal(header.props["aria-expanded"], expanded);
                assert.equal(header.props.accessibilityLabel, summary);
                assert.equal(toggle?.props["aria-expanded"], expanded ? original : undefined);
                const markdown = (node: ReactTestInstance) => String(node.type) === "SdkMarkdown";
                const markdownNodes = view.tree.root.findAll(markdown);
                assert.deepEqual(markdownNodes.map((n) => n.props.children), [trailing]);
                assert.equal(header.parent!.findAll(markdown).length, 0);
                const wrapViews = view.tree.root.findAll(
                  (n) => String(n.type) === "View" && n.props.style?.overflowWrap === "anywhere",
                );
                assert.equal(wrapViews.length, 1);
                assert.equal(markdownNodes[0].parent, wrapViews[0]);
                const rendered = view.text();
                assert.ok(rendered.startsWith(summary));
                assert.ok(rendered.endsWith(trailing));
                assert.equal(rendered.split(receiptLine).length - 1, Number(original));
                for (const part of [...s.ranges, s.foldedAt]) {
                  assert.equal(rendered.split(part).length - 1, Number(expanded) + Number(original));
                }
                for (const line of allLines) {
                  assert.equal(rendered.split(line).length - 1, 1, line);
                }
                for (const code of new Set(codes)) {
                  const expectedCount = trailing.split(code).length - 1;
                  assert.equal(rendered.split(code).length - 1, expectedCount, code);
                }
                if (original) {
                  assert.equal(
                    view.tree.root.findAll(
                      (n) => String(n.type) === "Text" && n.props.selectable === true && n.props.children === receiptLine,
                    ).length,
                    1,
                  );
                }
              }
            }
          }
        }
      });

      test(`nested 5-space list receipt rejects ambiguous, unparented or incomplete Markdown (${lang}, ${eol}, ${phase})`, (t) => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        for (const [i, text] of sample.negatives.entries()) {
          assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, `negative ${i}`);
        }
        const nl = eol === "LF" ? "\n" : "\r\n";
        const withIntro = assertLosslessSequence(
          run, findRenderer, "Intro." + sample.raw + sample.trailing, phase,
          ["receipt-markdown", "compression-notice", "receipt-markdown"],
          `nested 5-space list with intro (${lang}, ${eol})`,
        );
        assert.deepEqual(withIntro[0].data, { markdown: "Intro." + nl });
        assert.deepEqual(withIntro[2].data, { markdown: sample.trailing });
        const withTail = assertLosslessSequence(
          run, findRenderer, sample.input + nl + sample.receiptLine, phase,
          ["compression-notice", "receipt-markdown", "compression-notice"],
          `nested 5-space list with trailing receipt (${lang}, ${eol})`,
        );
        assert.deepEqual(withTail[1].data, { markdown: sample.trailing + nl });
      });
    }
  }
}

const SAMPLE_ACTIVITY_SEARCH_EMPTY =
  "\n🔍 [ACP] No compressed blocks exist yet — nothing to search.\n";
const SEARCH_EMPTY_MARKER = "No compressed blocks exist yet — nothing to search.";
const SEARCH_EMPTY_LINE = `🔍 [ACP] ${SEARCH_EMPTY_MARKER}`;
const SEARCH_EMPTY_VARIANTS = [
  ["reported", SAMPLE_ACTIVITY_SEARCH_EMPTY],
  ["bare", SEARCH_EMPTY_LINE],
  ["crlf", `\r\n${SEARCH_EMPTY_LINE}\r\n`],
  ["sep-lf", `\n\n---\n\n\n${SEARCH_EMPTY_LINE}\n`],
  ["sep-crlf", `\r\n\r\n---\r\n\r\n\r\n${SEARCH_EMPTY_LINE}\r\n`],
  ["single-sep-lf", `---\n${SEARCH_EMPTY_LINE}\n`],
  ["single-sep-crlf", `---\r\n${SEARCH_EMPTY_LINE}\r\n`],
  ["blank-ws-lf", `  \n\t\n---\n  \n${SEARCH_EMPTY_LINE}\n`],
  ["blank-ws-crlf", `  \r\n\t\r\n---\r\n  \r\n${SEARCH_EMPTY_LINE}\r\n`],
] as const;

const SEARCH_EMPTY_NEGATIVES = [
  // Quotes
  `> ${SEARCH_EMPTY_LINE}\n`,
  `> \n> ${SEARCH_EMPTY_LINE}\n`,
  `“${SEARCH_EMPTY_LINE}”`,
  `"${SEARCH_EMPTY_LINE}"`,
  // Code
  `\`${SEARCH_EMPTY_LINE}\``,
  `\`\`\`text\n${SEARCH_EMPTY_LINE}\n\`\`\`\n`,
  `~~~\n${SEARCH_EMPTY_LINE}\n~~~\n`,
  `    ${SEARCH_EMPTY_LINE}\n`,
  `\t${SEARCH_EMPTY_LINE}\n`,
  `  ${SEARCH_EMPTY_LINE}\n`,
  // Errors
  `\n❌ [ACP] ${SEARCH_EMPTY_MARKER}\n`,
  `\n⚠ [ACP] ${SEARCH_EMPTY_MARKER}\n`,
  `ERROR: ${SEARCH_EMPTY_LINE}\n`,
  `\n🔍 [ACP] search_context FAILED: ${SEARCH_EMPTY_MARKER}\n`,
  `\n🔍 [ACP] Error: ${SEARCH_EMPTY_MARKER}\n`,
  // Mixed body text
  `Prefix text\n${SAMPLE_ACTIVITY_SEARCH_EMPTY}`,
  `${SAMPLE_ACTIVITY_SEARCH_EMPTY}Extra trailing reply`,
  `Prefix text ${SEARCH_EMPTY_LINE}`,
  `---\n---\n${SEARCH_EMPTY_LINE}\n`,
  `---\n\n---\n\n${SEARCH_EMPTY_LINE}\n`,
  `---\n${SEARCH_EMPTY_LINE}\nExtra line\n`,
  `Here is the output:\n\n${SEARCH_EMPTY_LINE}\n`,
  `\r${SEARCH_EMPTY_LINE}\r`,
  // Truncated
  "\n🔍 [ACP] No compressed blocks exist yet — nothing to search\n",
  "\n🔍 [ACP] No compressed blocks exist yet — nothing to",
  "\n🔍 [ACP] No compressed blocks exist yet —",
  "\n🔍 [ACP] No compressed blocks exist yet",
  "\n🔍 [ACP] No compressed blocks",
  "\n🔍 [ACP]",
  "\n---\n\n",
  // Similar wording
  "\n🔍 [ACP] No compressed blocks exist yet - nothing to search.\n",
  "\n🔍 [ACP] No compressed blocks exist yet – nothing to search.\n",
  "\n🔍 [ACP] No compressed blocks exist yet — nothing to search!\n",
  "\n🔍 [ACP] No compressed blocks exist yet — nothing to search..\n",
  "\n🔍 [ACP] No compressed blocks exist yet — nothing to search. extra\n",
  "\n🔍 [ACP] No compressed blocks exist yet — nothing to search (yet).\n",
  "\n🔍 [ACP] No compressed blocks exist yet —  nothing to search.\n",
  "\n🔍 [ACP] no compressed blocks exist yet — nothing to search.\n",
  "\n🔍 [ACP] No compressed blocks exist yet—nothing to search.\n",
  "\n🔍 [ACP]  No compressed blocks exist yet — nothing to search.\n",
  "\n🔍[ACP] No compressed blocks exist yet — nothing to search.\n",
  "\n🔍 [ACP] No compressed block exists yet — nothing to search.\n",
  "\n🔍 [ACP] No compressed blocks yet — nothing to search.\n",
  "\n🔍 [ACP] No compressed blocks exist yet — nothing found.\n",
  '\n🔍 [ACP] Found 0 block(s) for "example":\n',
  '\n🔍 [ACP] Found 0 summary block(s) for "example" — but 0 folded original(s) match:\n',
  '\n🔍 [ACP] Found 0 block(s) for "":\n',
  `\n[ACP] ${SEARCH_EMPTY_MARKER}\n`,
  `\n📦 [ACP] ${SEARCH_EMPTY_MARKER}\n`,
  `----\n${SEARCH_EMPTY_LINE}\n`,
  `--\n${SEARCH_EMPTY_LINE}\n`,
  `--- x\n${SEARCH_EMPTY_LINE}\n`,
  `${SAMPLE_ACTIVITY_SEARCH_EMPTY.trimEnd()} ok\n`,
  // Ordinary prose
  SEARCH_EMPTY_MARKER,
  "There are no compressed blocks in this conversation yet. I will read the files directly.",
  "当前还没有压缩块，我直接检查相关文件。",
];

test("activity search-empty schema accepts bare shape and prevents fake query/count fields", (t) => {
  const { findRenderer } = mountClient(t);
  const schema = findRenderer("activity-notice", 1).schema;

  const valid = schema.safeParse({ kind: "search-empty", raw: SAMPLE_ACTIVITY_SEARCH_EMPTY });
  assert.equal(valid.success, true);
  assert.deepEqual(valid.data, { kind: "search-empty", raw: SAMPLE_ACTIVITY_SEARCH_EMPTY });

  const withFake = schema.safeParse({
    kind: "search-empty",
    raw: SAMPLE_ACTIVITY_SEARCH_EMPTY,
    query: "fake",
    count: 1,
    originals: false,
  });
  if (withFake.success) {
    assert.equal(Object.hasOwn(withFake.data as object, "query"), false);
    assert.equal(Object.hasOwn(withFake.data as object, "count"), false);
    assert.equal(Object.hasOwn(withFake.data as object, "originals"), false);
  }

  assert.equal(schema.safeParse({ kind: "search-empty" }).success, false);
  assert.equal(schema.safeParse({ kind: "search-empty", raw: 123 }).success, false);
  assert.equal(schema.safeParse({
    kind: "search",
    raw: SAMPLE_ACTIVITY_SEARCH_EMPTY,
    query: "",
    count: 0,
    originals: false,
  }).success, false);
});

test("activity search-empty transformer preserves raw verbatim without query/count and keeps search controls", (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const schema = findRenderer("activity-notice", 1).schema;

  for (const phase of ["streaming", "complete"] as const) {
    for (const [id, text] of SEARCH_EMPTY_VARIANTS) {
      const result = run({ item: { type: "assistant_message", text }, phase });
      assert.ok(result, `expected search-empty for ${id} (${phase})`);
      assert.equal(result.items.length, 1);
      const [item] = result.items;
      assert.equal(item.type, "plugin");
      assert.equal(item.kind, "activity-notice");
      assert.equal(item.version, 1);
      assert.deepEqual(Object.keys(item.data as object).sort(), ["kind", "raw"]);
      const parsed = schema.parse(item.data) as Record<string, unknown>;
      assert.deepEqual(parsed, { kind: "search-empty", raw: text });
      assert.equal(Object.hasOwn(parsed, "query"), false);
      assert.equal(Object.hasOwn(parsed, "count"), false);
      assert.equal(Object.hasOwn(parsed, "originals"), false);
    }

    for (const [text, originals] of [
      [SAMPLE_ACTIVITY_SEARCH_BLOCKS, false],
      [SAMPLE_ACTIVITY_SEARCH_ORIGINALS, true],
    ] as const) {
      const result = run({ item: { type: "assistant_message", text }, phase });
      assert.ok(result);
      const [item] = result.items;
      assert.ok(item?.type === "plugin" && item.kind === "activity-notice" && item.version === 1);
      assert.deepEqual(schema.parse(item.data), {
        kind: "search",
        raw: text,
        query: "example",
        count: 2,
        originals,
      });
    }
  }
});

test("activity search-empty rejects quotes, code, errors, mixed body, truncated and similar wording", (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;

  for (const text of SEARCH_EMPTY_NEGATIVES) {
    for (const phase of ["streaming", "complete"] as const) {
      assert.equal(
        run({ item: { type: "assistant_message", text }, phase }),
        undefined,
        `${phase}: ${JSON.stringify(text)}`,
      );
    }
  }

  for (const phase of ["streaming", "complete"] as const) {
    const dup = assertLosslessSequence(
      run, findRenderer, `${SEARCH_EMPTY_LINE}\n${SEARCH_EMPTY_LINE}\n`, phase,
      ["activity-notice"],
      "duplicate search-empty batch",
    );
    assert.deepEqual(dup[0].data, {
      kind: "search-batch",
      raw: `${SEARCH_EMPTY_LINE}\n${SEARCH_EMPTY_LINE}\n`,
      entries: [{ kind: "search-empty" }, { kind: "search-empty" }],
    });

    const withSentence = assertLosslessSequence(
      run, findRenderer, `${SEARCH_EMPTY_LINE}\nLet me read the file instead.\n`, phase,
      ["activity-notice"],
      "search-empty with complete sentence",
    );
    assert.deepEqual(withSentence[0].data, {
      kind: "search-empty",
      raw: SEARCH_EMPTY_LINE,
      trailingMarkdown: "\nLet me read the file instead.\n",
    });

    // Current activity-notice blank-break rule accepts HR + unpunctuated prose after blank line;
    // flagged to coordinator for review against receipt-sequence isBody strictness.
    const withHrText = assertLosslessSequence(
      run, findRenderer, `${SAMPLE_ACTIVITY_SEARCH_EMPTY}\n---\nMore text\n`, phase,
      ["activity-notice"],
      "search-empty with blank-line HR + More text",
    );
    assert.deepEqual(withHrText[0].data, {
      kind: "search-empty",
      raw: SAMPLE_ACTIVITY_SEARCH_EMPTY.trimEnd(),
      trailingMarkdown: "\n\n---\nMore text\n",
    });
  }
});

for (const [variant, raw] of [
  ["reported", SAMPLE_ACTIVITY_SEARCH_EMPTY],
  ["sep-crlf", `\r\n\r\n---\r\n\r\n\r\n${SEARCH_EMPTY_LINE}\r\n`],
] as const) {
  for (const phase of ["streaming", "complete"] as const) {
    for (const locale of ["zh-CN", "en"] as const) {
      const en = locale === "en";
      for (const compact of [true, false]) {
        const width = compact ? "352" : "775";
        test(`activity search-empty renders Search notice and round-trips details/raw (${variant}, ${phase}, ${locale}, ${width})`, async (t) => {
          const { transformer, findRenderer } = mountClient(t);
          const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
          const result = run({ item: { type: "assistant_message", text: raw }, phase });
          assert.ok(result);
          const [item] = result.items;
          assert.ok(item?.type === "plugin" && item.kind === "activity-notice" && item.version === 1);
          const data = findRenderer(item.kind, item.version).schema.parse(item.data);
          const summary = en ? "Search · No compressed blocks" : "搜索 · 暂无压缩块";
          const showRawLabel = en ? "Show original notice" : "查看原始通知";
          const hideRawLabel = en ? "Hide original notice" : "收起原始通知";
          const trimmed = raw.trim();

          for (const light of [false, true]) {
            const view = await renderPluginItem(t, item.kind, item.version, data, locale, {
              compact,
              light,
              findRenderer,
            });
            let detailsText = "";
            for (const [press, expanded, showRaw] of [
              [null, false, false],
              [0, true, false],
              [1, true, true],
              [1, true, false],
              [0, false, false],
            ] as const) {
              if (press !== null) await view.pressButton(press);
              const buttons = view.buttons();
              assert.equal(buttons.length, expanded ? 2 : 1);
              const [header, toggle] = buttons;
              assert.equal(header.props["aria-expanded"], expanded);
              assert.equal(header.props.accessibilityState.expanded, expanded);
              assert.equal(header.props.accessibilityLabel, summary);
              assert.equal(header.findAll((n) => n.props.numberOfLines === 1).length, 1);

              const headerIcons = header.findAll((n) => String(n.type) === "Icon").map((n) => n.props.name);
              assert.deepEqual(headerIcons, ["Search", expanded ? "ChevronDown" : "ChevronRight"]);

              const rendered = view.text();
              assert.ok(rendered.startsWith(summary));
              if (!expanded) {
                assert.equal(rendered, summary);
                assert.doesNotMatch(rendered, /🔍|\[ACP\]|nothing to search|No compressed blocks exist yet/);
              } else {
                assert.equal(toggle.props["aria-expanded"], showRaw);
                assert.equal(toggle.props.accessibilityLabel, showRaw ? hideRawLabel : showRawLabel);
                const toggleIcons = toggle.findAll((n) => String(n.type) === "Icon").map((n) => n.props.name);
                assert.deepEqual(toggleIcons, [showRaw ? "ChevronDown" : "ChevronRight"]);

                const body = rendered.slice(summary.length);
                const label = showRaw ? hideRawLabel : showRawLabel;
                const explanation = body.slice(0, body.indexOf(label));
                assert.ok(explanation.trim().length > 0);
                assert.match(explanation, en ? /compress|block|search/i : /压缩|块|搜索/);
                assert.doesNotMatch(explanation, /\{\{|\[object Object\]|\[ACP\]|🔍|— nothing to search/);
                assert.doesNotMatch(
                  explanation,
                  en ? /\b(?:Query|Matches)\b|“”|""|\b0\s+blocks?\b/i : /查询|命中|「」|""|0\s*(?:个块|条)/,
                );
                if (!showRaw) {
                  if (detailsText) assert.equal(rendered, detailsText);
                  detailsText = rendered;
                }
              }

              const rawNodes = view.tree.root.findAll(
                (n) => String(n.type) === "Text" && n.props.selectable === true && n.props.children === trimmed,
              );
              assert.equal(rawNodes.length, Number(showRaw));
              assert.equal(rendered.split(SEARCH_EMPTY_MARKER).length - 1, Number(showRaw));
            }
          }
        });
      }
    }
  }
}

test("activity search-empty resets disclosure when item raw changes and works on iOS without fontSize", async (t) => {
  const view = await renderPluginItem(
    t,
    "activity-notice",
    1,
    { kind: "search-empty", raw: SAMPLE_ACTIVITY_SEARCH_EMPTY },
    "zh-CN",
    { compact: true, platform: "ios", omitFontSize: true, light: true },
  );
  assert.equal(view.text(), "搜索 · 暂无压缩块");
  await view.pressButton(0);
  await view.pressButton(1);
  assert.equal(view.buttons()[1].props["aria-expanded"], true);
  assert.equal(view.text().split(SEARCH_EMPTY_MARKER).length - 1, 1);

  await view.updateData({
    kind: "search",
    raw: SAMPLE_ACTIVITY_SEARCH_BLOCKS,
    query: "example",
    count: 2,
    originals: false,
  });
  assert.equal(view.buttons().length, 1);
  assert.equal(view.buttons()[0].props["aria-expanded"], false);
  assert.equal(view.text(), "搜索「example」· 命中 2 个块");
});

const BLOCKS_EMPTY_SURFACE = "pack=default | host=billion-context 0.1.219 (647986a3)";
const BLOCKS_EMPTY_HEADER = "COMPRESSED — 0 blocks | 0 original → 0 summary";
const BLOCKS_EMPTY_TITLE = "📊 [ACP] acp_status result:";
const SAMPLE_ACTIVITY_BLOCKS_EMPTY = [
  "",
  BLOCKS_EMPTY_TITLE,
  "[acp-status]",
  `ACTIVE SURFACE: ${BLOCKS_EMPTY_SURFACE}`,
  "",
  BLOCKS_EMPTY_HEADER,
  "[/acp-status]",
  "",
].join("\n");
const SAMPLE_ACTIVITY_BLOCKS_EMPTY_NO_SURFACE = `\r\n\r\n---\r\n\r\n[acp-status]\r\n${BLOCKS_EMPTY_HEADER}\r\n[/acp-status]\r\n`;

test("activity blocks-empty schema, transformer, independent pair, and strict fallbacks", (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const schema = findRenderer("activity-notice", 1).schema;

  // Schema keeps minimal shape without fake total/original/summary/rows/tiers fields.
  const stripped = schema.parse({
    kind: "blocks-empty",
    raw: SAMPLE_ACTIVITY_BLOCKS_EMPTY,
    surface: BLOCKS_EMPTY_SURFACE,
    total: 0,
    original: "0",
    summary: "0",
    rows: [],
    tiers: "T1: 0 (0 blocks)",
  }) as Record<string, unknown>;
  assert.deepEqual(stripped, {
    kind: "blocks-empty",
    raw: SAMPLE_ACTIVITY_BLOCKS_EMPTY,
    surface: BLOCKS_EMPTY_SURFACE,
  });
  assert.equal(schema.safeParse({ kind: "blocks-empty" }).success, false);
  assert.equal(schema.safeParse({ kind: "blocks-empty", raw: "x", surface: 123 }).success, false);
  assert.equal(schema.safeParse({
    kind: "blocks", raw: "x", total: 0, original: "0", summary: "0", rows: [],
  }).success, false);

  const positives: Array<[string, string | undefined]> = [
    [SAMPLE_ACTIVITY_BLOCKS_EMPTY, BLOCKS_EMPTY_SURFACE],
    [SAMPLE_ACTIVITY_BLOCKS_EMPTY_NO_SURFACE, undefined],
    [`[acp-status]\n${BLOCKS_EMPTY_HEADER}\n[/acp-status]`, undefined],
    [`\n\n---\n\n${BLOCKS_EMPTY_TITLE}\n[acp-status]\nACTIVE SURFACE: pack=default v1.2\n\n${BLOCKS_EMPTY_HEADER}\n[/acp-status]\n`, "pack=default v1.2"],
    [`[acp-status]\nACTIVE SURFACE: host=billion-context 0.1.219 (647986a3)\n\n${BLOCKS_EMPTY_HEADER}\n[/acp-status]\n`, "host=billion-context 0.1.219 (647986a3)"],
  ];
  const negatives = [
    `> [acp-status]\n> ${BLOCKS_EMPTY_HEADER}\n> [/acp-status]\n`,
    `\`\`\`text\n${SAMPLE_ACTIVITY_BLOCKS_EMPTY.trim()}\n\`\`\`\n`,
    `    [acp-status]\n    ${BLOCKS_EMPTY_HEADER}\n    [/acp-status]\n`,
    `Prefix\n${SAMPLE_ACTIVITY_BLOCKS_EMPTY}`,
    `---\n---\n[acp-status]\n${BLOCKS_EMPTY_HEADER}\n[/acp-status]\n`,
    `${BLOCKS_EMPTY_TITLE}\n[acp-status]\n${BLOCKS_EMPTY_HEADER}\n`,
    `[acp-status]\n${BLOCKS_EMPTY_HEADER}\n[/other]\n`,
    `[acp-status]\nCOMPRESSED — 0 blocks | 0.1K original → 0 summary\n[/acp-status]`,
    `[acp-status]\nCOMPRESSED — 0 blocks | 0 original → 1 summary\n[/acp-status]`,
    `[acp-status]\nCOMPRESSED — 0 blocks | 0B original → 0B summary\n[/acp-status]`,
    `[acp-status]\n${BLOCKS_EMPTY_HEADER}\n\n  b1 (T1)  0→0  1 msgs\n    "contradiction"\n[/acp-status]`,
    `[acp-status]\n${BLOCKS_EMPTY_HEADER}\n\n0 of 0 shown.\n[/acp-status]`,
    `[acp-status]\n${BLOCKS_EMPTY_HEADER}\nTier usage: T1: 0 (0 blocks) | T2: 0 (0 blocks)\n\n[/acp-status]`,
    `[acp-status]\nACTIVE SURFACE: unknown=foo\n\n${BLOCKS_EMPTY_HEADER}\n[/acp-status]`,
    `[acp-status]\nACTIVE SURFACE: ${BLOCKS_EMPTY_SURFACE}\n${BLOCKS_EMPTY_HEADER}\n[/acp-status]`,
    `${BLOCKS_EMPTY_TITLE}\n[acp-status]\nSQLITE_ERROR: no such table: blocks\n[/acp-status]`,
    `${BLOCKS_EMPTY_TITLE}\n[acp-status]\n${BLOCKS_EMPTY_HEADER}\nSQLITE_CORRUPT\n[/acp-status]`,
    `[acp-status]\nCOMPRESSED — 1 blocks | 34.4K original → 1.2K summary\n\n[/acp-status]`,
    '\n🔍 [ACP] Found 0 block(s) for "example":\n',
    BLOCKS_EMPTY_HEADER,
  ];

  for (const phase of ["streaming", "complete"] as const) {
    // Two independent reported messages emit two separate cards without cross-suppression.
    const pair = [SAMPLE_ACTIVITY_BLOCKS_EMPTY, SAMPLE_ACTIVITY_BLOCKS_EMPTY].map((text) =>
      run({ item: { type: "assistant_message", text }, phase }),
    );
    assert.ok(pair[0] && pair[1]);
    assert.notEqual(pair[0].items[0], pair[1].items[0]);

    for (const [text, surface] of positives) {
      const res = run({ item: { type: "assistant_message", text }, phase });
      assert.ok(res && res.items.length === 1);
      const [item] = res.items;
      assert.ok(item.type === "plugin" && item.kind === "activity-notice" && item.version === 1);
      assert.deepEqual(
        Object.keys(item.data as object).sort(),
        surface ? ["kind", "raw", "surface"] : ["kind", "raw"],
      );
      assert.deepEqual(schema.parse(item.data), {
        kind: "blocks-empty",
        raw: text,
        ...(surface ? { surface } : {}),
      });
    }
    for (const text of negatives) {
      assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, `${phase}: ${JSON.stringify(text)}`);
    }
    const repeated = assertLosslessSequence(
      run, findRenderer, `${SAMPLE_ACTIVITY_BLOCKS_EMPTY}\n${SAMPLE_ACTIVITY_BLOCKS_EMPTY}`, phase,
      ["activity-notice", "activity-notice"],
      "consecutive blocks-empty reports",
    );
    assert.equal(repeated[0].data.kind, "blocks-empty");
    assert.equal(repeated[1].data.kind, "blocks-empty");

    const zeroExpand = assertLosslessSequence(
      run, findRenderer, "\n📤 [ACP] Block b1 content — 0 item(s)\n", phase,
      ["activity-notice"],
      "0 item(s) expand receipt",
    );
    assert.deepEqual(zeroExpand[0].data, {
      kind: "expand",
      raw: "\n📤 [ACP] Block b1 content — 0 item(s)\n",
      id: "b1",
      count: 0,
      full: false,
    });
    // Existing controls stay intact.
    assert.equal((schema.parse(run({ item: { type: "assistant_message", text: SAMPLE_ACTIVITY_BLOCKS }, phase })!.items[0].data) as { kind: string }).kind, "blocks");
    assert.equal((schema.parse(run({ item: { type: "assistant_message", text: SAMPLE_ACTIVITY_SEARCH_EMPTY }, phase })!.items[0].data) as { kind: string }).kind, "search-empty");
    assert.equal((schema.parse(run({ item: { type: "assistant_message", text: SAMPLE_ACTIVITY_SEARCH_BLOCKS }, phase })!.items[0].data) as { kind: string }).kind, "search");
  }
});

test("activity blocks-empty renders single-line Layers card, optional surface/raw round-trip, and resets cleanly", async (t) => {
  const configs = [
    [SAMPLE_ACTIVITY_BLOCKS_EMPTY, BLOCKS_EMPTY_SURFACE, "zh-CN", true, false],
    [SAMPLE_ACTIVITY_BLOCKS_EMPTY, BLOCKS_EMPTY_SURFACE, "en", false, true],
    [SAMPLE_ACTIVITY_BLOCKS_EMPTY_NO_SURFACE, undefined, "zh-CN", false, true],
    [SAMPLE_ACTIVITY_BLOCKS_EMPTY_NO_SURFACE, undefined, "en", true, false],
  ] as const;

  for (const [raw, surface, locale, compact, light] of configs) {
    const en = locale === "en";
    const summary = en ? "Compression · No compressed blocks" : "压缩状态 · 暂无压缩块";
    const surfaceLabel = en ? "Surface" : "环境";
    const view = await renderPluginItem(
      t,
      "activity-notice",
      1,
      { kind: "blocks-empty", raw, ...(surface ? { surface } : {}) },
      locale,
      { compact, light },
    );
    const trimmed = raw.trim();
    let detailsText = "";
    for (const [press, expanded, showRaw] of [
      [null, false, false],
      [0, true, false],
      [1, true, true],
      [1, true, false],
      [0, false, false],
    ] as const) {
      if (press !== null) await view.pressButton(press);
      const [header, toggle] = view.buttons();
      assert.equal(view.buttons().length, expanded ? 2 : 1);
      assert.equal(header.props["aria-expanded"], expanded);
      assert.equal(header.props.accessibilityLabel, summary);
      assert.equal(header.findAll((n) => n.props.numberOfLines === 1).length, 1);
      assert.deepEqual(
        header.findAll((n) => String(n.type) === "Icon").map((n) => n.props.name),
        ["Layers", expanded ? "ChevronDown" : "ChevronRight"],
      );
      const text = view.text();
      if (!expanded) {
        assert.equal(text, summary);
      } else {
        assert.equal(toggle.props["aria-expanded"], showRaw);
        assert.match(text, en ? /compress|block/i : /压缩|块/);
        assert.equal(text.includes(surfaceLabel), Boolean(surface));
        if (surface) assert.equal(text.split(surface).length - 1, showRaw ? 2 : 1);
        else assert.doesNotMatch(text, /pack=|host=/);
        if (!showRaw) {
          if (detailsText) assert.equal(text, detailsText);
          detailsText = text;
        }
      }
      assert.equal(
        view.tree.root.findAll((n) => String(n.type) === "Text" && n.props.selectable === true && n.props.children === trimmed).length,
        Number(showRaw),
      );
      assert.equal(text.split(BLOCKS_EMPTY_HEADER).length - 1, Number(showRaw));
    }
  }

  // Independent sibling cards + switching data resets disclosure on iOS without fontSize.
  const first = await renderPluginItem(t, "activity-notice", 1, { kind: "blocks-empty", raw: SAMPLE_ACTIVITY_BLOCKS_EMPTY, surface: BLOCKS_EMPTY_SURFACE }, "zh-CN", { compact: true, platform: "ios", omitFontSize: true, light: true });
  const second = await renderPluginItem(t, "activity-notice", 1, { kind: "blocks-empty", raw: SAMPLE_ACTIVITY_BLOCKS_EMPTY, surface: BLOCKS_EMPTY_SURFACE }, "zh-CN", { compact: true, platform: "ios", omitFontSize: true, light: true });
  await first.pressButton(0);
  await first.pressButton(1);
  assert.equal(second.buttons().length, 1);
  assert.equal(second.text(), "压缩状态 · 暂无压缩块");
  await first.updateData({ kind: "blocks-empty", raw: SAMPLE_ACTIVITY_BLOCKS_EMPTY_NO_SURFACE });
  assert.equal(first.buttons().length, 1);
  assert.equal(first.buttons()[0].props["aria-expanded"], false);
});

function unorderedNestedListSample(lang: "garden" | "greenhouse", eol: "LF" | "CRLF") {
  const nl = eol === "LF" ? "\n" : "\r\n";
  const en = lang === "greenhouse";
  const intro = en
    ? "Received `[garden]` (`ab123456`) review results for **Garden Plan**, scheduled as follows:"
    : "已收到 `[garden]`（`ab123456`）对 **花园计划** 的复核结果，安排如下：";
  const parent1 = en
    ? "- **Greenhouse A (status: `PENDING`, 7 items)**: dispatched `[team]` (`abc`, dir `garden`) for the 7 items below:"
    : "- **温室 A（状态：`PENDING`，7 项）**：已派发 `[team]`（`abc`，目录 `garden`）完成以下 7 项：";
  const children = en
    ? [
      "  1. Check `soil` and `water` logs before handoff.",
      "  2. Review `west`.",
      "  3. Sort `seed`.",
      "  4. Schedule watering.",
      "  5. Review `a`, `b`, and `c`.",
      "  6. Standardize sensor error handling: remove old hints, keep logs.",
      "  7. `north` maps to `south`.",
    ]
    : [
      "  1. 交接之前核对 `soil` 与 `water` 记录。",
      "  2. 复核 `west`。",
      "  3. 整理 `seed`。",
      "  4. 安排浇水。",
      "  5. 复核 `a` 和 `b` 以及 `c`。",
      "  6. 统一传感器错误处理：移除旧提示，保留记录。",
      "  7. `north` 对应 `south`。",
    ];
  const parent2 = en
    ? "- **Greenhouse B (`dew` and `iris`)**: assigned `[team]` (`xyz`), under review."
    : "- **温室 B（`dew` 和 `iris`）**：已安排 `[team]`（`xyz`），复核中。";
  const closing = en
    ? "I will keep tracking and report back once done."
    : "我会持续跟进，完成后汇报。";
  const body = [intro, "", parent1, ...children, parent2, "", closing].join(nl);
  const s = en
    ? { ranges: ["m87210–m87254", "m87261–m87298"], blocks: 2, tokens: 24810, foldedAt: "2039-08-03 16:45:12" }
    : { ranges: ["m87110–m87148"], blocks: 1, tokens: 16420, foldedAt: "2039-07-14 09:18:27" };
  const allLines = [intro, parent1, ...children, parent2, closing];
  const codes = [...body.matchAll(/`[^`]+`/g)].map((m) => m[0]);
  const prefix = en ? nl : "";
  const header = `📦 [ACP] Compressed ${s.ranges.join(", ")} → ${s.blocks} block(s), ~${s.tokens} tokens saved.`;
  const stamp = `] folded at ${s.foldedAt}`;
  const receiptLine = header + stamp;
  const raw = prefix + receiptLine;
  const trailing = nl + body;
  const input = raw + trailing;
  const protection = " Excluded 1 protected message(s) m87120 from compression range (recent/last-user zone) — "
    + "they stay visible outside the new block; do not target them in another compress call.";
  const protectedRaw = prefix + header + protection + stamp;
  const negatives = [
    raw.slice(0, -1) + trailing,
    prefix + header + trailing,
    prefix + header + stamp + stamp + trailing,
    raw.replace(s.foldedAt, en ? "2039-02-29 16:45:12" : "2039-02-29 09:18:27") + trailing,
    raw.replace(s.foldedAt, en ? "2039-08-03 24:00:00" : "2039-07-14 24:00:00") + trailing,
    protectedRaw.replace("recent/last-user zone", "unknown zone") + trailing,
    prefix + header + " " + MEDIA_WARNING(1) + stamp + trailing,
    prefix + header + " Unknown detail." + stamp + trailing,
    "Inline " + raw + trailing,
    "Example:" + nl + raw + trailing,
    "    " + receiptLine + trailing,
    "> " + receiptLine + trailing,
    raw + "\r" + body,
    input.replace(intro + nl + nl, intro + nl),
    input.replace(intro, en ? "Example:" : "回执示例："),
    input.replace(intro, en ? "Diagnostic:" : "诊断："),
    input.replace(children[0], children[0].slice(2)),
    input.replace(children[0], children[0].slice(1)),
    input.replace(children[0], "   " + children[0]),
    input.replace(children[1], "\t" + children[1].trimStart()),
    input.replace(children[1], "  - " + children[1].slice(5)),
    input.replace(children[1], "  2."),
    input.replace(children[1], "  2." + children[1].slice(5)),
    input.replace(children[1], "  2.     " + children[1].slice(5)),
    input.replace(parent1 + nl + children[0], parent1 + nl + nl + children[0]),
    input.replace(parent2, "*" + parent2.slice(1)),
    input.replace(parent2, "+" + parent2.slice(1)),
    input.replace(parent2, "-" + parent2.slice(2)),
    input.replace(parent2 + nl + nl + closing, parent2 + nl + closing),
    input.slice(0, -1),
    input.replace("`west`", "`west"),
    input.replace(en ? "items)**" : "项）**", en ? "items)" : "项）"),
    input.replace(children[1], en ? "  2. See [care](docs/care.md" : "  2. 参阅 [养护](docs/care.md"),
    input.replace(children[3], en ? "  4. > quoted note" : "  4. > 引用说明"),
    input.replace(children[5], en ? "  6. Error: sensor offline." : "  6. 错误：传感器离线。"),
    input.replace(children[5], en ? "  6. Warning: retry later." : "  6. 告警：稍后重试。"),
    input.replace(children[5], "  6. [System Error] busy."),
    input.replace(children[5], "  6. [WARN] busy."),
    input.replace(children[5], "  6. ⚠ pending"),
    ...[
      en ? "Errors: partial." : "错误：中断。",
      "⚠ pending",
      "[System Error] busy.",
      "[acp-status]",
      "```js",
      "📦 [ACP] Compre",
    ].map((x) => input + nl + x),
  ];
  return { s, raw, protectedRaw, receiptLine, trailing, input, allLines, codes, negatives };
}

for (const lang of ["garden", "greenhouse"] as const) {
  for (const eol of ["LF", "CRLF"] as const) {
    for (const phase of ["streaming", "complete"] as const) {
      const sample = unorderedNestedListSample(lang, eol);
      test(`unordered nested numbered list receipt preserves Markdown outside the card (${lang}, ${eol}, ${phase})`, async (t) => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        const { input, raw, protectedRaw, trailing, receiptLine, s, allLines, codes } = sample;
        const [card, body] = assertLosslessSequence(run, findRenderer, protectedRaw + trailing, phase,
          ["compression-notice", "receipt-markdown"]);
        assert.equal(card.data.raw, protectedRaw);
        assert.deepEqual(card.data.protectedGroups, [{ refs: ["m87120"] }]);
        assert.deepEqual(body.data, { markdown: trailing });
        const result = run({ item: { type: "assistant_message", text: input }, phase });
        assert.ok(result, `expected compression-notice for ${lang} (${eol}, ${phase})`);
        assert.equal(result.items.length, 1);
        const [item] = result.items;
        assert.ok(item?.type === "plugin" && item.kind === "compression-notice" && item.version === 1);
        const data = findRenderer(item.kind, item.version).schema.parse(item.data) as CompressionNotice;
        assert.equal(data.leadingMarkdown, undefined);
        assert.deepEqual(data, {
          raw, trailingMarkdown: trailing, ranges: s.ranges, blocks: s.blocks, tokens: s.tokens,
          foldedAt: s.foldedAt, mediaCounts: [], hasOtherWarnings: false,
        });
        assert.equal(data.raw + data.trailingMarkdown, input);
        for (const locale of ["zh-CN", "en"] as const) {
          const en = locale === "en";
          const summary = en
            ? `Compressed ${s.blocks} ${s.blocks === 1 ? "block" : "blocks"} · ~${s.tokens.toLocaleString(locale)} tokens saved`
            : `已压缩 ${s.blocks} 块 · 约省 ${s.tokens.toLocaleString(locale)} 个 token`;
          const view = await renderPluginItem(t, item.kind, item.version, data, locale, {
            compact: phase === "streaming", light: eol === "LF", findRenderer,
          });
          for (const [button, expanded, original] of [
            [null, false, false], [0, true, false], [1, true, true], [1, true, false], [0, false, false],
          ] as const) {
            if (button !== null) await view.pressButton(button);
            const [header, toggle] = view.buttons();
            assert.equal(view.buttons().length, expanded ? 2 : 1);
            assert.equal(header.props["aria-expanded"], expanded);
            assert.equal(header.props.accessibilityLabel, summary);
            assert.equal(toggle?.props["aria-expanded"], expanded ? original : undefined);
            const markdown = (node: ReactTestInstance) => String(node.type) === "SdkMarkdown";
            const markdownNodes = view.tree.root.findAll(markdown);
            assert.deepEqual(markdownNodes.map((n) => n.props.children), [trailing]);
            assert.equal(header.parent!.findAll(markdown).length, 0);
            const wrapViews = view.tree.root.findAll(
              (n) => String(n.type) === "View" && n.props.style?.overflowWrap === "anywhere",
            );
            assert.equal(wrapViews.length, 1);
            assert.equal(markdownNodes[0].parent, wrapViews[0]);
            const rendered = view.text();
            assert.ok(rendered.startsWith(summary));
            assert.ok(rendered.endsWith(trailing));
            assert.equal(rendered.split(receiptLine).length - 1, Number(original));
            for (const part of [...s.ranges, s.foldedAt]) {
              assert.equal(rendered.split(part).length - 1, Number(expanded) + Number(original));
            }
            for (const line of allLines) {
              assert.equal(rendered.split(line).length - 1, 1, line);
            }
            assert.deepEqual(rendered.match(/`[^`]+`/g) ?? [], codes);
            if (original) {
              assert.equal(
                view.tree.root.findAll(
                  (n) => String(n.type) === "Text" && n.props.selectable === true && n.props.children === receiptLine,
                ).length,
                1,
              );
            }
          }
        }
      });

      test(`unordered nested numbered list receipt rejects unsafe or malformed Markdown (${lang}, ${eol}, ${phase})`, (t) => {
        const { transformer, findRenderer } = mountClient(t);
        const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
        for (const [i, text] of sample.negatives.entries()) {
          assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, `negative ${i}`);
        }
        const nl = eol === "LF" ? "\n" : "\r\n";
        const withIntro = assertLosslessSequence(
          run, findRenderer, "Intro." + nl + nl + sample.raw + sample.trailing, phase,
          ["receipt-markdown", "compression-notice", "receipt-markdown"],
          `unordered nested list with intro (${lang}, ${eol})`,
        );
        assert.deepEqual(withIntro[0].data, { markdown: "Intro." + nl + nl + (lang === "greenhouse" ? nl : "") });
        assert.deepEqual(withIntro[2].data, { markdown: sample.trailing });
        const withTail = assertLosslessSequence(
          run, findRenderer, sample.input + nl + sample.receiptLine, phase,
          ["compression-notice", "receipt-markdown", "compression-notice"],
          `unordered nested list with trailing receipt (${lang}, ${eol})`,
        );
        assert.deepEqual(withTail[1].data, { markdown: sample.trailing + nl });
      });
    }
  }
}

const searchHeader = (query: string, count: number, originals: boolean) =>
  originals
    ? `🔍 [ACP] Found 0 summary block(s) for "${query}" — but ${count} folded original(s) match:`
    : `🔍 [ACP] Found ${count} block(s) for "${query}":`;
const SEARCH_MIXED_ZH_SENTENCE = "已向 `[garden]` 提供花园资料继续执行 `spring` 复查、浇水及状态采集。";
const SEARCH_MIXED_EN_SENTENCE = "Shared `[garden]` notes and continued the `spring` check, watering, and status collection.";
const mixedSummary = (locale: string, count: number, originals: boolean) =>
  locale.startsWith("zh")
    ? (originals ? `搜索 · 仅原文命中 ${count} 条` : `搜索 · 命中 ${count} 个块`)
    : (originals ? `Search · ${count} folded ${count === 1 ? "original" : "originals"}` : `Search · ${count} ${count === 1 ? "block" : "blocks"}`);

type SearchView = Awaited<ReturnType<typeof renderPluginItem>>;
type SearchNoticeData = { kind: "search"; raw: string; query: string; count: number; originals: boolean; trailingMarkdown?: string };

function setupSearch(t: TestContext) {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const schema = findRenderer("activity-notice", 1).schema;
  const parse = (text: string, phase: "streaming" | "complete", label: string): SearchNoticeData => {
    const result = run({ item: { type: "assistant_message", text }, phase });
    assert.ok(result && result.items.length === 1, `${label} (${phase}) dropped`);
    const [item] = result.items;
    assert.ok(item.type === "plugin" && item.kind === "activity-notice" && item.version === 1, `${label} (${phase}) kind`);
    const parsed = schema.parse(item.data) as { kind: string; raw: string; trailingMarkdown?: string };
    assert.equal(parsed.kind, "search", `${label} (${phase}) subKind`);
    assert.equal(parsed.raw + (parsed.trailingMarkdown ?? ""), text, `${label} (${phase}) lossless`);
    if (parsed.trailingMarkdown !== undefined) assert.match(parsed.trailingMarkdown, /^\r?\n/, `${label} (${phase}) trailing nl`);
    return parsed as SearchNoticeData;
  };
  return { run, schema, findRenderer, parse };
}

function assertQueryHidden(view: SearchView, query: string, label: string) {
  assert.equal(view.text().includes(query), false, `${label}: query visible outside raw`);
  for (const b of view.buttons()) assert.equal(String(b.props.accessibilityLabel ?? "").includes(query), false, `${label}: query in aria-label`);
}

function assertRawNode(view: SearchView, rawTrimmed: string, count: number) {
  assert.equal(view.tree.root.findAll((n) => String(n.type) === "Text" && n.props.selectable === true && n.props.children === rawTrimmed).length, count);
}

test("mixed activity search parses LF/CRLF, blank-line and single-line prose, streaming growth, and keeps non-target schemas intact", (t) => {
  const { schema, parse } = setupSearch(t);
  const cases = [
    ["", "spring", 5, false, `\n${SEARCH_MIXED_ZH_SENTENCE}`],
    ["\n\n---\n\n", "spring", 5, true, `\n\n${SEARCH_MIXED_ZH_SENTENCE}`],
    ["\r\n---\r\n\r\n", "garden/iris", 1, false, `\r\n${SEARCH_MIXED_EN_SENTENCE}`],
    ["\r\n\r\n", "garden/iris", 1, true, `\r\n\r\n${SEARCH_MIXED_EN_SENTENCE}`],
  ] as const;
  for (const phase of ["streaming", "complete"] as const) {
    for (const [prefix, query, count, originals, trailing] of cases) {
      const raw = prefix + searchHeader(query, count, originals);
      assert.deepEqual(parse(raw + trailing, phase, query), { kind: "search", raw, query, count, originals, trailingMarkdown: trailing });
    }
  }
  const baseHeader = searchHeader("spring", 5, false);
  for (const step of [
    baseHeader, `${baseHeader}\n`, `${baseHeader}\n\n`,
    `${baseHeader}\n\n已向 \`[garden]\` 提供花园资料`,
    `${baseHeader}\n\n${SEARCH_MIXED_ZH_SENTENCE}`,
    `${baseHeader}\n${SEARCH_MIXED_ZH_SENTENCE}`,
    `${baseHeader}\n${SEARCH_MIXED_ZH_SENTENCE}\n\n后续继续采样。`,
  ]) {
    assert.equal(parse(step, "streaming", "growth").trailingMarkdown, step.trimEnd() === baseHeader ? undefined : step.slice(baseHeader.length));
  }
  assert.equal(schema.safeParse({ kind: "search", raw: baseHeader, query: "spring", count: 5, originals: false, trailingMarkdown: 123 }).success, false);
  assert.deepEqual(
    schema.parse({ kind: "search-empty", raw: SAMPLE_ACTIVITY_SEARCH_EMPTY, trailingMarkdown: `\n${SEARCH_MIXED_ZH_SENTENCE}` }),
    { kind: "search-empty", raw: SAMPLE_ACTIVITY_SEARCH_EMPTY, trailingMarkdown: `\n${SEARCH_MIXED_ZH_SENTENCE}` },
  );
  assert.equal(schema.safeParse({ kind: "search-empty", raw: SAMPLE_ACTIVITY_SEARCH_EMPTY, trailingMarkdown: 123 }).success, false);
  assert.deepEqual(schema.parse({ kind: "expand", raw: SAMPLE_ACTIVITY_EXPAND, id: "b2", count: 48, full: false, trailingMarkdown: `\n${SEARCH_MIXED_ZH_SENTENCE}` }), { kind: "expand", raw: SAMPLE_ACTIVITY_EXPAND, id: "b2", count: 48, full: false });
});

test("mixed activity search renders single-line summary, English singular/plural, web Markdown outside card, query only in raw, and raw round-trip", async (t) => {
  const { findRenderer, parse } = setupSearch(t);
  const matrix = [
    ["zh-CN", 5, false], ["zh-CN", 5, true],
    ["en", 5, false], ["en", 1, false], ["en", 5, true], ["en", 1, true],
  ] as const;
  for (const [locale, count, originals] of matrix) {
    const expectedSummary = mixedSummary(locale, count, originals);
    const raw = `---\n${searchHeader("orchard", count, originals)}`;
    const trailing = `\n\n${locale === "zh-CN" ? SEARCH_MIXED_ZH_SENTENCE : SEARCH_MIXED_EN_SENTENCE}`;
    const data = parse(raw + trailing, "complete", `${locale}-${count}-${originals}`);
    const view = await renderPluginItem(t, "activity-notice", 1, data, locale, { platform: "web", compact: count === 1, light: originals, findRenderer });
    const showRawLabel = locale === "en" ? "Show original notice" : "查看原始通知";
    const hideRawLabel = locale === "en" ? "Hide original notice" : "收起原始通知";
    const rawTrimmed = raw.trim();
    for (const [press, expanded, showRaw] of [[null, false, false], [0, true, false], [1, true, true], [1, true, false], [0, false, false]] as const) {
      if (press !== null) await view.pressButton(press);
      const [header, toggle] = view.buttons();
      assert.equal(view.buttons().length, expanded ? 2 : 1);
      assert.equal(header.props["aria-expanded"], expanded);
      assert.equal(header.props.accessibilityState.expanded, expanded);
      assert.equal(header.props.accessibilityLabel, expectedSummary);
      assert.equal(header.findAll((n) => n.props.numberOfLines === 1).length, 1);
      assert.deepEqual(header.findAll((n) => String(n.type) === "Icon").map((n) => n.props.name), ["Search", expanded ? "ChevronDown" : "ChevronRight"]);
      const markdownNodes = view.tree.root.findAll((n) => String(n.type) === "SdkMarkdown");
      assert.deepEqual(markdownNodes.map((n) => n.props.children), [trailing]);
      assert.equal(header.parent!.findAll((n) => String(n.type) === "SdkMarkdown").length, 0);
      const wrapViews = view.tree.root.findAll((n) => String(n.type) === "View" && n.props.style?.overflowWrap === "anywhere");
      assert.equal(wrapViews.length, 1);
      assert.equal(markdownNodes[0].parent, wrapViews[0]);
      const rendered = view.text();
      assert.ok(rendered.startsWith(expectedSummary) && rendered.endsWith(trailing));
      assert.equal(rendered.split(trailing).length - 1, 1);
      assert.equal(rendered.split(rawTrimmed).length - 1, Number(showRaw));
      if (!showRaw) {
        assertQueryHidden(view, "orchard", `${locale}-${count}-${originals}-${expanded}`);
        assert.equal(rendered.includes(locale === "en" ? "Query" : "查询"), false, "mixed details must omit query label");
      } else {
        assert.equal(rendered.split("orchard").length - 1, 1);
      }
      if (!expanded) assert.equal(rendered, expectedSummary + trailing);
      else {
        assert.equal(toggle.props["aria-expanded"], showRaw);
        assert.equal(toggle.props.accessibilityLabel, showRaw ? hideRawLabel : showRawLabel);
        assertRawNode(view, rawTrimmed, Number(showRaw));
      }
    }
    if (locale === "zh-CN" && count === 5 && !originals) {
      await view.pressButton(0);
      await view.pressButton(1);
      const grown = `${trailing}\n\n已记录浇水计划。`;
      await view.updateData({ ...data, trailingMarkdown: grown });
      assert.equal(view.buttons()[0].props["aria-expanded"], true);
      assert.equal(view.buttons()[1].props["aria-expanded"], true);
      assert.equal(view.text().split(grown).length - 1, 1);
      await view.updateData({ kind: "search", raw: searchHeader("orchard", 2, true), query: "orchard", count: 2, originals: true, trailingMarkdown: grown });
      assert.equal(view.buttons().length, 1);
      assert.equal(view.buttons()[0].props["aria-expanded"], false);
    }
  }
});

test("search notices hide credential-hint queries outside raw notice while keeping ordinary standalone search intact", async (t) => {
  const { findRenderer, parse } = setupSearch(t);
  // Fictional synthetic query strings containing credential-hint keywords.
  const secretQueries = [
    ["demo_password_field", "en", false, "pwd"],
    ["demo_passwd_cfg", "en", true, "passwd"],
    ["示例密码配置", "zh-CN", false, "zh-pwd"],
  ] as const;
  for (const [query, locale, originals, label] of secretQueries) {
    const headerLine = searchHeader(query, 5, originals);
    const expectedMixed = mixedSummary(locale, 5, originals);
    const body = locale === "en" ? SEARCH_MIXED_EN_SENTENCE : SEARCH_MIXED_ZH_SENTENCE;
    for (const trailing of ["\n", `\n\n${body}`]) {
      const view = await renderPluginItem(t, "activity-notice", 1, parse(headerLine + trailing, "complete", label), locale, { platform: "web", findRenderer });
      if (trailing !== "\n") {
        assert.equal(view.buttons()[0].findAll((n) => n.props.numberOfLines === 1).length, 1);
        assert.equal(view.buttons()[0].props.accessibilityLabel, expectedMixed);
      }
      assert.ok(view.text().startsWith(expectedMixed));
      assertQueryHidden(view, query, `${label}-closed`);
      await view.pressButton(0);
      assertQueryHidden(view, query, `${label}-details`);
      await view.pressButton(1);
      assertRawNode(view, headerLine, 1);
      assert.equal(view.text().split(query).length - 1, 1);
      await view.pressButton(1);
      assertQueryHidden(view, query, `${label}-hidden`);
      await view.pressButton(0);
      assertQueryHidden(view, query, `${label}-collapsed`);
    }
  }
  for (const [locale, originals, expected] of [
    ["zh-CN", false, "搜索「spring」· 命中 5 个块"], ["zh-CN", true, "搜索「spring」· 仅原文命中 5 条"],
    ["en", false, "Search “spring” · 5 blocks"], ["en", true, "Search “spring” · 5 folded originals"],
  ] as const) {
    const view = await renderNotice(t, `${searchHeader("spring", 5, originals)}\n`, locale, "complete", false);
    assert.equal(view.text(), expected);
    assert.equal(view.buttons()[0].props.accessibilityLabel, expected);
    await view.pressButton(0);
    assert.ok(view.text().includes("spring"));
  }
});

test("credential-hint search stays folded char-by-char across streaming LF, CRLF and blank-line prose with inline code", async (t) => {
  const { findRenderer, parse } = setupSearch(t);
  // Fictional synthetic credential-hint keywords only; labels omit query literals.
  const streams = [
    ["zh-LF-pwd", "zh-CN", "demo_password_field", false, "\n", "已向 `[garden]` 复查。"],
    ["en-CRLF-passwd-orig", "en", "demo_passwd_cfg", true, "\r\n", "Checked `[garden]` notes."],
    ["zh-blank-LF-zhpwd", "zh-CN", "示例密码配置", false, "\n\n", "已核对 `spring` 记录。"],
    ["en-blank-CRLF-pwd", "en", "demo_password_field", false, "\r\n\r\n", "Checked `spring` logs."],
  ] as const;
  for (const [label, locale, query, originals, sep, body] of streams) {
    await t.test(label, async (st) => {
      const header = searchHeader(query, 5, originals);
      const tail = sep + body;
      const view = await renderPluginItem(st, "activity-notice", 1, parse(header, "streaming", `${label}@0`), locale, { platform: "web", findRenderer });
      assertQueryHidden(view, query, `${label}@0`);
      await view.pressButton(0);
      assertQueryHidden(view, query, `${label}@0-details`);
      let hadTrailing = false;
      for (let i = 1; i <= tail.length; i++) {
        const text = header + tail.slice(0, i);
        const data = parse(text, i === tail.length ? "complete" : "streaming", `${label}@${i}`);
        await view.updateData(data);
        const mdNodes = view.tree.root.findAll((n) => String(n.type) === "SdkMarkdown");
        assert.deepEqual(mdNodes.map((n) => n.props.children), data.trailingMarkdown ? [data.trailingMarkdown] : [], `${label}@${i} markdown`);
        const isFirstBody = !hadTrailing && data.trailingMarkdown !== undefined;
        hadTrailing ||= data.trailingMarkdown !== undefined;
        if (view.buttons()[0].props["aria-expanded"] === false && (isFirstBody || i === tail.length || text.endsWith("`"))) {
          await view.pressButton(0);
        }
        assertQueryHidden(view, query, `${label}@${i}`);
      }
      if (view.buttons()[0].props["aria-expanded"] === false) await view.pressButton(0);
      await view.pressButton(1);
      assertRawNode(view, header, 1);
      assert.equal(view.text().split(query).length - 1, 1);
    });
  }
});

test("mixed activity search rejects unsafe, malformed, duplicate, cross-session, warning and truncated inputs, splitting single-line partial prose by phase", (t) => {
  const { run, parse, findRenderer } = setupSearch(t);
  const okBlocks = searchHeader("spring", 5, false);
  const okOriginals = searchHeader("spring", 5, true);
  const body = SEARCH_MIXED_ZH_SENTENCE;
  const partialSingleLine = `${okBlocks}\n已向 \`[garden]\``;
  assert.equal(run({ item: { type: "assistant_message", text: partialSingleLine }, phase: "complete" }), undefined);
  assert.equal(parse(partialSingleLine, "streaming", "single-nl-partial").trailingMarkdown, "\n已向 `[garden]`");
  const negatives = [
    `Example:\n${okBlocks}\n\n${body}`, `回执示例：\n${okOriginals}\n\n${body}`,
    `\`\`\`text\n${okBlocks}\n\`\`\`\n\n${body}`, `~~~\n${okBlocks}\n\n${body}`,
    `> ${okBlocks}\n\n${body}`, `    ${okBlocks}\n\n${body}`, `\t${okOriginals}\n\n${body}`,
    `Prefix ${okBlocks}\n\n${body}`, `Prefix text\n\n${okBlocks}\n\n${body}`,
    `${okBlocks}\n\nError: upstream timeout.`, `${okBlocks}\n\nWarning: retry later.`,
    `${okBlocks}\n\n错误：连接失败。`, `${okOriginals}\n\n告警：稍后重试。`,
    `${okBlocks}\n\n⚠ pending`, `${okBlocks}\n\n[System Error] busy.`,
    `${okBlocks}\n\n[acp-status]\nCOMPRESSED — 1 blocks | 1.0K original → 0.2K summary\n[/acp-status]`,
    `---\n---\n${okBlocks}\n\n${body}`,
    `${searchHeader("spring", 0, false)}\n\n${body}`, `${searchHeader("spring", 0, true)}\n\n${body}`,
    `${searchHeader("   ", 5, false)}\n\n${body}`,
    `🔍 [ACP] Found 5 block(s) for "spring" (session other-1):\n\n${body}`,
    `${okBlocks.slice(0, -1)}\n\n${body}`, `${okBlocks}\r${body}`,
    `${okBlocks}\nmore`, `${okBlocks}\nExtra trailing reply`,
    `${okBlocks}\n\n\`\`\`text\n${body}`, `${okBlocks}\n\n> ${body}`,
    `${okBlocks}\n\n    ${body}`, `${okBlocks}\n\n\`spring`,
  ];
  for (const phase of ["streaming", "complete"] as const) {
    for (const text of negatives) assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, `${phase}: ${JSON.stringify(text)}`);
    const dup = assertLosslessSequence(
      run, findRenderer, `${okBlocks}\n\n${body}\n\n${okBlocks}`, phase,
      ["activity-notice", "receipt-markdown", "activity-notice"],
      "search + body + search",
    );
    assert.equal(dup[0].data.pendingSearch, true);
    assert.equal(dup[2].data.pendingSearch, true);
    assert.deepEqual(dup[1].data, { markdown: `\n\n${body}\n\n` });

    const withComp = assertLosslessSequence(
      run, findRenderer,
      `${okBlocks}\n\n📦 [ACP] Compressed m00001–m00020 → 1 block(s), ~120 tokens saved.] folded at 2032-06-18 14:27:53`,
      phase, ["activity-notice", "compression-notice"], "search + compression",
    );
    assert.equal(withComp[0].data.pendingSearch, true);

    const withExpand = assertLosslessSequence(
      run, findRenderer, `${okBlocks}\n\n📤 [ACP] Block b2 content — 48 item(s)`,
      phase, ["activity-notice", "activity-notice"], "search + expand",
    );
    assert.equal(withExpand[0].data.pendingSearch, true);
    assert.equal(withExpand[1].data.kind, "expand");

    const emptyWithBody = assertLosslessSequence(
      run, findRenderer, `${SEARCH_EMPTY_LINE}\n\n${body}`, phase,
      ["activity-notice"], "search-empty + body",
    );
    assert.deepEqual(emptyWithBody[0].data, {
      kind: "search-empty",
      raw: SEARCH_EMPTY_LINE,
      trailingMarkdown: `\n\n${body}`,
    });
  }
});

test("clean timestamped receipt folds before colon intro and compact narrative unordered bullets across LF, CRLF, leading LF, locale and phases", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const receiptZh = "📦 [ACP] Compressed m92001–m92042 → 1 block(s), ~18420 tokens saved.] folded at 2039-07-04 10:15:28";
  const receiptEn = "📦 [ACP] Compressed m92105–m92140, m92148–m92192 → 2 block(s), ~24680 tokens saved.] folded at 2039-07-04 11:22:35";
  const introZh = "已安排花园值班（`garden`）完成今日检查：";
  const item1Zh = "- 仅核对 `east` 的 **`spring-beds`** 苗床（`green`，记录 `#8` 和 `#9`），保持 `west` 完整。";
  const item2Zh = "- 完成后回传 `garden_id`、`west` 的记录和温度。等待回报中。";
  const introEn = "Scheduled garden duty (`garden`) to finish today's check:";
  const item1En = "- Only check `east` **`spring-beds`** beds (`green`, records `#8` and `#9`), keeping `west` intact.";
  const item2En = "- Return `garden_id`, `west` records, and temperature when done. Waiting for report.";

  const positives = [
    ["zh-LF", "zh-CN", "", receiptZh, "\n", [introZh, item1Zh, item2Zh]],
    ["zh-leading-LF", "zh-CN", "\n", receiptZh, "\n", [introZh, item1Zh, item2Zh]],
    ["zh-CRLF", "zh-CN", "", receiptZh, "\r\n", [introZh, item1Zh, item2Zh]],
    ["zh-leading-CRLF", "zh-CN", "\r\n", receiptZh, "\r\n", [introZh, item1Zh, item2Zh]],
    ["en-LF", "en", "", receiptEn, "\n", [introEn, item1En, item2En]],
    ["en-leading-LF", "en", "\n", receiptEn, "\n", [introEn, item1En, item2En]],
    ["en-CRLF", "en", "", receiptEn, "\r\n", [introEn, item1En, item2En]],
    ["zh-spaced-control", "zh-CN", "", receiptZh, "\n", [introZh, "", item1Zh, item2Zh]],
    ["zh-star-marker", "zh-CN", "", receiptZh, "\n", [introZh, item1Zh.replace(/^- /, "* "), item2Zh.replace(/^- /, "* ")]],
    ["zh-plus-marker", "zh-CN", "", receiptZh, "\n", [introZh, item1Zh.replace(/^- /, "+ "), item2Zh.replace(/^- /, "+ ")]],
  ] as const;

  for (const [label, locale, leading, receipt, eol, bodyLines] of positives) {
    const raw = leading + receipt;
    const trailing = eol + bodyLines.join(eol);
    const text = raw + trailing;
    for (const phase of ["streaming", "complete"] as const) {
      const out = run({ item: { type: "assistant_message", text }, phase });
      assert.ok(out, `${label}@${phase} should fold`);
      const data = out.items[0].data as CompressionNotice;
      assert.equal(data.leadingMarkdown, undefined, `${label}@${phase} leadingMarkdown`);
      assert.equal(data.raw, raw, `${label}@${phase} raw`);
      assert.equal(data.trailingMarkdown, trailing, `${label}@${phase} trailingMarkdown`);
      assert.equal((data.leadingMarkdown ?? "") + data.raw + (data.trailingMarkdown ?? ""), text, `${label}@${phase} lossless`);
    }
    if (label === "zh-LF" || label === "en-CRLF") {
      await t.test(`${label}-render`, async (st) => {
        const out = run({ item: { type: "assistant_message", text }, phase: "complete" })!;
        const view = await renderPluginItem(st, "compression-notice", 1, out.items[0].data, locale, { platform: "web", findRenderer });
        const mdNodes = view.tree.root.findAll((n) => String(n.type) === "SdkMarkdown");
        assert.deepEqual(mdNodes.map((n) => n.props.children), [trailing]);
        await view.pressButton(0);
        await view.pressButton(1);
        assertRawNode(view, receipt, 1);
        await view.pressButton(1);
        await view.pressButton(0);
        assert.equal(view.buttons()[0].props["aria-expanded"], false);
      });
    }
  }
});

test("compact unordered list folding preserves negative guards for short labels, incomplete items, warnings, syntax, duplicates and mixed structures", (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const receipt = "📦 [ACP] Compressed m92001–m92042 → 1 block(s), ~18420 tokens saved.] folded at 2039-07-04 10:15:28";
  const introZh = "已安排花园值班（`garden`）完成今日检查：";
  const item1Zh = "- 仅核对 `east` 的 **`spring-beds`** 苗床（`green`，记录 `#8` 和 `#9`），保持 `west` 完整。";
  const item2Zh = "- 完成后回传 `garden_id`、`west` 的记录和温度。等待回报中。";
  const negatives = [
    `${receipt}\nGarden beds:\n- Mint\n- Iris`,
    `${receipt}\n已安排花园值班：\n- 核对\n- 回传`,
    `${receipt}\nGarden check:\n- east\n- west`,
    `${receipt}\n${introZh}\n${item1Zh}`,
    `${receipt}\n${introZh}\n${item1Zh}\n- 完成后回传 \`garden_id\``,
    `${receipt}\n${introZh}\n${item1Zh}\n${item2Zh}\n- 补充`,
    `示例：\n${receipt}\n${introZh}\n${item1Zh}\n${item2Zh}`,
    `Example:\n${receipt}\n${introZh}\n${item1Zh}\n${item2Zh}`,
    `${receipt}\n${introZh}\n${item1Zh}\n- 告警：温度过高。`,
    `${receipt}\n${introZh}\n${item1Zh}\n- Error: failed.`,
    `${receipt}\n${introZh}\n${item1Zh}\n- 完成后回传 \`garden_id。`,
    `${receipt}\n${introZh}\n- 仅核对 **spring-beds 苗床。\n${item2Zh}`,
    `${receipt}\n${introZh}\n${item1Zh}\n- 完成后回传 [记录](https://example.test。`,
    `📦 [ACP] Compressed m92001–m92042 → 1 block(s), ~18420 tokens saved.\n${introZh}\n${item1Zh}\n${item2Zh}`,
    `${receipt}\n${introZh}\n${item1Zh}\n${item2Zh.replace(/^- /, "* ")}`,
    `${receipt}\n${introZh}\n- 仅核对：\n  1. 检查 \`east\`。`,
    `${receipt}\n${introZh}\n> ${item1Zh}\n> ${item2Zh}`,
    `📦 [ACP] Compressed m92001–m92042 → 1 block(s), ~18420 tokens saved. Retained pinned range m92043–m92050 due to active summary budget.] folded at 2039-07-04 10:15:28\n${introZh}\n${item1Zh}\n${item2Zh}`,
    `📦 [ACP] Compressed m92001–m92042 → 1 block(s), ~18420 tokens saved. Skipped range m92043–m92050 (budget).] folded at 2039-07-04 10:15:28\n${introZh}\n${item1Zh}\n${item2Zh}`,
    `📦 [ACP] Compressed m92001–m92042 → 1 block(s), ~18420 tokens saved. Excluded 2 message(s) carrying unrecoverable media (no stored bytes and no re-access handle in the message) from compression range — folding would destroy them permanently (billion-context#1188/#2609). Ref-based media (remote URL / file id) folds normally since #5620 with its handle recorded in the summary; inline images fold normally too and stay restorable via decompress({ imageRef }).] folded at 2039-07-04 10:15:28\n${introZh}\n${item1Zh}\n${item2Zh}`,
  ];
  for (const phase of ["streaming", "complete"] as const) {
    for (const text of negatives) {
      assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, `${phase}: ${JSON.stringify(text)}`);
    }
    const items = assertLosslessSequence(
      run, findRenderer, `${receipt}\n${receipt}\n${introZh}\n${item1Zh}\n${item2Zh}`, phase,
      ["compression-notice", "compression-notice", "receipt-markdown"],
      "duplicate compact receipt before unordered list",
    );
    assert.deepEqual(items[2].data, { markdown: `\n${introZh}\n${item1Zh}\n${item2Zh}` });
  }
});

const ESTIMATE_LOW_NOTE =
  "NOTE: the token figures in the report above are local estimates and run well below what upstream actually bills "
  + "(tokenizer-dependent; CJK-heavy content is the usual cause). Judge context pressure from BILLED INPUT; "
  + "use the breakdown only to locate what to compress.";

const HEAVY_BILLED_LINE = "BILLED INPUT (upstream usage): 54500 tok · est-view total 60000 tok · ratio 0.9×";

test("overview billing NOTE folds inside the existing card with localized guidance, preserved metadata and lossless raw round-trip", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;

  const cases = [
    {
      id: "upstream-header-LF-1.5",
      text: `📊 [ACP] acp_status result:\n${heavyOverview.replace(HEAVY_BILLED_LINE, `BILLED INPUT (upstream usage): 90000 tok · est-view total 60000 tok · ratio 1.5×\n${ESTIMATE_LOW_NOTE}`)}`,
      bounded: false,
      estimateLow: true as const,
      input: 90000,
      inputFmt: "90,000",
      ratio: "1.5×",
      ageMinutes: undefined as number | undefined,
      render: true,
      locales: ["zh-CN", "en"] as const,
    },
    {
      id: "upstream-header-CRLF-1.5",
      text: `📊 [ACP] acp_status result:\n${heavyOverview.replace(HEAVY_BILLED_LINE, `BILLED INPUT (upstream usage): 90000 tok · est-view total 60000 tok · ratio 1.5×\n${ESTIMATE_LOW_NOTE}`)}`.replaceAll("\n", "\r\n"),
      bounded: false,
      estimateLow: true as const,
      input: 90000,
      inputFmt: "90,000",
      ratio: "1.5×",
      ageMinutes: undefined as number | undefined,
      render: false,
      locales: ["zh-CN", "en"] as const,
    },
    {
      id: "upstream-no-header-measured-2m-LF",
      text: heavyOverview.replace(HEAVY_BILLED_LINE, `BILLED INPUT (upstream usage): 96000 tok, measured 2m ago · est-view total 60000 tok · ratio 1.6×\n${ESTIMATE_LOW_NOTE}`),
      bounded: false,
      estimateLow: true as const,
      input: 96000,
      inputFmt: "96,000",
      ratio: "1.6×",
      ageMinutes: 2,
      render: false,
      locales: ["zh-CN", "en"] as const,
    },
    {
      id: "bounded-header-measured-12m-CRLF",
      text: `📊 [ACP] acp_status result:\n${heavyOverview.replace(HEAVY_BILLED_LINE, `BILLED INPUT (overflow arm (bounded)): 93000 tok, measured 12m ago · est-view total 60000 tok · ratio 1.6×\n${ESTIMATE_LOW_NOTE}`)}`.replaceAll("\n", "\r\n"),
      bounded: true,
      estimateLow: true as const,
      input: 93000,
      inputFmt: "93,000",
      ratio: "1.6×",
      ageMinutes: 12,
      render: true,
      locales: ["zh-CN", "en"] as const,
    },
    {
      id: "no-note-control-LF",
      text: `📊 [ACP] acp_status result:\n${heavyOverview.replace(HEAVY_BILLED_LINE, "BILLED INPUT (upstream usage): 90000 tok · est-view total 60000 tok · ratio 1.5×")}`,
      bounded: false,
      estimateLow: undefined,
      input: 90000,
      inputFmt: "90,000",
      ratio: "1.5×",
      ageMinutes: undefined as number | undefined,
      render: true,
      locales: ["zh-CN", "en"] as const,
    },
  ];

  for (const spec of cases) {
    for (const phase of ["streaming", "complete"] as const) {
      const out = run({ item: { type: "assistant_message", text: spec.text }, phase });
      assert.ok(out && out.items.length === 1, `${spec.id}@${phase} should fold into one overview item`);
      const [item] = out.items;
      assert.equal(item.kind, "overview-notice", `${spec.id}@${phase} kind`);
      const data = item.data as OverviewNotice;
      assert.equal(data.raw, spec.text, `${spec.id}@${phase} lossless raw`);
      assert.ok(data.billed, `${spec.id}@${phase} billed present`);
      assert.equal(data.billed.input, spec.input, `${spec.id}@${phase} billed.input`);
      assert.equal(data.billed.estimated, 60000, `${spec.id}@${phase} billed.estimated`);
      assert.equal(data.billed.ratio, spec.ratio, `${spec.id}@${phase} billed.ratio`);
      assert.equal(data.billed.bounded, spec.bounded, `${spec.id}@${phase} billed.bounded`);
      assert.equal(data.billed.ageMinutes, spec.ageMinutes, `${spec.id}@${phase} billed.ageMinutes`);
      if (spec.estimateLow) {
        assert.equal(data.billed.estimateLow, true, `${spec.id}@${phase} estimateLow flag`);
      } else {
        assert.equal("estimateLow" in data.billed, false, `${spec.id}@${phase} estimateLow omitted when NOTE absent`);
      }
      assert.equal(data.nativeCompaction?.pendingRebase, false, `${spec.id}@${phase} nativeCompaction retained`);
      assert.equal(data.ranges?.total, 3, `${spec.id}@${phase} ranges retained`);
      assert.equal(data.storage, "sqlite", `${spec.id}@${phase} storage retained`);
      assert.equal(data.pckOff, true, `${spec.id}@${phase} pckOff retained`);
    }

    if (spec.render) {
      for (const locale of spec.locales) {
        const en = locale === "en";
        await t.test(`${spec.id}-${locale}`, async (st) => {
          const out = run({ item: { type: "assistant_message", text: spec.text }, phase: "complete" })!;
          const view = await renderPluginItem(st, "overview-notice", 1, out.items[0].data, locale, { platform: "web", findRenderer });
          const title = view.text();
          const [header] = view.buttons();
          assert.equal(header.props["aria-expanded"], false);
          assert.match(title, en ? /Native compaction/ : /原生压缩/);
          assert.match(title, en ? /Synced/ : /已同步/);
          assert.match(header.props.accessibilityLabel, new RegExp(spec.inputFmt));
          assert.match(header.props.accessibilityLabel, en ? /3 compressible ranges/ : /3 段可压缩/);
          assert.doesNotMatch(title, /NOTE:|tokenizer-dependent|CJK-heavy|本地估算偏低|The local estimate is low|\[acp-status\]/);
          assert.doesNotMatch(header.props.accessibilityLabel, /NOTE:|tokenizer-dependent|CJK-heavy|本地估算偏低|The local estimate is low/);

          await view.pressButton(0);
          const details = view.text().slice(title.length);
          const billedPrefix = spec.bounded
            ? (en ? "Overflow est. \\(bounded\\)" : "溢出估算（上限）")
            : (en ? "Upstream billed" : "上游计费输入");
          assert.match(details, new RegExp(`${billedPrefix}${spec.inputFmt}`));
          assert.match(details, en ? /Local estimate60,000/ : /本地估算60,000/);
          if (spec.ageMinutes !== undefined) {
            assert.match(details, en ? new RegExp(`measured ${spec.ageMinutes}m ago`) : new RegExp(`${spec.ageMinutes} 分钟前测量`));
          }
          assert.doesNotMatch(details, /NOTE:|tokenizer-dependent|CJK-heavy/);

          const upstreamMsg = en
            ? "The local estimate is low. Use upstream billed usage to assess context pressure."
            : "本地估算偏低，请按上游计费用量判断上下文压力。";
          const boundedMsg = en
            ? "The local estimate is low. Use the upper bound on upstream usage to assess context pressure."
            : "本地估算偏低，请按上游用量上界判断上下文压力。";
          if (!spec.estimateLow) {
            assert.equal(details.includes(upstreamMsg), false);
            assert.equal(details.includes(boundedMsg), false);
          } else if (spec.bounded) {
            assert.equal(details.includes(boundedMsg), true);
            assert.equal(details.includes(upstreamMsg), false);
          } else {
            assert.equal(details.includes(upstreamMsg), true);
            assert.equal(details.includes(boundedMsg), false);
          }

          await view.pressButton(1);
          assertRawNode(view, spec.text, 1);
          await view.pressButton(1);
          await view.pressButton(0);
          assert.equal(view.buttons()[0].props["aria-expanded"], false);
        });
      }
    }
  }
});

test("overview billing NOTE rejects partial, rewritten, standalone, detached, duplicate, unknown, error, mixed and invalid ratio cases", (t) => {
  const { transformer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const baseLine = "BILLED INPUT (upstream usage): 90000 tok · est-view total 60000 tok · ratio 1.5×";
  const withBilled = (replacement: string) => heavyOverview.replace(HEAVY_BILLED_LINE, replacement);

  const negatives = [
    withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE.slice(0, -1)}`),
    withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE.split(". ")[0]}.`),
    withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE.replace("well below", "below")}`),
    withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE.replace("CJK-heavy", "mixed")}`),
    withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE.replace("NOTE:", "note:")}`),
    withBilled(`${baseLine}\n ${ESTIMATE_LOW_NOTE}`),
    withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE} `),
    withBilled(`${baseLine} \n${ESTIMATE_LOW_NOTE}`),
    withBilled(ESTIMATE_LOW_NOTE),
    withBilled(`${baseLine}\n\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE}\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`${baseLine}\nNOTE: synthetic extra remark.`),
    withBilled(`${baseLine}\nERROR: billing telemetry unavailable.`),
    `Intro prose\n${withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE}`)}`,
    `${withBilled(`${baseLine}\n${ESTIMATE_LOW_NOTE}`)}\nTrailing prose`,
    withBilled(`BILLED INPUT (upstream usage): 90000 tok\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`BILLED INPUT (upstream usage): 90000 tok · est-view total 60000 tok\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`BILLED INPUT (upstream usage): 90000 tok · est-view total 0 tok · ratio 1.5×\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`BILLED INPUT (upstream usage): 14900 tok · est-view total 10000 tok · ratio 1.5×\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`BILLED INPUT (upstream usage): 89999 tok · est-view total 60000 tok · ratio 1.5×\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`BILLED INPUT (upstream usage): 90000 tok · est-view total 60000 tok · ratio 1.6×\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`BILLED INPUT (upstream usage): 93000 tok · est-view total 60000 tok · ratio 1.5×\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`BILLED INPUT (upstream usage): 90000 tok, measured 1m ago · est-view total 60000 tok · ratio 1.5×\n${ESTIMATE_LOW_NOTE}`),
    withBilled(`${baseLine}`).replace(startedHeavy, `${startedHeavy}\n${ESTIMATE_LOW_NOTE}`),
    sampleOverview.replace(
      "BILLED INPUT (upstream usage): 21457 tok · est-view total 1325700 tok · ratio 0.0×",
      `BILLED INPUT (upstream usage): 21457 tok · est-view total 1325700 tok · ratio 0.0×\n${ESTIMATE_LOW_NOTE}`,
    ),
  ];

  for (const phase of ["streaming", "complete"] as const) {
    for (const text of negatives) {
      assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, `${phase}: ${JSON.stringify(text)}`);
    }
  }
});

type SearchBatchEntry = { count: number; originals: boolean };
type SearchBatchData = {
  kind: "search-batch";
  raw: string;
  entries: SearchBatchEntry[];
  trailingMarkdown?: string;
};

const batchSummary = (locale: string, count: number) =>
  locale.startsWith("zh") ? `搜索 · ${count} 次` : `Search · ${count} searches`;

// Fictional synthetic credential-hint query literals only.
const BATCH_PWD_QUERY = "fake_password_fixture_batch";
const BATCH_PASSWD_QUERY = "fake_passwd_entry_batch";
const BATCH_ZH_PWD_QUERY = "示例密码占位词_批次";

function setupSearchBatch(t: TestContext) {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const schema = findRenderer("activity-notice", 1).schema;
  const parseBatch = (text: string, phase: "streaming" | "complete", label: string): SearchBatchData => {
    const result = run({ item: { type: "assistant_message", text }, phase });
    assert.ok(result && result.items.length === 1, `${label} (${phase}) did not emit one item`);
    const [item] = result.items;
    assert.ok(item.type === "plugin" && item.kind === "activity-notice" && item.version === 1, `${label} (${phase}) kind`);
    const parsed = schema.parse(item.data) as Record<string, unknown>;
    assert.equal(parsed.kind, "search-batch", `${label} (${phase}) subKind`);
    const expectedKeys = parsed.trailingMarkdown === undefined
      ? ["entries", "kind", "raw"]
      : ["entries", "kind", "raw", "trailingMarkdown"];
    assert.deepEqual(Object.keys(parsed).sort(), expectedKeys, `${label} (${phase}) keys`);
    const entries = parsed.entries as Record<string, unknown>[];
    for (const entry of entries) {
      assert.deepEqual(Object.keys(entry).sort(), ["count", "originals"], `${label} (${phase}) entry keys`);
    }
    const data = parsed as unknown as SearchBatchData;
    assert.equal(data.raw + (data.trailingMarkdown ?? ""), text, `${label} (${phase}) lossless`);
    if (data.trailingMarkdown !== undefined) {
      assert.match(data.trailingMarkdown, /^\r?\n/, `${label} (${phase}) trailing starts with newline`);
    }
    return data;
  };
  return { run, schema, findRenderer, parseBatch };
}

function assertQueriesHidden(view: SearchView, queries: readonly string[], label: string) {
  const rendered = view.text();
  for (const query of queries) {
    assert.equal(rendered.includes(query), false, `${label}: query visible outside raw`);
    for (const button of view.buttons()) {
      assert.equal(String(button.props.accessibilityLabel ?? "").includes(query), false, `${label}: query in aria-label`);
    }
  }
}

function assertBatchDetailsOrder(detailsText: string, entries: readonly SearchBatchEntry[], locale: string, label: string) {
  let cursor = 0;
  const isZh = locale.startsWith("zh");
  for (const [idx, entry] of entries.entries()) {
    const countLabel = entry.count.toLocaleString(locale);
    const pattern = entry.originals
      ? (isZh
        ? new RegExp(`${countLabel}\\s*条`)
        : new RegExp(`${countLabel}\\s+(?:folded\\s+)?original${entry.count === 1 ? "(?!s)" : "s"}`, "i"))
      : (isZh
        ? new RegExp(`${countLabel}\\s*个(?:摘要)?块`)
        : new RegExp(`${countLabel}\\s+(?:summary\\s+)?block${entry.count === 1 ? "(?!s)" : "s"}`, "i"));
    const match = pattern.exec(detailsText.slice(cursor));
    assert.ok(match, `${label}: missing ordered detail for entry ${idx} (${entry.count}, originals=${entry.originals}) in ${JSON.stringify(detailsText)}`);
    cursor += match.index + match[0].length;
    if (entry.originals) {
      const segment = detailsText.slice(Math.max(0, cursor - match[0].length - 12), cursor + 12);
      assert.match(segment, isZh ? /原文/ : /original/i, `${label}: entry ${idx} must indicate originals`);
    }
  }
}

test("search-batch parses consecutive search headers across LF/CRLF, separators, duplicates, mixed originals, 3 entries and trailing Markdown", (t) => {
  const { schema, parseBatch } = setupSearchBatch(t);
  const h1 = searchHeader("garden/spring-notes", 5, false);
  const h2Pwd = searchHeader(BATCH_PWD_QUERY, 5, false);
  const h2Orig = searchHeader(BATCH_PASSWD_QUERY, 1, true);
  const h3 = searchHeader("garden/autumn-notes", 12, false);

  // Exact user-feedback shape: leading LF + H1 + LF LF + H2 + LF (no body, keeps trailing LF)
  const feedbackShape = `\n${h1}\n\n${h2Pwd}\n`;
  for (const phase of ["streaming", "complete"] as const) {
    assert.deepEqual(parseBatch(feedbackShape, phase, "feedback-shape"), {
      kind: "search-batch",
      raw: feedbackShape,
      entries: [{ count: 5, originals: false }, { count: 5, originals: false }],
    });
  }

  // Migrated from old conflicting negative case: consecutive blocks + originals followed by valid Markdown
  const migratedOldNegative = `${searchHeader("spring", 5, false)}\n${searchHeader("spring", 5, true)}\n\n${SEARCH_MIXED_ZH_SENTENCE}`;
  for (const phase of ["streaming", "complete"] as const) {
    const parsed = parseBatch(migratedOldNegative, phase, "migrated-old-negative");
    assert.equal(parsed.raw, `${searchHeader("spring", 5, false)}\n${searchHeader("spring", 5, true)}`);
    assert.equal(parsed.trailingMarkdown, `\n\n${SEARCH_MIXED_ZH_SENTENCE}`);
    assert.deepEqual(parsed.entries, [{ count: 5, originals: false }, { count: 5, originals: true }]);
  }

  const variants: Array<{ label: string; text: string; raw: string; trailingMarkdown?: string; entries: SearchBatchEntry[] }> = [
    { label: "LF-single-no-end-nl", text: `${h1}\n${h2Pwd}`, raw: `${h1}\n${h2Pwd}`, entries: [{ count: 5, originals: false }, { count: 5, originals: false }] },
    { label: "LF-blank-trailing-nl2", text: `\n${h1}\n\n${h2Orig}\n\n`, raw: `\n${h1}\n\n${h2Orig}\n\n`, entries: [{ count: 5, originals: false }, { count: 1, originals: true }] },
    { label: "LF-ws-blank-line", text: `${h1}\n \n${h2Orig}\n`, raw: `${h1}\n \n${h2Orig}\n`, entries: [{ count: 5, originals: false }, { count: 1, originals: true }] },
    { label: "CRLF-single-trailing", text: `\r\n${h1}\r\n${h2Pwd}\r\n`, raw: `\r\n${h1}\r\n${h2Pwd}\r\n`, entries: [{ count: 5, originals: false }, { count: 5, originals: false }] },
    { label: "CRLF-blank-dash-prefix", text: `\r\n---\r\n\r\n${h1}\r\n\r\n${h2Orig}\r\n`, raw: `\r\n---\r\n\r\n${h1}\r\n\r\n${h2Orig}\r\n`, entries: [{ count: 5, originals: false }, { count: 1, originals: true }] },
    { label: "LF-ws-dash-prefix", text: `  \n\t\n---\t\n \n${h1}\n\n${h2Pwd}\n`, raw: `  \n\t\n---\t\n \n${h1}\n\n${h2Pwd}\n`, entries: [{ count: 5, originals: false }, { count: 5, originals: false }] },
    { label: "duplicate-identical-query", text: `\n${h1}\n\n${h1}\n`, raw: `\n${h1}\n\n${h1}\n`, entries: [{ count: 5, originals: false }, { count: 5, originals: false }] },
    { label: "duplicate-query-mixed-orig", text: `${h1}\n${searchHeader("garden/spring-notes", 2, true)}\n`, raw: `${h1}\n${searchHeader("garden/spring-notes", 2, true)}\n`, entries: [{ count: 5, originals: false }, { count: 2, originals: true }] },
    { label: "both-originals", text: `${searchHeader("iris", 3, true)}\n\n${searchHeader(BATCH_ZH_PWD_QUERY, 1, true)}\n`, raw: `${searchHeader("iris", 3, true)}\n\n${searchHeader(BATCH_ZH_PWD_QUERY, 1, true)}\n`, entries: [{ count: 3, originals: true }, { count: 1, originals: true }] },
    { label: "three-mixed-entries-LF", text: `\n---\n\n${h1}\n\n${h2Orig}\n${h3}\n`, raw: `\n---\n\n${h1}\n\n${h2Orig}\n${h3}\n`, entries: [{ count: 5, originals: false }, { count: 1, originals: true }, { count: 12, originals: false }] },
    { label: "trailing-blank-zh-LF", text: `\n${h1}\n\n${h2Pwd}\n\n${SEARCH_MIXED_ZH_SENTENCE}`, raw: `\n${h1}\n\n${h2Pwd}`, trailingMarkdown: `\n\n${SEARCH_MIXED_ZH_SENTENCE}`, entries: [{ count: 5, originals: false }, { count: 5, originals: false }] },
    { label: "trailing-single-en-CRLF", text: `\r\n---\r\n\r\n${h1}\r\n\r\n${h2Orig}\r\n${SEARCH_MIXED_EN_SENTENCE}`, raw: `\r\n---\r\n\r\n${h1}\r\n\r\n${h2Orig}`, trailingMarkdown: `\r\n${SEARCH_MIXED_EN_SENTENCE}`, entries: [{ count: 5, originals: false }, { count: 1, originals: true }] },
    { label: "three-trailing-multi-para-LF", text: `${h1}\n${h2Orig}\n\n${h3}\n\n${SEARCH_MIXED_ZH_SENTENCE}\n\n后续记录已更新。`, raw: `${h1}\n${h2Orig}\n\n${h3}`, trailingMarkdown: `\n\n${SEARCH_MIXED_ZH_SENTENCE}\n\n后续记录已更新。`, entries: [{ count: 5, originals: false }, { count: 1, originals: true }, { count: 12, originals: false }] },
  ];
  for (const phase of ["streaming", "complete"] as const) {
    for (const v of variants) {
      const parsed = parseBatch(v.text, phase, v.label);
      const expected: SearchBatchData = {
        kind: "search-batch",
        raw: v.raw,
        entries: v.entries,
        ...(v.trailingMarkdown !== undefined ? { trailingMarkdown: v.trailingMarkdown } : {}),
      };
      assert.deepEqual(parsed, expected, `${v.label} (${phase})`);
    }
  }

  // Schema boundary checks
  assert.equal(schema.safeParse({ kind: "search-batch", raw: h1, entries: [] }).success, false);
  assert.equal(schema.safeParse({ kind: "search-batch", raw: h1, entries: [{ count: 5, originals: false }] }).success, false);
  assert.equal(schema.safeParse({ kind: "search-batch", raw: `${h1}\n${h2Pwd}`, entries: [{ count: 0, originals: false }, { count: 2, originals: false }] }).success, false);
  assert.equal(schema.safeParse({ kind: "search-batch", raw: `${h1}\n${h2Pwd}`, entries: [{ count: -1, originals: false }, { count: 2, originals: false }] }).success, false);
  assert.equal(schema.safeParse({ kind: "search-batch", raw: `${h1}\n${h2Pwd}`, entries: [{ count: 1.5, originals: false }, { count: 2, originals: false }] }).success, false);
  assert.equal(schema.safeParse({ kind: "search-batch", raw: `${h1}\n${h2Pwd}`, entries: [{ count: 5, originals: "false" }, { count: 2, originals: false }] }).success, false);
  assert.equal(schema.safeParse({ kind: "search-batch", raw: `${h1}\n${h2Pwd}`, entries: [{ count: 5, originals: false }, { count: 2, originals: false }], trailingMarkdown: 42 }).success, false);
  const extraQueryCheck = schema.safeParse({
    kind: "search-batch",
    raw: `${h1}\n${h2Pwd}`,
    entries: [{ count: 5, originals: false, query: BATCH_PWD_QUERY }, { count: 2, originals: true }],
  });
  if (extraQueryCheck.success) {
    const parsedEntries = (extraQueryCheck.data as { entries: Record<string, unknown>[] }).entries;
    assert.deepEqual(parsedEntries.map((e) => Object.keys(e).sort()), [["count", "originals"], ["count", "originals"]]);
  }
});

test("search-batch renders single card without summing counts or leaking queries, orders details, renders Markdown once outside card, and round-trips raw", async (t) => {
  const { findRenderer, parseBatch } = setupSearchBatch(t);
  const q1 = "garden/spring-notes";
  const q2 = BATCH_PWD_QUERY;
  const q3 = "garden/autumn-notes";
  const h1 = searchHeader(q1, 5, false);
  const h2 = searchHeader(q2, 5, false);
  const h2Orig = searchHeader(BATCH_PASSWD_QUERY, 1, true);
  const h3 = searchHeader(q3, 12, false);

  const scenarios = [
    {
      label: "feedback-no-body",
      input: `\n${h1}\n\n${h2}\n`,
      queries: [q1, q2],
      entries: [{ count: 5, originals: false }, { count: 5, originals: false }],
      trailing: undefined as string | undefined,
    },
    {
      label: "three-mixed-with-body-CRLF",
      input: `\r\n---\r\n\r\n${h1}\r\n\r\n${h2Orig}\r\n${h3}\r\n\r\n${SEARCH_MIXED_ZH_SENTENCE}`,
      queries: [q1, BATCH_PASSWD_QUERY, q3],
      entries: [{ count: 5, originals: false }, { count: 1, originals: true }, { count: 12, originals: false }],
      trailing: `\r\n\r\n${SEARCH_MIXED_ZH_SENTENCE}`,
    },
  ];

  for (const s of scenarios) {
    const totalBlocks = s.entries.reduce((acc, e) => acc + e.count, 0);
    for (const [locale, compact, light, platform, omitFontSize] of [
      ["zh-CN", true, true, "web", false],
      ["zh-CN", false, false, "web", false],
      ["en", true, false, "ios", true],
      ["en", false, true, "web", false],
    ] as const) {
      const tag = `${s.label}-${locale}-${compact ? "narrow" : "wide"}-${light ? "light" : "dark"}`;
      const body = s.trailing
        ? (locale === "en" ? s.trailing.replace(SEARCH_MIXED_ZH_SENTENCE, SEARCH_MIXED_EN_SENTENCE) : s.trailing)
        : undefined;
      const fullInput = body ? s.input.slice(0, -s.trailing!.length) + body : s.input;
      const data = parseBatch(fullInput, "complete", tag);
      const expectedSummary = batchSummary(locale, s.entries.length);
      const rawTrimmed = data.raw.trim();
      const showRawLabel = locale === "en" ? "Show original notice" : "查看原始通知";
      const hideRawLabel = locale === "en" ? "Hide original notice" : "收起原始通知";
      const view = await renderPluginItem(t, "activity-notice", 1, data, locale, {
        compact, light, platform, omitFontSize, findRenderer,
      });

      const checkBody = () => {
        const mdNodes = view.tree.root.findAll((n) => String(n.type) === "SdkMarkdown");
        assert.deepEqual(mdNodes.map((n) => n.props.children), body ? [body] : [], `${tag} markdown nodes`);
        const header = view.buttons()[0];
        assert.equal(header.parent!.findAll((n) => String(n.type) === "SdkMarkdown").length, 0, `${tag} markdown inside card`);
        if (body && platform === "web") {
          const wraps = view.tree.root.findAll((n) => String(n.type) === "View" && n.props.style?.overflowWrap === "anywhere");
          assert.equal(wraps.length, 1, `${tag} web wrap`);
          assert.equal(mdNodes[0].parent, wraps[0], `${tag} markdown parent`);
        }
      };

      for (const [press, expanded, showRaw] of [[null, false, false], [0, true, false], [1, true, true], [1, true, false], [0, false, false]] as const) {
        if (press !== null) await view.pressButton(press);
        checkBody();
        const [header, toggle] = view.buttons();
        assert.equal(view.buttons().length, expanded ? 2 : 1, `${tag} button count`);
        assert.equal(header.props["aria-expanded"], expanded, `${tag} header expanded`);
        assert.equal(header.props.accessibilityState.expanded, expanded, `${tag} a11y expanded`);
        assert.equal(header.props.accessibilityLabel, expectedSummary, `${tag} aria-label`);
        assert.equal(header.findAll((n) => n.props.numberOfLines === 1).length, 1, `${tag} singleLine`);
        assert.deepEqual(
          header.findAll((n) => String(n.type) === "Icon").map((n) => n.props.name),
          ["Search", expanded ? "ChevronDown" : "ChevronRight"],
          `${tag} icons`,
        );

        const rendered = view.text();
        assert.ok(rendered.startsWith(expectedSummary), `${tag} starts with summary`);
        assert.equal(rendered.includes(String(totalBlocks)), false, `${tag} must not sum block counts (${totalBlocks})`);
        if (body) {
          assert.ok(rendered.endsWith(body), `${tag} ends with body`);
          assert.equal(rendered.split(body).length - 1, 1, `${tag} body rendered once`);
        }
        if (!expanded) {
          assert.equal(rendered, expectedSummary + (body ?? ""), `${tag} collapsed text`);
          assertQueriesHidden(view, s.queries, `${tag}-closed`);
        } else {
          assert.equal(toggle.props["aria-expanded"], showRaw, `${tag} raw toggle expanded`);
          assert.equal(toggle.props.accessibilityLabel, showRaw ? hideRawLabel : showRawLabel, `${tag} raw toggle label`);
          assertRawNode(view, rawTrimmed, Number(showRaw));
          if (!showRaw) {
            assertQueriesHidden(view, s.queries, `${tag}-details`);
            assert.equal(rendered.includes(locale === "en" ? "Query" : "查询"), false, `${tag} must omit query label`);
          } else {
            for (const q of s.queries) {
              assert.equal(rendered.split(q).length - 1, 1, `${tag} query ${q} visible once in raw`);
            }
          }
          const detailsSlice = rendered.slice(expectedSummary.length, body ? rendered.length - body.length : undefined);
          assertBatchDetailsOrder(detailsSlice, s.entries, locale, `${tag}-details-${showRaw}`);
        }
      }
    }
  }

  // Live transition from single search -> 2-entry batch -> 3-entry batch + trailing Markdown
  const view = await renderPluginItem(t, "activity-notice", 1, {
    kind: "search", raw: h1, query: q1, count: 5, originals: false,
  }, "zh-CN", { platform: "web", findRenderer });
  assert.equal(view.text(), `搜索「${q1}」· 命中 5 个块`);
  await view.updateData(parseBatch(`${h1}\n\n${h2}\n`, "streaming", "grow-2"));
  assert.equal(view.text(), "搜索 · 2 次");
  assertQueriesHidden(view, [q1, q2], "grow-2");
  await view.updateData(parseBatch(`${h1}\n\n${h2Orig}\n${h3}\n\n${SEARCH_MIXED_ZH_SENTENCE}`, "complete", "grow-3"));
  assert.equal(view.text(), `搜索 · 3 次\n\n${SEARCH_MIXED_ZH_SENTENCE}`);
  assertQueriesHidden(view, [q1, BATCH_PASSWD_QUERY, q3], "grow-3");
});

test("search-batch hides strict trailing header prefixes char-by-char while streaming without inflating count and rejects truncated headers on complete", async (t) => {
  const { run, schema, findRenderer } = setupSearchBatch(t);
  const h1 = searchHeader("garden/spring-notes", 5, false);
  const h2Pwd = searchHeader(BATCH_PWD_QUERY, 5, false);
  const h2Orig = searchHeader(BATCH_PASSWD_QUERY, 2, true);
  const h3ZhPwd = searchHeader(BATCH_ZH_PWD_QUERY, 4, false);

  const cases = [
    {
      label: "h1-then-growing-h2-pwd-LF",
      locale: "zh-CN",
      prefix: `\n${h1}\n\n`,
      growing: h2Pwd,
      strictStart: '🔍 [ACP] Found 5 block(s) for "',
      expectedCompleteCount: 1,
      firstOrdinaryQuery: "garden/spring-notes",
      alwaysHiddenQueries: [BATCH_PWD_QUERY],
      strictHiddenQueries: ["garden/spring-notes", BATCH_PWD_QUERY],
      finalSuffix: "\n",
      expectedFinalEntries: [{ count: 5, originals: false }, { count: 5, originals: false }],
      trailing: undefined as string | undefined,
    },
    {
      label: "h1-then-growing-h2-orig-passwd-CRLF",
      locale: "en",
      prefix: `${h1}\r\n`,
      growing: h2Orig,
      strictStart: '🔍 [ACP] Found 0 summary block(s) for "',
      expectedCompleteCount: 1,
      firstOrdinaryQuery: "garden/spring-notes",
      alwaysHiddenQueries: [BATCH_PASSWD_QUERY],
      strictHiddenQueries: ["garden/spring-notes", BATCH_PASSWD_QUERY],
      finalSuffix: "\r\n",
      expectedFinalEntries: [{ count: 5, originals: false }, { count: 2, originals: true }],
      trailing: undefined as string | undefined,
    },
    {
      label: "h1-h2-then-growing-h3-zhpwd-with-body",
      locale: "zh-CN",
      prefix: `\n${h1}\n\n${h2Orig}\n`,
      growing: h3ZhPwd,
      strictStart: '🔍 [ACP] Found 4 block(s) for "',
      expectedCompleteCount: 2,
      firstOrdinaryQuery: null as string | null,
      alwaysHiddenQueries: ["garden/spring-notes", BATCH_PASSWD_QUERY, BATCH_ZH_PWD_QUERY],
      strictHiddenQueries: ["garden/spring-notes", BATCH_PASSWD_QUERY, BATCH_ZH_PWD_QUERY],
      finalSuffix: `\n\n${SEARCH_MIXED_ZH_SENTENCE}`,
      expectedFinalEntries: [{ count: 5, originals: false }, { count: 2, originals: true }, { count: 4, originals: false }],
      trailing: `\n\n${SEARCH_MIXED_ZH_SENTENCE}`,
    },
  ];

  for (const c of cases) {
    await t.test(c.label, async (st) => {
      const chars = Array.from(c.growing);
      let seenMatchedInStrict = false;
      const initial = run({ item: { type: "assistant_message", text: c.prefix }, phase: "streaming" });
      assert.ok(initial && initial.items.length === 1, `${c.label} initial prefix must fold`);
      const view = await renderPluginItem(
        st,
        "activity-notice",
        1,
        schema.parse(initial.items[0].data),
        c.locale,
        { platform: "web", compact: true, findRenderer },
      );
      // Preserve standalone ordinary single-search display before the 2nd header prefix starts
      // (compact summary may clip long queries, so check the full header accessibilityLabel).
      if (c.firstOrdinaryQuery) {
        assert.equal(
          String(view.buttons()[0].props.accessibilityLabel ?? "").includes(c.firstOrdinaryQuery),
          true,
          `${c.label} standalone first search must keep query`,
        );
      }

      for (let i = 1; i < chars.length; i++) {
        const partial = chars.slice(0, i).join("");
        const text = c.prefix + partial;
        // Complete phase MUST NEVER mis-fold a truncated trailing search header
        assert.equal(
          run({ item: { type: "assistant_message", text }, phase: "complete" }),
          undefined,
          `${c.label}@${i} complete must reject truncated header`,
        );

        const streaming = run({ item: { type: "assistant_message", text }, phase: "streaming" });
        const inStrictPrefix = partial.startsWith(c.strictStart);
        if (inStrictPrefix) {
          assert.ok(streaming && streaming.items.length === 1, `${c.label}@${i} streaming must fold strict prefix`);
          seenMatchedInStrict = true;
        } else if (seenMatchedInStrict) {
          assert.fail(`${c.label}@${i} regressed after strict prefix`);
        }

        if (streaming) {
          const [item] = streaming.items;
          assert.equal(item.kind, "activity-notice");
          assert.equal(item.version, 1);
          const data = schema.parse(item.data) as { kind: string; raw: string; trailingMarkdown?: string; entries?: SearchBatchEntry[] };
          assert.equal(data.trailingMarkdown, undefined, `${c.label}@${i} must not put partial header in trailingMarkdown`);
          assert.equal(data.raw, text, `${c.label}@${i} must preserve raw losslessly`);
          if (c.expectedCompleteCount === 1) {
            assert.equal(data.kind, "search", `${c.label}@${i} must not inflate to search-batch`);
          } else {
            assert.equal(data.kind, "search-batch", `${c.label}@${i} stays search-batch`);
            assert.equal(data.entries?.length, c.expectedCompleteCount, `${c.label}@${i} must not inflate entry count`);
          }
          const hidden = inStrictPrefix ? c.strictHiddenQueries : c.alwaysHiddenQueries;
          await view.updateData(data);
          assertQueriesHidden(view, hidden, `${c.label}@${i}-closed`);
          await view.pressButton(0);
          assertQueriesHidden(view, hidden, `${c.label}@${i}-details`);
          await view.pressButton(0);
        }
      }

      // Closing colon completes the header
      const completedText = c.prefix + c.growing + c.finalSuffix;
      for (const phase of ["streaming", "complete"] as const) {
        const finalOut = run({ item: { type: "assistant_message", text: completedText }, phase });
        assert.ok(finalOut && finalOut.items.length === 1, `${c.label} final ${phase}`);
        const finalData = schema.parse(finalOut.items[0].data) as SearchBatchData;
        assert.equal(finalData.kind, "search-batch");
        assert.deepEqual(finalData.entries, c.expectedFinalEntries);
        assert.equal(finalData.trailingMarkdown, c.trailing);
        assert.equal(finalData.raw + (finalData.trailingMarkdown ?? ""), completedText);
        if (phase === "complete") {
          await view.updateData(finalData);
          const expectedSum = batchSummary(c.locale, c.expectedFinalEntries.length);
          assert.ok(view.text().startsWith(expectedSum));
          assertQueriesHidden(view, c.strictHiddenQueries, `${c.label}-final-closed`);
          await view.pressButton(0);
          assertQueriesHidden(view, c.strictHiddenQueries, `${c.label}-final-details`);
          await view.pressButton(1);
          assertRawNode(view, finalData.raw.trim(), 1);
          for (const q of c.strictHiddenQueries) {
            assert.equal(view.text().split(q).length - 1, 1);
          }
        }
      }
    });
  }

  // Diverging from a strict prefix into an invalid header must fall back cleanly in both phases
  const diverged = [
    `${h1}\n\n🔍 [ACP] Found 5 block(s) for "garden" in other sessions:`,
    `${h1}\n\n🔍 [ACP] Found 5 block(s) for "garden": extra`,
    `${h1}\n\n🔍 [ACP] Found 5 block(s) for "   ":`,
    `${h1}\n\n🔍 [ACP] Found 0 block(s) for "garden":`,
    `${h1}\n\n🔍 [ACP] Found 0 summary block(s) for "garden" — but 0 folded original(s) match:`,
    `${h1}\n\n${h2Pwd.slice(0, -1)}\n\n${SEARCH_MIXED_ZH_SENTENCE}`,
  ];
  for (const phase of ["streaming", "complete"] as const) {
    for (const bad of diverged) {
      assert.equal(run({ item: { type: "assistant_message", text: bad }, phase }), undefined, `${phase}: ${JSON.stringify(bad)}`);
    }
    const hitPlusEmpty = assertLosslessSequence(
      run, findRenderer, `${h1}\n\n${SEARCH_EMPTY_LINE}`, phase,
      ["activity-notice"], "search hit + search-empty batch",
    );
    assert.deepEqual(hitPlusEmpty[0].data, {
      kind: "search-batch",
      raw: `${h1}\n\n${SEARCH_EMPTY_LINE}`,
      entries: [{ count: 5, originals: false }, { kind: "search-empty" }],
    });
  }
});

test("search-batch rejects errors, quotes, examples, cross-session, other notices, embedded notices, invalid separators and trailing fragments", (t) => {
  const { run, findRenderer } = setupSearchBatch(t);
  const h1 = searchHeader("garden/spring-notes", 5, false);
  const h2 = searchHeader("garden/autumn-notes", 3, true);
  const body = SEARCH_MIXED_ZH_SENTENCE;

  const negatives = [
    // Examples, quotes, code fences, indentation, leading prose
    `Example:\n${h1}\n\n${h2}`,
    `回执示例：\n${h1}\n\n${h2}\n\n${body}`,
    `Prefix ${h1}\n\n${h2}`,
    `> ${h1}\n> ${h2}`,
    `> ${h1}\n\n${h2}`,
    `${h1}\n\n> ${h2}`,
    `\`\`\`text\n${h1}\n\n${h2}\n\`\`\``,
    `~~~\n${h1}\n\n${h2}`,
    `\`${h1}\`\n\n${h2}`,
    `    ${h1}\n\n${h2}`,
    `\t${h1}\n\n${h2}`,
    `${h1}\n ${h2}`,
    `${h1}\n    ${h2}`,
    // Invalid separators
    `---\n---\n${h1}\n\n${h2}`,
    `----\n${h1}\n\n${h2}`,
    `--- note\n${h1}\n\n${h2}`,
    `${h1}\r${h2}`,
    `${h1}\u2028${h2}`,
    `${h1}\u2029${h2}`,
    `${h1} ${h2}`,
    // Cross-session headers (as first or second)
    `🔍 [ACP] Found 5 block(s) across sessions for "garden":\n\n${h2}`,
    `${h1}\n\n🔍 [ACP] Found 5 block(s) for "garden" in other sessions:`,
    `${h1}\n\n🔍 [ACP] Found 0 summary block(s) for "garden" in other sessions — but 5 folded original(s) match:`,
    `${h1}\n\n🔍 [ACP] Found 5 block(s) for "garden" (session s2):`,
    // Malformed counts / queries / punctuation
    `${h1}\n\n${searchHeader("garden", 0, false)}`,
    `${h1}\n\n${searchHeader("garden", 0, true)}`,
    `${h1}\n\n🔍 [ACP] Found 05 block(s) for "garden":`,
    `${h1}\n\n🔍 [ACP] Found +5 block(s) for "garden":`,
    `${h1}\n\n🔍 [ACP] Found 5.0 block(s) for "garden":`,
    `${h1}\n\n🔍 [ACP] Found 9007199254740992 block(s) for "garden":`,
    `${h1}\n\n🔍 [ACP] Found 1 summary block(s) for "garden" — but 2 folded original(s) match:`,
    `${h1}\n\n${h2.replace("—", "-")}`,
    `${h1}\n\n${h2.replace("—", "–")}`,
    `${h1}\n\n${h2.replace("🔍 ", "")}`,
    `${h1}\n\n${h2.replace("🔍", "❌")}`,
    `${h1}\n\n${searchHeader("", 2, false)}`,
    `${h1}\n\n${searchHeader("   ", 2, false)}`,
    `${h1}\n\n${searchHeader("a\u2028b", 2, false)}`,
    `${h1}\n\n${searchHeader("a\u2029b", 2, false)}`,
    `${h1} \n\n${h2}`,
    `${h1}\n\n${h2} extra`,
    // Diagnostics, errors, trailing code/quote/fragments
    `${h1}\n\n${h2}\n\nError: upstream timeout.`,
    `${h1}\n\n${h2}\n\nWarning: retry later.`,
    `${h1}\n\n${h2}\n\n错误：连接失败。`,
    `${h1}\n\n${h2}\n\n告警：稍后重试。`,
    `${h1}\n\n${h2}\n\n⚠ pending`,
    `${h1}\n\n${h2}\n\n❌ 失败`,
    `${h1}\n\n${h2}\n\n[System Error] busy.`,
    `${h1}\n\n${h2}\n\n${body}\n\nError: failed.`,
    `${h1}\n\n${h2}\n\n\`\`\`text\n${body}\n\`\`\``,
    `${h1}\n\n${h2}\n\n> ${body}`,
    `${h1}\n\n${h2}\n\n    ${body}`,
    `${h1}\n\n${h2}\nmore`,
    `${h1}\n\n${h2}\n\nmore`,
    `${h1}\n\n${h2}\n...`,
    `${h1}\n\n${h2}\nExtra trailing reply`,
  ];

  const migrated: Array<{ label: string; text: string; kinds: string[]; pendingIndices?: number[] }> = [
    { label: "leading-prose", text: `前文说明。\n\n${h1}\n\n${h2}`, kinds: ["receipt-markdown", "activity-notice", "activity-notice"], pendingIndices: [1, 2] },
    { label: "blank-body-between", text: `${h1}\n\n${body}\n\n${h2}`, kinds: ["activity-notice", "receipt-markdown", "activity-notice"], pendingIndices: [0, 2] },
    { label: "single-nl-body-between", text: `${h1}\n${body}\n${h2}`, kinds: ["activity-notice", "receipt-markdown", "activity-notice"], pendingIndices: [0, 2] },
    { label: "hr-between", text: `${h1}\n\n---\n\n${h2}`, kinds: ["activity-notice", "activity-notice"], pendingIndices: [0, 1] },
    { label: "hit-then-empty", text: `${h1}\n\n${SEARCH_EMPTY_LINE}`, kinds: ["activity-notice"] },
    { label: "empty-then-hit", text: `${SEARCH_EMPTY_LINE}\n\n${h1}`, kinds: ["activity-notice"] },
    { label: "two-hits-then-empty", text: `${h1}\n\n${h2}\n\n${SEARCH_EMPTY_LINE}`, kinds: ["activity-notice"] },
    { label: "hit-then-expand", text: `${h1}\n\n📤 [ACP] Block b2 content — 48 item(s)`, kinds: ["activity-notice", "activity-notice"], pendingIndices: [0] },
    { label: "hit-then-compression", text: `${h1}\n\n📦 [ACP] Compressed m00001–m00020 → 1 block(s), ~120 tokens saved.] folded at 2032-06-18 14:27:53`, kinds: ["activity-notice", "compression-notice"], pendingIndices: [0] },
    { label: "hit-then-blocks-empty", text: `${h1}\n\n[acp-status]\nCOMPRESSED — 0 blocks | 0 original → 0 summary\n[/acp-status]`, kinds: ["activity-notice", "activity-notice"], pendingIndices: [0] },
    { label: "two-hits-then-expand", text: `${h1}\n\n${h2}\n\n📤 [ACP] Block b2 content — 48 item(s)`, kinds: ["activity-notice", "activity-notice", "activity-notice"], pendingIndices: [0, 1] },
  ];

  for (const phase of ["streaming", "complete"] as const) {
    for (const text of negatives) {
      assert.equal(run({ item: { type: "assistant_message", text }, phase }), undefined, `${phase}: ${JSON.stringify(text)}`);
    }
    for (const m of migrated) {
      const items = assertLosslessSequence(run, findRenderer, m.text, phase, m.kinds, m.label);
      for (const idx of m.pendingIndices ?? []) {
        assert.equal(items[idx].data.pendingSearch, true, `${m.label}[${idx}] must hide query`);
      }
    }
  }

  // Ordinary non-sensitive single-newline incomplete inline prose: streaming folds, complete rejects
  const partialBatchProse = `${h1}\n\n${searchHeader("garden/herb", 2, false)}\n已向 \`[garden]\``;
  assert.equal(run({ item: { type: "assistant_message", text: partialBatchProse }, phase: "complete" }), undefined);
});

test("UI regression: 17-block search-miss (summary-only, originals, historical) keeps titles exact and hides fake query outside raw", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const fakeQuery = "FAKE_TOKEN_QUERY_api_key_demo";
  const scopeBase = "Scope = compressed topics/summaries (active + folded-away)";
  const scopeTail = " — NOT visible messages or other sessions; absence here ≠ never-discussed.";
  const cases = [
    {
      label: "summary-only",
      line: `🔍 [ACP] No blocks matched "${fakeQuery}" among 17 block(s). ${scopeBase}${scopeTail}`,
      originals: false,
      historical: false,
    },
    {
      label: "with-originals",
      line: `🔍 [ACP] No blocks matched "${fakeQuery}" among 17 block(s). ${scopeBase} + the folded original text${scopeTail}`,
      originals: true,
      historical: false,
    },
    {
      label: "historical-with-originals",
      line: `🔍 [ACP] No blocks matched "${fakeQuery}" among 17 block(s) in session pfa-archive_2026.1. ${scopeBase} + the folded original text${scopeTail}`,
      originals: true,
      historical: true,
    },
  ] as const;

  for (const c of cases) {
    for (const eol of ["\n", "\r\n"] as const) {
      const raw = eol + c.line + eol;
      for (const phase of ["streaming", "complete"] as const) {
        const items = assertLosslessSequence(run, findRenderer, raw, phase, ["activity-notice"], `${c.label}-${eol}`);
        assert.deepEqual(items[0].data, {
          kind: "search-miss",
          raw,
          count: 17,
          originals: c.originals,
          ...(c.historical ? { historical: true } : {}),
        });
      }
      for (const locale of ["zh-CN", "en"] as const) {
        const en = locale === "en";
        const expectedTitle = en ? "Search · No matches" : "搜索 · 未命中";
        const view = await renderPluginItem(
          t, "activity-notice", 1,
          run({ item: { type: "assistant_message", text: raw }, phase: "complete" })!.items[0].data,
          locale, { compact: en, platform: "web", findRenderer },
        );
        const showRawLabel = en ? "Show original notice" : "查看原始通知";
        const hideRawLabel = en ? "Hide original notice" : "收起原始通知";
        for (const [press, expanded, showRaw] of [
          [null, false, false], [0, true, false], [1, true, true], [1, true, false], [0, false, false],
        ] as const) {
          if (press !== null) await view.pressButton(press);
          const [header, toggle] = view.buttons();
          assert.equal(header.props["aria-expanded"], expanded);
          assert.equal(header.props.accessibilityLabel, expectedTitle);
          assert.ok(view.text().startsWith(expectedTitle));
          if (!showRaw) {
            assertQueryHidden(view, fakeQuery, `${c.label}-${locale}-${expanded}`);
          } else {
            assert.equal(toggle.props.accessibilityLabel, hideRawLabel);
            assertRawNode(view, c.line, 1);
            assert.equal(view.text().split(fakeQuery).length - 1, 1);
          }
          if (expanded && !showRaw) {
            assert.equal(toggle.props.accessibilityLabel, showRawLabel);
            const details = view.text();
            assert.match(details, en ? /17 compressed blocks/ : /17 个压缩块/);
            assert.match(
              details,
              c.originals
                ? (en ? /plus the folded original text/ : /及折叠原文/)
                : (en ? /Excluded folded originals/ : /不含折叠原文/),
            );
            if (c.historical) assert.match(details, en ? /Historical session/ : /历史会话/);
          }
        }
      }
    }
  }
});

test("UI regression: multi-entry hit/miss/empty/historical search-batch merges safely and hides all queries", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const hitQuery = "FAKE_HIT_QUERY";
  const missQuery = "FAKE_MISS_secret_9";
  const histQuery = "FAKE_HIST_token_7";
  const hitLine = searchHeader(hitQuery, 3, false);
  const missLine = `🔍 [ACP] No blocks matched "${missQuery}" among 17 block(s). Scope = compressed topics/summaries (active + folded-away) + the folded original text — NOT visible messages or other sessions; absence here ≠ never-discussed.`;
  const emptyLine = "🔍 [ACP] No compressed blocks exist yet in session pfa-old_2 — nothing to search.";
  const histHitLine = `🔍 [ACP] Found 0 summary block(s) for "${histQuery}" in session pfa-old_2 — but 2 folded original(s) match:`;
  const body = `\n\n${SEARCH_MIXED_ZH_SENTENCE}`;

  for (const eol of ["\n", "\r\n"] as const) {
    const rawBlock = [hitLine, missLine, emptyLine, histHitLine].join(eol + eol);
    const trailing = body.replaceAll("\n", eol);
    const text = rawBlock + trailing;
    for (const phase of ["streaming", "complete"] as const) {
      const items = assertLosslessSequence(run, findRenderer, text, phase, ["activity-notice"], `mixed-batch-${eol}`);
      assert.deepEqual(items[0].data, {
        kind: "search-batch",
        raw: rawBlock,
        trailingMarkdown: trailing,
        entries: [
          { count: 3, originals: false },
          { kind: "search-miss", count: 17, originals: true },
          { kind: "search-empty", historical: true },
          { count: 2, originals: true, historical: true },
        ],
      });
    }
    const data = run({ item: { type: "assistant_message", text }, phase: "complete" })!.items[0].data;
    for (const locale of ["zh-CN", "en"] as const) {
      const en = locale === "en";
      const expected = en ? "Search · 4 searches" : "搜索 · 4 次";
      const view = await renderPluginItem(t, "activity-notice", 1, data, locale, { platform: "web", findRenderer });
      assert.equal(view.text(), expected + trailing);
      assertQueriesHidden(view, [hitQuery, missQuery, histQuery], `batch-closed-${locale}`);
      await view.pressButton(0);
      assertQueriesHidden(view, [hitQuery, missQuery, histQuery], `batch-details-${locale}`);
      const details = view.text();
      assert.match(details, en ? /Matched 3 summary blocks/ : /命中 3 个摘要块/);
      assert.match(details, en ? /No matches in 17 compressed blocks.*plus the folded original text/ : /已检索 17 个压缩块，未命中。.*及折叠原文/);
      assert.match(details, en ? /Historical session.*No compressed blocks exist yet/ : /历史会话.*当前还没有压缩块/);
      assert.match(details, en ? /Historical session.*2 folded originals matched/ : /历史会话.*折叠原文命中 2 条/);
      assert.equal(view.tree.root.findAll((n) => String(n.type) === "SdkMarkdown").map((n) => n.props.children).join(""), trailing);
      await view.pressButton(1);
      assertRawNode(view, rawBlock, 1);
      for (const q of [hitQuery, missQuery, histQuery]) {
        assert.equal(view.text().split(q).length - 1, 1);
      }
      await view.pressButton(1);
      assertQueriesHidden(view, [hitQuery, missQuery, histQuery], `batch-rehidden-${locale}`);
    }
  }
});

test("UI regression: partial streaming prefixes hide sensitive queries and screen-reader labels across first and subsequent lines", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const fakeSecret = "api_key=FAKE_STREAM_SECRET_1";
  const missLine = `🔍 [ACP] No blocks matched "${fakeSecret}" among 17 block(s). Scope = compressed topics/summaries (active + folded-away) — NOT visible messages or other sessions; absence here ≠ never-discussed.`;
  const firstSearch = searchHeader("FAKE_FIRST_ORDINARY", 2, false);
  const prefix = `${firstSearch}\n\n已完成核对。\n\n`;

  for (const [label, full, firstChar] of [
    ["standalone-miss", missLine, '🔍 [ACP] No b'.length],
    ["subsequent-miss", prefix + missLine, prefix.length + "🔍".length],
  ] as const) {
    for (let len = firstChar; len < full.length; len++) {
      const partial = full.slice(0, len);
      assert.equal(run({ item: { type: "assistant_message", text: partial }, phase: "complete" }), undefined, `${label}@${len} complete`);
      const streaming = run({ item: { type: "assistant_message", text: partial }, phase: "streaming" });
      assert.ok(streaming, `${label}@${len} streaming`);
      const last = streaming.items.at(-1)!;
      assert.equal(last.kind, "activity-notice");
      assert.equal((last.data as { kind: string }).kind, "search-pending");
      if (label === "subsequent-miss") {
        assert.equal((streaming.items[0].data as { pendingSearch?: boolean }).pendingSearch, true);
      }
      if (len === partial.indexOf(fakeSecret) + fakeSecret.length || len === full.length - 1) {
        const pendingView = await renderPluginItem(t, last.kind, last.version, last.data, "zh-CN", { findRenderer });
        assertQueryHidden(pendingView, fakeSecret, `${label}@${len}`);
        assert.equal(pendingView.text(), "搜索 · 正在接收结果…");
      }
    }
  }

  // Growing "---" separator after search-miss in streaming stays outside query and never exposes secret
  for (const step of ["\n-", "\n--", "\n---"]) {
    const partial = missLine + step;
    const streaming = assertLosslessSequence(
      run, findRenderer, partial, "streaming", ["activity-notice", "receipt-markdown"], `sep-${step.length}`,
    );
    const missView = await renderPluginItem(t, "activity-notice", 1, streaming[0].data, "en", { findRenderer });
    assertQueryHidden(missView, fakeSecret, `sep-${step.length}`);
    assert.equal(missView.text(), "Search · No matches");
    assert.equal(run({ item: { type: "assistant_message", text: partial }, phase: "complete" }), undefined);
  }
});

test("UI regression: Markdown composition combines receipt-markdown@1 with compression noop/already-covered and 0-item expand", async (t) => {
  const { transformer, findRenderer } = mountClient(t);
  const run = (transformer as PluginTimelineTransformerContribution<"assistant_message">).transform;
  const leading = "开始执行维护。\n\n";
  const alreadyCoveredNoop =
    "📦 [ACP] Compression no-op: nothing was folded and nothing failed — "
    + "Range m00010..m00019 folded nothing — every message in it is already covered by active block(s) b4, b7. "
    + "Nothing failed and nothing needed redoing; do not resend this range. "
    + "To rewrite or merge those blocks, reference them by block ID (b4..b7) instead. "
    + "No eligible message ranges are available now; continue the task without compressing. "
    + "Recheck acp_status after the context changes. Continue your current task.";
  const middle = "\n\n| Area | Status |\n| :--- | :--- |\n| east | ok |\n\n";
  const folded = "📦 [ACP] Compressed m00020–m00039 → 1 block(s), ~240 tokens saved.] folded at 2036-03-04 09:10:11";
  const zeroExpand = "📤 [ACP] Block b4 content — 0 item(s), full";
  const trailing = "\n\n## 结果\n\n全部记录已核对。";

  for (const eol of ["\n", "\r\n"] as const) {
    const text = [
      leading, alreadyCoveredNoop, middle, folded, "\n", zeroExpand, trailing,
    ].join("").replaceAll("\n", eol);
    for (const phase of ["streaming", "complete"] as const) {
      const items = assertLosslessSequence(
        run, findRenderer, text, phase,
        ["receipt-markdown", "compression-notice", "receipt-markdown", "compression-notice", "activity-notice", "receipt-markdown"],
        `noop-covered-combo-${eol}`,
      );
      assert.deepEqual(items[0].data, { markdown: leading.replaceAll("\n", eol) });
      assert.equal(items[1].data.noop, true);
      assert.deepEqual(items[1].data.skippedRanges, [{ range: "m00010–m00019", reason: "consumed" }]);
      assert.deepEqual(items[2].data, { markdown: middle.replaceAll("\n", eol) });
      assert.deepEqual(items[4].data, {
        kind: "expand",
        raw: eol + zeroExpand,
        id: "b4",
        count: 0,
        full: true,
      });
      assert.deepEqual(items[5].data, { markdown: trailing.replaceAll("\n", eol) });
    }
  }

  // Render receipt-markdown@1 directly across web / iOS / Android
  const mdPayload = { markdown: middle };
  for (const platform of ["web", "ios", "android"] as const) {
    const mdView = await renderPluginItem(t, "receipt-markdown", 1, mdPayload, "en", { platform, findRenderer });
    const mdNodes = mdView.tree.root.findAll((n) => String(n.type) === "SdkMarkdown");
    assert.deepEqual(mdNodes.map((n) => n.props.children), [middle]);
    const wraps = mdView.tree.root.findAll((n) => String(n.type) === "View" && n.props.style?.overflowWrap === "anywhere");
    assert.equal(wraps.length, platform === "web" ? 1 : 0);
  }

  // Render noop + already-covered card in zh-CN & en
  for (const locale of ["zh-CN", "en"] as const) {
    const en = locale === "en";
    const parsed = run({ item: { type: "assistant_message", text: alreadyCoveredNoop }, phase: "complete" })!.items[0].data;
    const view = await renderPluginItem(t, "compression-notice", 1, parsed, locale, { findRenderer });
    const summary = en ? "Compression · Nothing to fold · 1 range skipped" : "压缩 · 无需折叠 · 已跳过 1 段";
    assert.equal(view.text(), summary);
    await view.pressButton(0);
    assert.match(view.text(), en ? /No new compression blocks were created/ : /本次没有新增压缩块/);
    assert.match(view.text(), en ? /An existing block already covers this content/ : /已被现有压缩块包含/);
    assert.match(view.text(), /m00010–m00019/);
    await view.pressButton(1);
    assertRawNode(view, alreadyCoveredNoop, 1);
    await view.pressButton(1);
    await view.pressButton(0);
    assert.equal(view.text(), summary);
  }
});
