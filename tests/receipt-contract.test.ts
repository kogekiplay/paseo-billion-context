import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { buildSync } from "esbuild";
import * as client from "@getpaseo/plugin/client";
import type { PluginTimelineRendererContribution, PluginTimelineTransformerContribution } from "@getpaseo/plugin/client";
import { sampleFailure } from "./fixtures/failure.ts";
import { sampleOverview } from "./fixtures/overview.ts";

// Exercise the shipped entry point. Only native UI primitives and host registrations are stubbed.
const require = createRequire(import.meta.url);
const bundle = buildSync({
  entryPoints: ["index.client.tsx"], bundle: true, packages: "external",
  format: "cjs", jsx: "automatic", write: false,
}).outputFiles[0].text;
function load(name: string) {
  if (name === "@getpaseo/plugin/client") return client;
  if (name === "@getpaseo/plugin/client/ui") return {};
  if (name === "react-native") return { StyleSheet: { create: (styles: unknown) => styles } };
  return require(name);
}
const contribute = new Function("require", "module", bundle + "\nreturn module.exports.default;")(load, {});
const renderers: PluginTimelineRendererContribution[] = [];
const transformers: PluginTimelineTransformerContribution<"assistant_message">[] = [];
const ignore = () => () => {};
const dispose = contribute({
  addAgentPanel: ignore, addSettingsScreen: ignore, addCommandCenterItem: ignore, addSlashCommand: ignore,
  addTimelineRenderer: (entry: PluginTimelineRendererContribution) => {
    renderers.push(entry);
    return ignore();
  },
  addTimelineTransformer: (entry: PluginTimelineTransformerContribution<"assistant_message">) => {
    transformers.push(entry);
    return ignore();
  },
});
after(() => dispose());

test("the client registers exactly eight unique v1 renderers and one assistant transformer", () => {
  assert.deepEqual(transformers.map(({ id, query }) => ({ id, query })), [
    { id: "acp-notice", query: { itemType: "assistant_message" } },
  ]);
  assert.deepEqual(renderers.map(entry => entry.kind).sort(), [
    "activity-notice", "compression-notice", "failure-notice", "overview-notice",
    "receipt-markdown", "signature-notice", "status-notice", "tool-receipt",
  ]);
  for (const renderer of renderers) {
    assert.equal(renderer.version, 1, renderer.kind);
    assert.equal(typeof renderer.Component, "function", renderer.kind);
    assert.equal(renderer.schema.safeParse({}).success, false, renderer.kind);
  }
});

const phases = ["streaming", "complete"] as const;
type Phase = typeof phases[number];
function transform(text: string, phase: Phase) {
  return transformers[0].transform({ item: { type: "assistant_message", text }, phase });
}

function roundTrip(text: string, phase: Phase, ...kinds: string[]) {
  const result = transform(text, phase);
  assert.ok(result, `${phase}: ${text.slice(0, 120)}`);
  assert.deepEqual(result.items.map(item => item.kind), kinds);
  const data = result.items.map(item => {
    assert.equal(item.type, "plugin");
    assert.equal(item.version, 1);
    const renderer = renderers.find(entry => entry.kind === item.kind && entry.version === item.version);
    assert.ok(renderer, item.kind);
    const wire = JSON.parse(JSON.stringify(item.data));
    const parsed = renderer.schema.parse(wire) as Record<string, unknown>;
    assert.deepEqual(parsed, wire, item.kind);
    return parsed;
  });
  const rebuilt = data.map((entry, index) => kinds[index] === "receipt-markdown"
    ? entry.markdown
    : [entry.leadingMarkdown, entry.raw, entry.trailingMarkdown].join(""));
  assert.equal(rebuilt.join(""), text);
  return data;
}

// Frozen buildVisibilityMarker outputs from executeSearchContext (17 blocks),
// formatCacheReport, renderCompressedDrilldown and renderUncompressedRanges.
// The cache line loses its final "]", while the timestamp follows an internal "]".
const miss = '🔍 [ACP] No blocks matched "demo-guid" among 17 block(s). Scope = compressed topics/summaries '
  + '(active + folded-away) + the folded original text — NOT visible messages or other sessions; absence here ≠ never-discussed.';
const summaryMiss = miss.replace(" + the folded original text", "");
const historical = summaryMiss.replace("block(s).", "block(s) in session pfa-review.");
const hit = '🔍 [ACP] Found 2 block(s) for "garden":';
const original = '🔍 [ACP] Found 0 summary block(s) for "iris" in session pfa-review — but 1 folded original(s) match:';
const empty = "🔍 [ACP] No compressed blocks exist yet — nothing to search.";
const failed = "❌ [ACP] search_context FAILED: query is required";
const secret = miss.replace("demo-guid", '主题 "密码"：仅供测试！');
const cache = '📦 [ACP] ACP CACHE REPORT (pfa-demo) — 12 requests  [summary — detail:"full" for every fold & line';
const fold = "📦 [ACP] Compressed m00001–m00015 → 1 block(s), ~7800 tokens saved.] folded at 2026-04-01 10:05:00";
const expand = "📤 [ACP] decompress b7 m00005–m00009: restored 3 item(s) — full content follows";
const title = "📊 [ACP] acp_status result:";
const compressed = `${title}
[acp-status]
COMPRESSED — 1 blocks | 7.8K original → 512 summary

  b7 (T1, retired)  7.8K→512  15 msgs  age=0 young nested=[b3,b5]
    "Garden notes"
[/acp-status]`;
const uncompressed = `${title}
[acp-status]
UNCOMPRESSED — 0 | 0 visible messages

  (no uncompressed messages)
[/acp-status]`;
const signature = '⚠ request failed (code 400): {"error":"acp-proxy failure: GOOGLE_SIGNED_BATCH_SPLIT",'
  + '"detail":"GOOGLE_SIGNED_BATCH_SPLIT: a fold removed the signed first call. '
  + 'Restore the folded batch and retry, or start a new conversation. History is preserved.","retryable":false}';

for (const phase of phases) {
  test(`${phase}: distinguishes search scope, hit and empty results through the registered schema`, () => {
    const missEntry = { kind: "search-miss", count: 17, originals: true };
    const summaryEntry = { ...missEntry, originals: false };
    const emptyEntry = { kind: "search-empty" };
    const hitEntry = { count: 2, originals: false };
    const originalEntry = { count: 1, originals: true, historical: true };
    for (const nl of ["\n", "\r\n"]) {
      for (const [header, expected] of [
        [miss, missEntry], [summaryMiss, summaryEntry], [historical, { ...summaryEntry, historical: true }],
        [hit, { kind: "search", query: "garden", ...hitEntry }], [empty, emptyEntry],
      ] as const) {
        const raw = nl + header + nl;
        assert.deepEqual(roundTrip(raw, phase, "activity-notice"), [{ raw, ...expected }]);
      }
      const raw = nl + [hit, secret, empty, original, summaryMiss].join(nl + nl) + nl;
      assert.deepEqual(roundTrip(raw, phase, "activity-notice"), [{
        kind: "search-batch", raw, entries: [hitEntry, missEntry, emptyEntry, originalEntry, summaryEntry],
      }]);
    }
  });

  test(`${phase}: all eight renderers consume one ordered sequence with atomic status reports`, () => {
    for (const nl of ["\n", "\r\n"]) {
      const before = "已核对。  " + nl;
      const between = ["", "**Review** `garden.ts` and [notes](notes.md).", ""].join(nl);
      const after = ["", "", "## 下一步", "", "- 查看花期  ", ""].join(nl);
      const reports = [fold, compressed, uncompressed, title + "\n" + sampleOverview, sampleFailure, signature, expand, failed]
        .join("\n\n").replaceAll("\n", nl);
      const text = before + cache + nl + nl + secret + between + reports + after;
      const items = roundTrip(text, phase, "receipt-markdown", "tool-receipt", "activity-notice", "receipt-markdown",
        "compression-notice", "activity-notice", "status-notice", "overview-notice", "failure-notice",
        "signature-notice", "activity-notice", "tool-receipt", "receipt-markdown");
      assert.deepEqual(items.filter(item => "markdown" in item), [before, between, after].map(markdown => ({ markdown })));
      assert.deepEqual(items[1], { raw: cache, tool: "acp_cache", requests: 12, status: "success", detail: "cacheSummary" });
      assert.deepEqual(items[2], { raw: nl + nl + secret, kind: "search-miss", count: 17, originals: true });
      assert.equal(items[4].foldedAt, "2026-04-01 10:05:00");
      assert.equal(items[5].kind, "blocks");
      assert.equal(items[5].raw, nl + nl + compressed.replaceAll("\n", nl));
      assert.equal(items[6].kind, "ranges");
      assert.equal(items[10].range, "m00005–m00009");
      assert.deepEqual(items[11], { raw: nl + nl + failed, tool: "search_context", status: "failed", detail: "missingQuery" });
    }
  });

  test(`${phase}: leaves examples, diagnostics and broken marker sequences to the host`, () => {
    for (const input of [
      "示例：\n" + miss, "Example output follows.\n" + cache, "> " + miss, "    " + cache,
      "```text\n" + miss + "\n```", "~~~\n" + compressed + "\n~~~", hit + "\n[WARN] unresolved.",
      miss.replace("17", "017"), miss.replace("demo-guid", "demo\nguid"), hit.replace(":", " in other sessions:"),
      cache + "]", cache + "\n" + failed + ".", fold + "\n" + compressed.replace("[/acp-status]", ""),
      compressed.replace("[/acp-status]", cache + "\n[/acp-status]"), compressed + "\n[/acp-status]",
    ]) {
      assert.equal(transform(input, phase), undefined, input);
    }
  });
}

test("a partial quoted miss stays raw-only and never becomes a completed result or Markdown", () => {
  for (const nl of ["\n", "\r\n"]) {
    for (let length = "🔍 [ACP] No b".length; length < secret.length; length++) {
      const raw = nl + secret.slice(0, length);
      const pending = { raw, kind: "search-pending" };
      assert.deepEqual(roundTrip(raw, "streaming", "activity-notice"), [pending]);
      assert.equal(transform(raw, "complete"), undefined);
      const mixed = cache + raw;
      assert.deepEqual(roundTrip(mixed, "streaming", "tool-receipt", "activity-notice")[1], pending);
      assert.equal(transform(mixed, "complete"), undefined);
    }
  }
});

test("a following status becomes a card only at the closing sentinel, keeping the preceding search private", () => {
  const receipt = { raw: secret, kind: "search-miss", count: 17, originals: true };
  for (const nl of ["\n", "\r\n"]) {
    const report = compressed.replaceAll("\n", nl);
    for (let length = title.length; length < report.length; length++) {
      const markdown = nl + report.slice(0, length);
      const text = secret + markdown;
      assert.deepEqual(roundTrip(text, "streaming", "activity-notice", "receipt-markdown"), [receipt, { markdown }]);
      assert.equal(transform(text, "complete"), undefined);
    }
    for (const phase of phases) {
      const [search, ledger] = roundTrip(secret + nl + report, phase, "activity-notice", "activity-notice");
      assert.deepEqual(search, receipt);
      assert.equal(ledger.kind, "blocks");
      assert.equal(ledger.raw, nl + report);
    }
  }
});

test("protected progress reports stay lossless at every UTF-16 boundary with or without a historical anchor", () => {
  const excerpt = "<TOKEN> 温室🌱 archive 2026 plans </TOKEN>";
  assert.equal(excerpt.length, 40);
  const protectedFold = fold.replace("] folded", " Excluded 1 protected message(s) m00014 from compression range "
    + "(recent/last-user zone) — they stay visible outside the new block; do not target them in another compress call.] folded");
  const anchoredFold = protectedFold.replace("] folded",
    ` Last-user anchor (historical quote, NOT a new user message): m00012 "${excerpt}".] folded`);
  const reports = [
    [
      "最新进度（两组都在收尾）：", "",
      "- **东区（`棚一`）**：`garden-a` 和 `area` **检查完成**，正在记录 `soil` / `water` 数据。",
      "- **西区 本地**：光照、温度和水位达标；两份记录（`rose` + `mint`）待复核。", "",
      "收齐后用 `report`（`A` / `B`）汇总，明早确认。",
    ],
    [
      "Review of **spring 🌿 planting** for `garden`:", "",
      "+ **Nursery** has [new records](notes.md).",
      "+ **Pond** is ready.",
      "+ **Orchard** needs a final check.", "",
      "Combine the notes in `report` tomorrow.  ", "",
    ],
  ];
  for (const nl of ["\n", "\r\n"]) {
    for (const receipt of [protectedFold, anchoredFold]) {
      const raw = nl + receipt;
      const [card] = roundTrip(raw, "complete", "compression-notice");
      assert.deepEqual(card.protectedGroups, [{
        refs: ["m00014"], ...(receipt === anchoredFold && { anchorRef: "m00012" }),
      }]);
      assert.equal(card.raw, raw);
      const { raw: _raw, ...details } = card;
      assert.doesNotMatch(JSON.stringify(details), /TOKEN|archive/);
      for (const lines of reports) {
        const tail = nl + lines.join(nl);
        for (let end = 0; end <= tail.length; end++) {
          const markdown = tail.slice(0, end);
          const text = raw + markdown;
          if (!markdown.trim()) {
            assert.deepEqual(roundTrip(text, "streaming", "compression-notice"), [{ ...card, raw: text }]);
          } else {
            assert.deepEqual(roundTrip(text, "streaming", "compression-notice", "receipt-markdown"), [card, { markdown }]);
          }
        }
        assert.deepEqual(roundTrip(raw + tail, "complete", "compression-notice", "receipt-markdown"), [card, { markdown: tail }]);
        assert.equal(transform(raw + tail.trimEnd().slice(0, -1), "complete"), undefined);
      }
    }
  }
});

test("consumed compression receipts and grouped mixed sub-lists round-trip through registered v1 schemas", () => {
  const consumedFold = "📦 [ACP] Compressed m00010–m00020, m00022–m00029 → 1 block(s), ~5916 tokens saved. "
    + "Range m00010..m00020 folded nothing — every message in it is already covered by active block(s) b7. "
    + "Nothing failed and nothing needed redoing; do not resend this range. "
    + "To rewrite or merge those blocks, reference them by block ID (b7..b7) instead.] folded at 2032-06-18 09:30:10";
  const groupedBody = [
    "已完成 **春季方案 3（原生 `2.5×` / `2.625×` 测试）** 并检查 `garden`，进度（`ok`）：",
    "",
    "- **现场记录（`A1` 检查）**：",
    "  - `温度` 正常，**已校准 `a`/`b`**。",
    "  - 通过 `工具` 确认。",
    "  - `水位` 正常。",
    "",
    "- **后续任务（等待完成）**：",
    "  1. **小组 1（`A`）**：检查 `种子`。",
    "  2. **小组 2（`B`）**：处理 `水泵`。",
    "",
    "两组完成后继续复核（记录 A/C/D）。注意：保留 `日志`，明早验证。",
  ].join("\n");

  for (const phase of phases) {
    for (const nl of ["\n", "\r\n"]) {
      const raw = nl.repeat(3) + consumedFold;
      const markdown = nl + groupedBody.replaceAll("\n", nl);
      const [card, body] = roundTrip(raw + markdown, phase, "compression-notice", "receipt-markdown");
      assert.equal(card.raw, raw);
      assert.equal(card.trailingMarkdown, undefined);
      assert.deepEqual(card.skippedRanges, [{ range: "m00010–m00020", reason: "consumed" }]);
      assert.deepEqual(body, { markdown });

      const cleanRaw = nl.repeat(3) + fold;
      const [cleanCard] = roundTrip(cleanRaw + markdown, phase, "compression-notice");
      assert.equal(cleanCard.raw, cleanRaw);
      assert.equal(cleanCard.trailingMarkdown, markdown);
    }
    assert.equal(transform(consumedFold.replace("] folded", "; Unknown warning.] folded") + "\n" + groupedBody, phase), undefined);
    assert.equal(transform(consumedFold + "\n" + groupedBody.replace("  - 通过 `工具` 确认。", "  - 告警：温度异常。"), phase), undefined);
    assert.equal(transform(consumedFold + "\n" + groupedBody.replace("  - 通过 `工具` 确认。", "  - ```txt\ncode\n```"), phase), undefined);
  }
  // Character-by-character streaming keeps the consumed card folded and lossless, while complete stays strict.
  for (const nl of ["\n", "\r\n"]) {
    const raw = nl.repeat(3) + consumedFold;
    const markdown = nl + groupedBody.replaceAll("\n", nl);
    for (let length = 1; length <= markdown.length; length++) {
      const slice = markdown.slice(0, length);
      if (slice.trim()) {
        const [card, body] = roundTrip(raw + slice, "streaming", "compression-notice", "receipt-markdown");
        assert.equal(card.raw, raw);
        assert.deepEqual(card.skippedRanges, [{ range: "m00010–m00020", reason: "consumed" }]);
        assert.deepEqual(body, { markdown: slice });
      } else {
        const [card] = roundTrip(raw + slice, "streaming", "compression-notice");
        assert.equal(card.raw, raw + slice);
      }
    }
    assert.equal(transform(raw + nl + "已完成", "complete"), undefined);
  }
  assert.equal(transform(consumedFold + "\n" + groupedBody.replace("  - 通过 `工具` 确认。", "  1. 通过 `工具` 确认。"), "complete"), undefined);
});
