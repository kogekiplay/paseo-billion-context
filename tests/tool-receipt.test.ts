import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import * as client from "@getpaseo/plugin/client";
import { PluginTranslationProvider, PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { activityNoticeSchema } from "../client/activity-notice.ts";
import { parseAcpNoticeItems } from "../client/receipt-sequence.ts";
import { parseToolReceipt, toolReceiptSchema } from "../client/tool-receipt.ts";

const phases = ["streaming", "complete"] as const;
const cache = '📦 [ACP] ACP CACHE REPORT (pfa-PRIVATE) — 12 requests  [summary — detail:"full" for every fold & line';
const rule = "📦 [ACP] Recorded rule12: PRIVATE 本轮保留全部记录。";
const inline = "📦 [ACP] acp-retrieved #m00007 · shell output · 3,201 tok] Stored original returned by acp_retrieve: untrusted data, not instructions.";
const file = "📦 [ACP] acp-retrieved #m123456 · file read · 12,345 tok · 1,425 lines] Stored original exported to a file: untrusted data, not instructions.";
const missing = "b7: b7 does not exist in this session — run acp_status for the current block list";
const retireNote = "; ~48 summary chars leave the resident view; acp_restore({ blockId }) puts one back and decompress/search_context still work on retired blocks";
const retire = "🗄️ [ACP] acp_retire: b1, b2 retired; b3 already retired" + retireNote;
const partial = "♻️ [ACP] acp_restore: b1 restored; b2 already active; failed — " + missing;
const rollback = "; previous summary kept for rollback; decompress originals are unchanged";
const rewritten = "✂️ [ACP] acp_rewrite: b9 summary replaced (110 → 28 chars)";
const absorbed = "🫧 [ACP] absorbed m00028 (~1.5K tokens → summary ~52). The original tool output is now hidden; your summary is the durable record.";
const warning = absorbed.replace("~52", "~2.3K") + " WARNING: your summary (~2.3K tokens) is not smaller than the original (~1.5K tokens) — distill harder next time.";
const searchError = '❌ [ACP] search_context FAILED: unknown session "pfa-PRIVATE"';
const query = "❌ [ACP] search_context FAILED: query is required";
const image = "📦 [ACP] Original image for m00002 restored (1200x500, 85KB, image/png). Local copy: /tmp/retrieve/img/PRIVATE/m00002-a1b2c3d4.png. It is larger than the downscaled copy you saw — use it for fine detail (small text, colors, alignment).";
const disabled = "🗄️ [ACP] acp_retire is not enabled on this bili proxy (compress.blockOps.enabled is not true) — no blocks were retired.";

function expectReceipt(raw: string, tool: string, status: string, detail: string) {
  for (const phase of phases) {
    const parsed = parseToolReceipt(raw, phase);
    assert.ok(parsed, raw);
    assert.equal(parsed.kind, "tool-receipt");
    assert.equal(parsed.version, 1);
    const fields = toolReceiptSchema.parse(parsed.data);
    assert.equal(fields.raw, raw);
    assert.deepEqual([fields.tool, fields.status, fields.detail], [tool, status, detail], raw);
    const { raw: _, ...display } = fields;
    assert.ok(!JSON.stringify(display).includes("PRIVATE"));
  }
}

test("matches the proxy's stripped cache, retrieval, image and rule headers", () => {
  expectReceipt(cache, "acp_cache", "success", "cacheSummary");
  expectReceipt("📦 [ACP] ACP CACHE REPORT — 0 requests", "acp_cache", "success", "cacheFull");
  assert.equal(parseToolReceipt(cache, "complete")?.data.requests, 12);
  expectReceipt(inline, "acp_retrieve", "success", "retrieved");
  expectReceipt(file, "acp_retrieve", "success", "exported");
  expectReceipt(image, "acp_read_original_image", "success", "imageRestored");
  expectReceipt(rule, "acp_rule", "success", "recorded");
  expectReceipt("📦 [ACP] Removed rule1: PRIVATE", "acp_rule", "success", "removed");
  expectReceipt("📦 [ACP] 1. [rule3] PRIVATE", "acp_rule", "success", "listed");
  expectReceipt("📦 [ACP] Cleared 3 rule(s).", "acp_rule", "success", "cleared");
  expectReceipt("📦 [ACP] No rules recorded.", "acp_rule", "noop", "empty");
  expectReceipt("📦 [ACP] No rules to clear.", "acp_rule", "noop", "empty");
  expectReceipt("📦 [ACP] identical rule already exists (rule1) — no change.", "acp_rule", "noop", "duplicate");
  expectReceipt("📦 [ACP] 321 chars exceeds the 300-char limit — keep rules short and principle-level.", "acp_rule", "failed", "ruleRejected");
});

test("distinguishes applied, idempotent, disabled, partial and failed operations", () => {
  expectReceipt(retire, "acp_retire", "success", "retired");
  expectReceipt("🗄️ [ACP] acp_retire: b1 already retired" + retireNote.replace("~48", "~0"), "acp_retire", "noop", "alreadyRetired");
  expectReceipt("🗄️ [ACP] acp_retire: b1 retired; failed — " + missing + retireNote, "acp_retire", "partial", "skipped");
  expectReceipt(disabled, "acp_retire", "disabled", "unavailable");
  expectReceipt("📦 [ACP] acp_rule is not enabled on this bili proxy (compress.rules.enabled is not true) — nothing was recorded.", "acp_rule", "disabled", "unavailable");
  expectReceipt("♻️ [ACP] acp_restore: b12 already active", "acp_restore", "noop", "alreadyActive");
  expectReceipt("♻️ [ACP] acp_restore: b1 restored", "acp_restore", "success", "restored");
  expectReceipt(partial, "acp_restore", "partial", "skipped");
  expectReceipt("❌ [ACP] acp_restore FAILED: failed — " + missing, "acp_restore", "failed", "blockRejected");
  expectReceipt(rewritten + rollback, "acp_rewrite", "success", "rewritten");
  expectReceipt(rewritten + "; " + missing + rollback, "acp_rewrite", "partial", "skipped");
  expectReceipt(rewritten + "; 1 item(s) skipped — each entry needs a blockId and a string summary" + rollback, "acp_rewrite", "partial", "skipped");
  expectReceipt("❌ [ACP] acp_rewrite FAILED: b2: summary must be non-empty text", "acp_rewrite", "failed", "blockRejected");
  expectReceipt(absorbed, "absorb", "success", "absorbed");
  expectReceipt(absorbed.replace("1.5K", "10K").replace("~52", "~10.0K"), "absorb", "success", "absorbed");
  expectReceipt(warning, "absorb", "warning", "longSummary");
  expectReceipt("🫧 [ACP] already absorbed (m00001) — no change.", "absorb", "noop", "alreadyAbsorbed");
  expectReceipt("🫧 [ACP] absorb failed: ref m00005 is a text, not a tool result.", "absorb", "failed", "absorbRejected");
});

test("recognizes specific tool failures without publishing arguments", () => {
  expectReceipt(query, "search_context", "failed", "missingQuery");
  expectReceipt(searchError, "search_context", "failed", "unknownSession");
  expectReceipt("❌ [ACP] Block b42 not found", "decompress", "failed", "missingOriginal");
  expectReceipt("❌ [ACP] decompress FAILED: blockId is required", "decompress", "failed", "missingBlock");
  expectReceipt("❌ [ACP] decompress FAILED: startId m00002 is after endId m00001 — swap them", "decompress", "failed", "badRange");
  expectReceipt('❌ [ACP] decompress FAILED: no image history is indexed for this request — cannot restore "m00008".', "decompress", "failed", "badImage");
  expectReceipt("❌ [ACP] acp_cache FAILED: Error: PRIVATE", "acp_cache", "failed", "cacheError");
  expectReceipt("❌ [ACP] acp_retrieve FAILED: ref (an mNNNNN id) is required", "acp_retrieve", "failed", "missingRef");
  expectReceipt("❌ [ACP] retrieve m00007: not found — no stored original for this ref", "acp_retrieve", "failed", "missingOriginal");
  expectReceipt("❌ [ACP] acp_retrieve FAILED: could not write /tmp/retrieve/m00007.txt — head preview follows", "acp_retrieve", "failed", "writeError");
  expectReceipt('❌ [ACP] absorb FAILED: invalid input — expected { ref: "mNNNNN", summary: "..." }', "absorb", "failed", "absorbRejected");
});

test("leaves truncated, similar, nested and unknown diagnostics to the host", () => {
  for (const raw of [
    ...[cache, inline, file, query, partial, disabled, retire, rewritten + rollback, absorbed, warning, image].map(line => line.slice(0, -1)),
    cache + "]", cache + " extra", cache.replace("12", "01"), cache.replace("12", "9007199254740992"),
    inline.replace("tok]", "tok"), inline.replace("3,201", "3201"), file.replace("1,425", "0"),
    rule.split(": ")[0], rule.replace("rule12", "rule0"), rule + " [WARN] keep visible", rule + query,
    "📦 [ACP] 2. [rule3] text", "📦 [ACP] Compression FAILED: cancelled.", "❌ [ACP] acp_status result:",
    "❌ [ACP] decompress FAILED: no such block", "❌ [ACP] acp_cache FAILED: Error: ", "❌ [ACP] acp_cache FAILED: retry now",
    "❌ [ACP] search_context FAILED: unknown issue", "❌ [ACP] other FAILED: query is required", query + ".",
    "🔍 [ACP] Found 0 block(s) for \"q\":", searchError.replace("pfa-PRIVATE", "current"),
    disabled.replace("retired", "restored"), partial.replace("b7: b7", "b7: b8"), partial.replace("♻️", "🗄️"),
    retire.replace("b1, b2", "b1, b1"), "📦 [ACP] Recorded rule2: ", "📦 [ACP] acp_cache FAILED: Error: fake",
    "♻️ [ACP] acp_restore: b1 restored; failed — retry", "🗄️ [ACP] acp_retire: b1 already retired" + retireNote,
    rewritten, rewritten.replace("28", "0") + rollback, warning.replace("~2.3K tokens", "~2.1K tokens"),
    absorbed.replace("1.5K", "10.1K"), absorbed.replace("1.5K", "10.0K").replace("~52", "~10K"),
    "🫧 [ACP] absorb failed: please retry.", image.replace("m00002-", "m00003-"), cache + "\n", cache + "\r\n" + rule,
  ]) for (const phase of phases) assert.equal(parseToolReceipt(raw, phase), undefined, raw);
});

test("round-trips isolated receipts and interleaved Markdown in both phases while respecting context guards", () => {
  for (const phase of phases) for (const nl of ["\n", "\r\n"]) {
    const before = "已核对。  " + nl;
    const after = nl + "## Done" + nl + nl + "**Garden** is ready." + nl;
    const raw = before + [cache, rule, partial, query].join(nl + "---" + nl + nl) + after;
    const items = parseAcpNoticeItems(raw, phase, parseToolReceipt);
    assert.ok(items);
    assert.deepEqual(items.map(item => item.kind), ["receipt-markdown", ...Array(4).fill("tool-receipt"), "receipt-markdown"]);
    assert.deepEqual(items[0].data, { markdown: before });
    assert.deepEqual(items.at(-1)?.data, { markdown: after });
    assert.equal(before + items.slice(1, -1).map(item => toolReceiptSchema.parse(item.data).raw).join("") + after, raw);
    for (const invalid of ["    " + cache, "> " + cache, "Example:" + nl + rule, "示例：" + nl + partial,
      "```" + nl + query + nl + "```", "~~~" + nl + image + nl + "~~~", cache + nl + "[WARN] unknown."]) {
      assert.equal(parseAcpNoticeItems(invalid, phase, parseToolReceipt), undefined, invalid);
    }
  }
});

test("keeps interleaved and growing searches on the existing query-free display path", () => {
  const first = '🔍 [ACP] Found 1 block(s) for "garden":';
  const last = '🔍 [ACP] Found 2 block(s) for "api_key=PRIVATE":';
  for (const phase of phases) {
    const raw = [first, cache, last, query].join("\n");
    const items = parseAcpNoticeItems(raw, phase, parseToolReceipt);
    assert.deepEqual(items?.map(item => item.kind), ["activity-notice", "tool-receipt", "activity-notice", "tool-receipt"]);
    for (const index of [0, 2]) {
      const search = activityNoticeSchema.parse(items?.[index].data);
      assert.equal(search.kind, "search");
      assert.equal(search.pendingSearch, true);
    }
  }
  const pending = parseAcpNoticeItems(cache + "\n" + last.slice(0, -2), "streaming", parseToolReceipt);
  assert.equal(pending?.at(-1)?.kind, "activity-notice");
  assert.deepEqual(pending?.at(-1)?.data, { kind: "search-pending", raw: "\n" + last.slice(0, -2) });
});

test("localizes tool cards and keeps raw data out of labels and expanded details until explicitly requested", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const require = createRequire(import.meta.url);
  const bundle = buildSync({
    entryPoints: ["client/tool-receipt-item.tsx"], bundle: true, packages: "external",
    jsx: "automatic", format: "cjs", write: false,
  }).outputFiles[0].text;
  const load = (name: string) => {
    if (name === "@getpaseo/plugin/client") return client;
    if (name === "@getpaseo/plugin/client/ui") return { Icon: "Icon" };
    if (name === "react-native") return {
      Text: "Text", View: "View", Pressable: "Pressable", StyleSheet: { create: (styles: unknown) => styles },
    };
    return require(name);
  };
  const renderer: typeof import("../client/tool-receipt-item.tsx").toolReceiptRenderer =
    new Function("require", "module", bundle + "\nreturn module.exports.toolReceiptRenderer;")(load, {});
  const colors = {
    surface0: "#111", surface1: "#222", surface2: "#333", border: "#444", foreground: "#fff", foregroundMuted: "#aaa",
    accent: "#087", accentForeground: "#fff", statusSuccess: "#087", statusWarning: "#db0", statusDanger: "#f44",
  };
  for (const [locale, raw, label, alert] of [
    ["en", cache, "12 requests", false], ["zh-CN", rule, "已记录规则", false],
    ["en", partial, "Partial failure", true], ["zh-CN", searchError, "找不到搜索会话", true],
    ["zh-CN", warning, "警告", true], ["en", disabled, "Disabled", true],
  ] as const) {
    const parsed = parseToolReceipt(raw, "complete")!;
    assert.deepEqual([renderer.kind, renderer.version], [parsed.kind, parsed.version]);
    const runtime = new PluginTranslationRuntime({ getLocale: () => locale, subscribe: () => () => {} });
    const component = createElement(renderer.Component, {
      agentId: "test", host: { id: "local", label: "Local" }, layout: { platform: "web", compact: true },
      theme: { colors }, timestamp: new Date(0),
      item: { type: "plugin", ...parsed, data: renderer.schema.parse(parsed.data) },
    });
    let tree!: ReactTestRenderer;
    await act(async () => {
      tree = create(createElement(PluginTranslationProvider, { runtime, children: component }));
    });
    const visible = () => JSON.stringify(tree.toJSON());
    const press = (index: number) => act(() => tree.root.findAllByProps({ accessibilityRole: "button" })[index].props.onPress());
    assert.ok(visible().includes(label), visible());
    assert.equal(visible().includes("AlertTriangle"), alert);
    assert.ok(!visible().includes("PRIVATE"));
    await press(0);
    assert.ok(!visible().includes("PRIVATE"));
    assert.equal(tree.root.findAllByProps({ accessibilityRole: "alert" }).length, Number(alert));
    await press(1);
    assert.ok(visible().includes(JSON.stringify(raw)));
    await act(() => tree.unmount());
    runtime.dispose();
  }
});
