import assert from "node:assert/strict";
import { test } from "node:test";
import { activityNoticeSchema } from "../client/activity-notice.ts";
import { compressionSchema } from "../client/compression.ts";
import { parseAcpNoticeItems, type ReceiptParser } from "../client/receipt-sequence.ts";
import { parseToolReceipt, toolReceiptSchema } from "../client/tool-receipt.ts";
import { sampleFailure } from "./fixtures/failure.ts";
import { sampleOverview } from "./fixtures/overview.ts";

const compression = "📦 [ACP] Compressed m00001–m00020 → 1 block(s), ~120 tokens saved.] folded at 2032-06-18 14:27:53";
const protection = "Excluded 1 protected message(s) m00012 from compression range "
  + "(recent/last-user zone) — they stay visible outside the new block; do not target them in another compress call.";
const protectedReceipt = compression.replace("] folded", " " + protection + "] folded");
const anchor = ' Last-user anchor (historical quote, NOT a new user message): m00010 "<PRIVATE> old note".';
const anchoredReceipt = protectedReceipt.replace("] folded", anchor + "] folded");
const noop = "📦 [ACP] Compression no-op: nothing was folded and nothing failed — every requested range was already folded "
  + "or protected. No eligible message ranges are available now; continue the task without compressing. "
  + "Recheck acp_status after the context changes. Continue your current task.";
const expand = "📤 [ACP] Block b2 content — 48 item(s)";
const search = '🔍 [ACP] Found 5 block(s) for "garden":';
const secret = '🔍 [ACP] Found 1 block(s) for "api_key=synthetic-garden":';
const empty = "🔍 [ACP] No compressed blocks exist yet — nothing to search.";
const title = "📊 [ACP] acp_status result:";
const cache = '📦 [ACP] ACP CACHE REPORT (garden) — 12 requests  [summary — detail:"full" for every fold & line';
const progress = "已收到 `[garden]`（`token`）回执，已让 `[garden] #1`（`agent`）继续核对 2 个区域。";
const status = "[acp-status]\nUNCOMPRESSED — 0 | 0 visible messages\n\n  (no uncompressed messages)\n[/acp-status]";
const blocks = "[acp-status]\nCOMPRESSED — 0 blocks | 0 original → 0 summary\n[/acp-status]";
const signature = '⚠ request failed (code 400): {"error":"acp-proxy failure: GOOGLE_SIGNED_BATCH_SPLIT",'
  + '"detail":"GOOGLE_SIGNED_BATCH_SPLIT: a fold removed the signed first call. '
  + 'Restore the folded batch and retry, or start a new conversation. History is preserved.","retryable":false}';

const phases = ["streaming", "complete"] as const;
const endings = ["\n", "\r\n"];

function roundTrip(input: string, phase: typeof phases[number], extra?: ReceiptParser) {
  const items = parseAcpNoticeItems(input, phase, extra);
  assert.ok(items, input);
  const source = items.map(item => {
    assert.equal(item.type, "plugin");
    assert.equal(item.version, 1);
    const data = item.data;
    assert.ok(data && typeof data === "object" && !Array.isArray(data));
    if (item.kind === "receipt-markdown") {
      assert.deepEqual(Object.keys(data), ["markdown"]);
      return data.markdown;
    }
    if (item.kind === "activity-notice") activityNoticeSchema.parse(data);
    if (item.kind === "compression-notice") compressionSchema.parse(data);
    if (item.kind === "tool-receipt") toolReceiptSchema.parse(data);
    return [data.leadingMarkdown, data.raw, data.trailingMarkdown].join("");
  });
  assert.equal(source.join(""), input);
  return items;
}

test("reuses all six v1 card kinds in source order, keeping a closed status report atomic", () => {
  for (const phase of phases) {
    for (const newline of endings) {
      const source = [
        "开始检查。  ", "", "---", compression, title, status, sampleFailure, sampleOverview,
        signature, "", "---", "", blocks, blocks, expand, noop, "", "## 下一步", "", "Check the garden.", "",
      ].join("\n").replaceAll("\n", newline);
      const items = roundTrip(source, phase);
      assert.deepEqual(items.map(item => item.kind), [
        "receipt-markdown", "compression-notice", "status-notice", "failure-notice",
        "overview-notice", "signature-notice", "activity-notice", "activity-notice",
        "activity-notice", "compression-notice", "receipt-markdown",
      ]);
      assert.deepEqual(items[0].data, { markdown: "开始检查。  " + newline.repeat(2) });
      assert.deepEqual(items.at(-1)?.data, { markdown: ["", "", "## 下一步", "", "Check the garden.", ""].join(newline) });
      const skipped = compressionSchema.parse(items.at(-2)?.data);
      assert.deepEqual([skipped.noop, skipped.ranges, skipped.blocks, skipped.tokens], [true, [], 0, 0]);
    }
  }
});

test("splits Markdown around repeated receipts without trimming hard breaks, indentation, headings, tables or lists", () => {
  for (const phase of phases) {
    for (const newline of endings) {
      const leading = ["# Pending work", "", "- **Mint**", "- Basil  ", ""].join(newline);
      const middle = ["", "| Site | Result |", "| :--- | ---: |", "| 东区 | 12 |", "", "Plan updated.\t", ""].join(newline);
      const trailing = ["", "## 结果", "", "已完成。  ", "", "- 浇水", "- 除草", ""].join(newline);
      const source = leading + expand + middle + expand + trailing;
      const items = roundTrip(source, phase);
      assert.deepEqual(items.map(item => item.kind),
        ["receipt-markdown", "activity-notice", "receipt-markdown", "activity-notice", "receipt-markdown"]);
      assert.deepEqual(items.filter(item => item.kind === "receipt-markdown").map(item => item.data),
        [{ markdown: leading }, { markdown: middle }, { markdown: trailing }]);
      assert.deepEqual(items.filter(item => item.kind === "activity-notice").map(item => activityNoticeSchema.parse(item.data).raw),
        [expand, expand]);
    }
  }
});

test("keeps a single divider and its immediately following sentence outside the receipt", () => {
  for (const phase of phases) {
    for (const newline of endings) {
      for (const receipt of [
        compression, protectedReceipt, noop, expand, search, secret, empty, cache,
        title + "\n" + status, blocks, signature, sampleFailure, sampleOverview,
      ]) {
        const raw = receipt.replaceAll("\n", newline);
        const [standalone] = roundTrip(raw, phase, parseToolReceipt);
        const expected = receipt === search || receipt === secret
          ? { ...standalone, data: { ...activityNoticeSchema.parse(standalone.data), pendingSearch: true } }
          : standalone;
        for (const sentence of ["已完成核对。", "Verified `garden`.  " + newline]) {
          const markdown = ["", "---", sentence].join(newline);
          assert.deepEqual(roundTrip(raw + markdown, phase, parseToolReceipt), [
            expected, { type: "plugin", kind: "receipt-markdown", version: 1, data: { markdown } },
          ]);
        }
      }
    }
  }
});

test("validates prose after a compact divider without consuming a following receipt", () => {
  for (const phase of phases) {
    for (const newline of endings) {
      const prefix = expand + newline + "---" + newline;
      const markdown = newline + "---" + newline + "已完成核对。" + newline;
      const items = roundTrip(expand + markdown + cache, phase, parseToolReceipt);
      assert.deepEqual(items.map(item => item.kind), ["activity-notice", "receipt-markdown", "tool-receipt"]);
      assert.deepEqual(items[1].data, { markdown });
      assert.equal(toolReceiptSchema.parse(items[2].data).raw, cache);
      for (const divider of ["--", "----", "--- ", " ---", "---" + newline + "---", "---" + newline.repeat(2) + "---"]) {
        const invalid = [expand, divider, "Done."].join(newline);
        assert.equal(parseAcpNoticeItems(invalid, phase), undefined, invalid);
      }
      for (const invalid of [
        "", "  ", "---", "More text", "More text" + newline + cache,
        "Warning: recheck.", "诊断：连接失败。", "回执示例。", "Example output follows.",
        "> Quoted.", newline + "> Quoted.", "    Indented.", "Unclosed `code.",
        "📤 [ACP] Block b", "Done." + newline + "---",
      ]) {
        assert.equal(parseAcpNoticeItems(prefix + invalid, phase, parseToolReceipt), undefined, invalid);
      }
    }
  }
});

test("accepts complete inline-code-led and multi-paragraph Markdown following a timestamped protected notice", () => {
  for (const phase of phases) {
    for (const newline of endings) {
      for (const paragraph of [
        "`garden.ts` now handles **error** reporting for `basil`.",
        "`garden.ts` 的失败重试已完成，`basil` 正常。",
        "已在 `basil` 里处理失败记录，并更新了 `garden.ts`。",
        "**Garden report** from [today](notes.md):\n- No error in `basil`\n  - Mint is ready\n\nPass complete.",
        "**花园进度** 见[今日记录](notes.md)：\n- 失败后重试\n  - 已浇水\n\n其他任务已完成。",
      ]) {
        const markdown = newline + paragraph.replaceAll("\n", newline);
        const items = roundTrip(protectedReceipt + markdown, phase);
        assert.equal(compressionSchema.parse(items[0].data).protectedGroups?.[0].refs[0], "m00012");
        assert.deepEqual(items[1].data, { markdown });
      }
    }
  }
});

test("keeps progress about receipts and in-sentence examples outside a timestamped card", () => {
  for (const phase of phases) {
    for (const newline of endings) {
      for (const sentence of [
        progress,
        "Both receipts arrived. I asked `garden` to review two areas.",
        "Several areas, for example the east garden, still need review.",
        "还有两处待核对，例如东区的 `garden` 记录。",
        "我已举例说明如何核对两个区域，比如查看 `garden` 状态。",
      ]) {
        const raw = newline + compression;
        const markdown = newline + sentence;
        const items = roundTrip(raw + markdown, phase);
        assert.deepEqual(items.map(item => item.kind), ["compression-notice", "receipt-markdown"]);
        assert.equal(compressionSchema.parse(items[0].data).raw, raw);
        assert.deepEqual(items[1].data, { markdown });
      }
    }
    for (const example of ["### Example receipt", "Here is an example.", "Example output follows.",
      "### Examples of receipts", "Receipt example.", "For example:", "引用的内容如下。",
      "回执示例：", "以下是一个示例。", "引用如下：", "### 样例输出"]) {
      assert.equal(parseAcpNoticeItems(example + "\n" + compression, phase), undefined, example);
      assert.equal(parseAcpNoticeItems(compression + "\n\n" + example, phase), undefined, example);
    }
  }
});

test("forwards explicit paragraphs to SDK Markdown without requiring a sentence or a specific final line", () => {
  for (const phase of phases) {
    for (const newline of endings) {
      const paragraph = ["", "  ", "Watch the north garden  ", "or ask `garden`", "",
        "区域记录 [东区][east]", "[east]: ./notes.md", ""].join(newline);
      const tail = ["", "", "Garden report", "===", "", "1. Check the garden", "    - Review the receipts",
        "", "→ 下一步请查阅 [清单](garden.md)"].join(newline);
      const items = roundTrip(expand + paragraph + cache + tail, phase, parseToolReceipt);
      assert.deepEqual(items.map(item => item.kind),
        ["activity-notice", "receipt-markdown", "tool-receipt", "receipt-markdown"]);
      assert.deepEqual(items[1].data, { markdown: paragraph });
      assert.deepEqual(items[3].data, { markdown: tail });
      assert.equal(toolReceiptSchema.parse(items[2].data).tool, "acp_cache");
    }
  }
});

const reports = [
  {
    receipt: "---\n\n" + protectedReceipt,
    body: [
      "已收到 `garden` 的复核回执，温室的两组观察记录已经汇总完毕，接下来按照早晚班分别核对以下两项：", "",
      "1. **早班** 复查育苗盘和浇水表。  ", "2. **晚班** 核对传感器记录。", "",
      "全部完成后再更新 [交接表](notes.md)。",
    ],
  },
  {
    receipt: compression,
    body: [
      "进度如下：", "", "1. **种子** 已完成清点。",
      "2. **水泵** 已处理上次启动失败的记录。", "3. **监测** 已调整温度警告的阈值。",
    ],
  },
  {
    receipt: compression,
    body: [
      "已核对两组回执：", "", "1. **北区**", "   - 整理 `mint`。", "   - 更新喷淋时间。", "",
      "2. **南区**", "   - 核对 `basil`。", "   - 确认浇水日志。", "", "明早复查。",
    ],
  },
  {
    receipt: compression,
    body: [
      "已完成日常巡查。", "", "---", "", "### 温室", "", "1. **入口**", "    - 查看温度记录。", "",
      "| 区域 | 状态 |", "| ---- | :---: |", "| 东区 | 已核对 |", "", "> 明天由早班继续观察。", "",
      "已更新记录。", "",
    ],
  },
];

test("preserves complete reports with an introductory paragraph, nested lists, tables and internal quotes", () => {
  const zone = "Range m00021..m00029 folded nothing — it lies entirely inside the protected zone (the last 5 messages "
    + "and/or the most recent user message), which always stays visible. Nothing failed; do not resend this range. "
    + "Session highest allocated ref is m00029 — target older ranges only.";
  const skipped = compression.replace("m00020 →", "m00020, m00021–m00029 →").replace("] folded", " " + zone + "] folded");
  for (const phase of phases) {
    for (const newline of endings) {
      for (const { receipt, body } of [...reports, { receipt: skipped, body: reports[0].body }]) {
        const raw = receipt.replaceAll("\n", newline);
        const markdown = newline + body.join(newline);
        const items = roundTrip(raw + markdown, phase);
        assert.deepEqual(items.map(item => item.kind), ["compression-notice", "receipt-markdown"]);
        const card = compressionSchema.parse(items[0].data);
        assert.equal(card.raw, raw);
        if (receipt === skipped) assert.deepEqual(card.skippedRanges, [{ range: "m00021–m00029", reason: "protected" }]);
        assert.equal(card.trailingMarkdown, undefined);
        assert.deepEqual(items[1].data, { markdown });
      }
    }
  }
});

test("keeps ambiguous list headers, embedded notices, examples and real diagnostics in native Markdown", () => {
  for (const phase of phases) {
    for (const { receipt, body } of reports) {
      const text = receipt + "\n" + body.join("\n");
      for (const suffix of [
        "警告：尚未同步。", "3. **Warning**: not saved.", "Unknown diagnostic.", "📦 [ACP] Compre",
        "> " + expand, "> Quoted below.\n" + expand, "示例：\n" + expand, "```md\n" + expand + "\n```",
        "    " + expand, "    - orphan", "    code()", "1. **未完成", "3. ", "1. [记录](notes.md",
      ]) {
        assert.equal(parseAcpNoticeItems(text + "\n\n" + suffix, phase), undefined, suffix);
      }
    }
  }
});

test("keeps legacy single-card and search-batch parsing ahead of the fallback", () => {
  for (const phase of phases) {
    const ordinary = roundTrip(search, phase);
    assert.equal(ordinary.length, 1);
    assert.deepEqual(ordinary[0].data, { raw: search, kind: "search", query: "garden", count: 5, originals: false });
    const batch = roundTrip(search + "\n\n" + secret + "\n" + empty, phase);
    assert.equal(batch.length, 1);
    const data = activityNoticeSchema.parse(batch[0].data);
    assert.equal(data.kind, "search-batch");
    assert.equal(JSON.stringify(data.entries).includes("garden"), false);
    const legacy = roundTrip(compression + "\n\nAlready done.", phase);
    assert.equal(legacy.length, 1);
    assert.equal(compressionSchema.parse(legacy[0].data).trailingMarkdown, "\n\nAlready done.");
  }
});

test("uses the query-free display for separated searches and every partial subsequent search header", () => {
  for (const newline of endings) {
    const prefix = [search, "已核对。", expand, "", "---", ""].join(newline);
    for (const header of [secret, empty]) {
      for (let length = "🔍".length; length < header.length; length++) {
        const input = prefix + header.slice(0, length);
        const pending = roundTrip(input, "streaming");
        assert.equal(activityNoticeSchema.parse(pending.at(-1)?.data).kind, "search-pending");
        assert.equal(parseAcpNoticeItems(input, "complete"), undefined, input);
      }
    }
    for (const phase of phases) {
      const items = roundTrip(prefix + secret + newline + "## Done", phase);
      for (const index of [0, 3]) {
        const entry = activityNoticeSchema.parse(items[index].data);
        assert.equal(entry.kind, "search");
        assert.equal(entry.pendingSearch, true);
      }
      assert.deepEqual(items.at(-1)?.data, { markdown: newline + "## Done" });
    }
    roundTrip(prefix + secret + newline + "处理", "streaming");
  }
});

test("dispatches partial headers after legacy Markdown and keeps streaming separators outside the query", () => {
  for (const newline of endings) {
    const prefix = [compression, "", "Work completed.", ""].join(newline);
    for (let length = "🔍".length; length < secret.length; length++) {
      const input = prefix + secret.slice(0, length);
      const items = roundTrip(input, "streaming");
      assert.equal(activityNoticeSchema.parse(items.at(-1)?.data).kind, "search-pending");
      assert.equal(parseAcpNoticeItems(input, "complete"), undefined);
    }
    let text = secret;
    for (const character of newline + "---" + newline + newline + empty) {
      text += character;
      const items = roundTrip(text, "streaming");
      assert.equal(items[0].kind, "activity-notice");
    }
    assert.deepEqual(roundTrip(signature + newline + compression, "complete").map(i => i.kind),
      ["signature-notice", "compression-notice"]);
  }
});

test("retains private searches at every UTF-16 boundary of a growing non-search receipt or Markdown", () => {
  const miss = '🔍 [ACP] No blocks matched "demo rose" among 17 block(s). Scope = compressed topics/summaries '
    + '(active + folded-away) — NOT visible messages or other sessions; absence here ≠ never-discussed.';
  const historical = '🔍 [ACP] Found 1 block(s) for "demo rose" in session pfa-garden:';
  const markdown = "## Garden\n\n**Review** [the list](notes.md)\n- [x] Updated `garden`\n\n" + progress;
  for (const newline of endings) {
    for (const [prefix, next] of [
      [secret, cache], [miss, title + "\n" + status], [historical, blocks],
      [secret, compression], [miss, expand], [secret, signature], [secret, markdown],
      [secret, "For example, review the garden receipts."], [miss, "例如可以查阅另一段记录。"],
      [secret, "\n### Garden\n\n1. Checked the plants.\n    - Verified the garden."],
      [secret, "`garden` is ready."], [miss, "| Site | Result |\n| --- | --- |\n| 东区 | ✅ |"],
      [search + "\n" + secret, "---\n\n" + cache + "\n" + title + "\n" + status + "\n" + progress],
      ...reports.map(({ receipt, body }) => [secret, [receipt, ...body, cache].join("\n")]),
    ]) {
      const head = prefix.replaceAll("\n", newline);
      const tail = newline + next.replaceAll("\n", newline) + newline;
      for (let length = 1; length <= tail.length; length++) {
        const items = roundTrip(head + tail.slice(0, length), "streaming", parseToolReceipt);
        assert.equal(items[0].kind, "activity-notice");
        for (const item of items) {
          if (item.kind === "activity-notice") {
            const entry = activityNoticeSchema.parse(item.data);
            if (entry.kind === "search" && entry.query === "garden") assert.equal(entry.pendingSearch, true);
            if ("trailingMarkdown" in entry) assert.doesNotMatch(entry.trailingMarkdown ?? "", /api_key=|demo rose/);
          } else {
            assert.doesNotMatch(JSON.stringify(item.data), /api_key=|demo rose/);
          }
        }
      }
      roundTrip(head + tail, "complete", parseToolReceipt);
    }
  }
});

test("shows unverified suffixes separately and leaves committed truncations, examples and diagnostics untouched", () => {
  for (const newline of endings) {
    for (const suffix of ["📦", "📦 [ACP] ACP CACHE REP", "📤 [ACP] Block b", "🗄️ [AC",
      "📊 [ACP] acp_sta", "[a", "[ac", "[acp", title + newline + "[acp-", title + newline + "[acp-status]" + newline + "UNCOMP"]) {
      const text = secret + newline + suffix;
      const items = roundTrip(text, "streaming", parseToolReceipt);
      assert.deepEqual(items.map(item => item.kind), ["activity-notice", "receipt-markdown"]);
      assert.deepEqual(items[1].data, { markdown: newline + suffix });
      assert.equal(parseAcpNoticeItems(text, "complete", parseToolReceipt), undefined, suffix);
    }
    for (const phase of phases) {
      for (const invalid of ["Example:", "回执示例。", "Warning: recheck.", "错误：连接失败。", "> Quoted.",
        "    code", "```md" + newline + cache + newline + "```", "🔍 [ACP] Found 0 block(s) for \"bad\":"]) {
        assert.equal(parseAcpNoticeItems(secret + newline + invalid, phase, parseToolReceipt), undefined, invalid);
      }
    }
  }
});

test("rejects incomplete, forged and nested notices, diagnostics, examples, quotations and code", () => {
  for (const phase of phases) {
    for (const invalid of [
      "No receipt.", "🔍", "🔍 [ACP]", "✅ [ACP] Done.", "📤 [ACP] Done.", "[ACP] Done.",
      "Inline " + expand, "  " + expand, "\t" + expand, "    " + expand, "> " + expand,
      "Here is an example.\n" + expand, "回执示例：\n" + expand, "“\n" + expand + "\n”",
      "Example output follows.\n" + compression, "Warning: retry.\n" + compression,
      compression + "\n\nWork completed.\n🗄️ [AC", compression + "\n\nWork completed.\n📤",
      ...["Example:", "回执示例：", "```ts", "~~~text", "<pre>", "> Code.", "Unclosed `code.",
        "[System Error] Unknown.", "[WARN] Timeout.", "    Indented.",
      ].map(context => compression + "\n\n" + context + "\n" + expand),
      "> Quoted.\n" + expand, "`\n" + expand + "\n`", "<pre>\n" + expand + "\n</pre>",
      "```text\n" + expand + "\n```", "~~~\n" + expand + "\n~~~", "<!--\n" + expand + "\n-->",
      expand + "\n" + search + " extra", expand + "\n" + search.replace("5 block", "0 block"),
      expand + "\n🔍 [ACP] Invalid.", expand + "\n📦 [ACP] Comp", expand + "\n" + compression.slice(0, -1),
      expand + "\n" + compression.replace("2032-06-18", "2032-02-31"),
      expand + "\n" + compression.replace("] folded", " Unknown diagnostic.] folded"),
      expand + "\n" + compression.split("] folded")[0], expand + "\n\n---\n---\n" + search,
      expand + "\r" + search, expand + "\u2028" + search, expand + "\n[acp-status]\n" + expand,
      title + "\n" + blocks + " more", blocks + "\n[/acp-status]", title + "\n\n" + blocks,
      status.replace("0 visible", "1 visible") + "\n" + expand, blocks.replace("COMPRESSED", expand),
      "Example:\n" + expand + "\n" + secret, expand + "\n" + secret.slice(0, -2) + "\n" + empty,
      ...["Warnings: incomplete.", "告警：连接失败。", "⚠ Timeout.", "[System Error] Busy.",
        "Error: stopped.", "    code.", "> Quote.", "Failed to load.", "###", "## Warning: invalid.",
      ].map(tail => protectedReceipt + "\n" + tail),
    ]) assert.equal(parseAcpNoticeItems(invalid, phase), undefined, invalid);
  }
});

test("keeps unfinished prose and Markdown outside a protected card only while streaming", () => {
  const [card] = roundTrip(protectedReceipt, "complete");
  for (const newline of endings) {
    for (const fragment of [
      "Extra trailing reply", "`basil`", "`basil` unfinished", "追加的 `code。", "**Open.", "- ", "Broken [link](notes.md.",
    ]) {
      const markdown = newline + fragment;
      const text = protectedReceipt + markdown;
      assert.equal(parseAcpNoticeItems(text, "complete"), undefined, fragment);
      assert.deepEqual(roundTrip(text, "streaming"), [
        card, { type: "plugin", kind: "receipt-markdown", version: 1, data: { markdown } },
      ]);
    }
  }
});

test("allows additional strict single-line parsers for an isolated card and between built-in receipts", () => {
  const one = "🫧 [ACP] Synthetic.";
  const extra: ReceiptParser = raw => raw === one ? { kind: "synthetic", version: 1, data: { raw } } : undefined;
  assert.equal(parseAcpNoticeItems(one, "complete"), undefined);
  assert.deepEqual(roundTrip(one, "complete", extra).map(item => item.kind), ["synthetic"]);
  assert.deepEqual(roundTrip([expand, one, "进度正常。", empty].join("\n"), "complete", extra).map(item => item.kind),
    ["activity-notice", "synthetic", "receipt-markdown", "activity-notice"]);
  assert.equal(parseAcpNoticeItems(one + " extra", "complete", extra), undefined);
  assert.equal(parseAcpNoticeItems("Example:\n" + one, "complete", extra), undefined);
});

test("visits each candidate in a long mixed run once without recursive splitting", () => {
  const selected = "♻️ [ACP] Synthetic.";
  let calls = 0;
  const extra: ReceiptParser = raw => {
    calls++;
    return raw === selected ? { kind: "synthetic", version: 1, data: { raw } } : undefined;
  };
  const input = (expand + "\n" + selected + "\n").repeat(1024);
  assert.equal(roundTrip(input, "complete", extra).length, 2048);
  assert.equal(calls, 1024);
});

const consumedCovered = "📦 [ACP] Compressed m00010–m00020, m00022–m00029 → 1 block(s), ~5916 tokens saved. "
  + "Range m00010..m00020 folded nothing — every message in it is already covered by active block(s) b7. "
  + "Nothing failed and nothing needed redoing; do not resend this range. "
  + "To rewrite or merge those blocks, reference them by block ID (b7..b7) instead.] folded at 2032-06-18 09:30:10";
const consumedUnnamed = "📦 [ACP] Compressed m00010–m00020, m00022–m00029 → 1 block(s), ~5916 tokens saved. "
  + "Range m00010..m00020 folded nothing — every message in it is already covered by active block(s). "
  + "Nothing failed; do not resend this range. "
  + "To rewrite or merge those blocks, reference them by block ID instead.] folded at 2032-06-18 09:30:10";
const consumedSkipped = "📦 [ACP] Compressed m00010–m00020, m00022–m00029 → 1 block(s), ~5916 tokens saved. "
  + "Skipped range (m00010..m00020) — already compressed (messages consumed by existing block(s)); "
  + "nothing to compress.] folded at 2032-06-18 09:30:10";
const consumedRefold = "📦 [ACP] Compressed m00010–m00020, m00022–m00029 → 1 block(s), ~5916 tokens saved. "
  + "Skipped range (m00010..m00020) — already compressed: blocked by b7 (not restored); "
  + "nothing to compress.] folded at 2032-06-18 09:30:10";
const zoneSkip = "Range m00030..m00039 folded nothing — it lies entirely inside the protected zone (the last 5 messages "
  + "and/or the most recent user message), which always stays visible. Nothing failed; do not resend this range. "
  + "Session highest allocated ref is m00039 — target older ranges only.";
const consumedAndProtected = consumedCovered
  .replace("m00022–m00029 →", "m00022–m00029, m00030–m00039 →")
  .replace("] folded", "; " + zoneSkip + "] folded");

const groupedListBody = [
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

test("keeps validated protected groups alongside prose, flat and nested lists, and consumed or protected skips", () => {
  const mixed = consumedAndProtected.replace("] folded", "; " + protection.replace("m00012", "m00027") + "] folded");
  for (const newline of endings) {
    for (const receipt of [protectedReceipt, anchoredReceipt, mixed]) {
      const raw = newline + receipt;
      const [card] = roundTrip(raw, "complete");
      const parsed = compressionSchema.parse(card.data);
      assert.deepEqual(parsed.protectedGroups, [{
        refs: [receipt === mixed ? "m00027" : "m00012"],
        ...(receipt === anchoredReceipt && { anchorRef: "m00010" }),
      }]);
      if (receipt === mixed) assert.deepEqual(parsed.skippedRanges, [
        { range: "m00010–m00020", reason: "consumed" },
        { range: "m00030–m00039", reason: "protected" },
      ]);
      const tail = newline + groupedListBody.replaceAll("\n", newline);
      for (let end = newline.length + 1; end <= tail.length; end++) {
        const markdown = tail.slice(0, end);
        const [fold, body] = roundTrip(raw + markdown, "streaming");
        assert.deepEqual(fold, card);
        assert.deepEqual(body.data, { markdown });
      }
      for (const report of [
        "Garden review complete.",
        "检查记录：\n- 清点种子。\n- 整理 `soil` 记录。",
        "Garden updates:\n\n* **Seeds** ready\n* `west` checked\n\nReview the [report](notes.md).",
        groupedListBody,
      ]) {
        const markdown = newline + report.replaceAll("\n", newline);
        for (const phase of phases) {
          assert.deepEqual(roundTrip(raw + markdown, phase), [
            card, { type: "plugin", kind: "receipt-markdown", version: 1, data: { markdown } },
          ]);
        }
      }
    }
  }
});

test("preserves consumed compression receipts before simple prose and grouped mixed-sublist Markdown", () => {
  for (const phase of phases) {
    for (const newline of endings) {
      for (const prefixCount of [0, 1, 3]) {
        const prefix = newline.repeat(prefixCount);
        for (const receipt of [consumedCovered, consumedUnnamed, consumedSkipped, consumedRefold, consumedAndProtected]) {
          const raw = prefix + receipt;
          for (const body of [
            "已完成核对。",
            "Garden check complete.",
            "`garden.ts` 已完成验证。",
            "**春季记录已归档！**",
            "---\n已完成核对。",
            groupedListBody,
          ]) {
            const markdown = newline + body.replaceAll("\n", newline);
            const items = roundTrip(raw + markdown, phase);
            assert.deepEqual(items.map(item => item.kind), ["compression-notice", "receipt-markdown"]);
            const card = compressionSchema.parse(items[0].data);
            assert.equal(card.raw, raw);
            assert.equal(card.trailingMarkdown, undefined);
            assert.equal(card.skippedRanges?.[0]?.reason, "consumed");
            assert.equal(card.skippedRanges?.[0]?.range, "m00010–m00020");
            if (receipt === consumedAndProtected) {
              assert.deepEqual(card.skippedRanges, [
                { range: "m00010–m00020", reason: "consumed" },
                { range: "m00030–m00039", reason: "protected" },
              ]);
            }
            assert.deepEqual(items[1].data, { markdown });
          }
        }
      }
      // Sequence combining a preceding receipt with consumed receipt and grouped list
      const seq = expand + newline + consumedCovered + newline + groupedListBody.replaceAll("\n", newline);
      const seqItems = roundTrip(seq, phase);
      assert.deepEqual(seqItems.map(item => item.kind), ["activity-notice", "compression-notice", "receipt-markdown"]);
      const seqCard = compressionSchema.parse(seqItems[1].data);
      assert.equal(seqCard.raw, newline + consumedCovered);
      assert.deepEqual(seqCard.skippedRanges, [{ range: "m00010–m00020", reason: "consumed" }]);
      assert.deepEqual(seqItems[2].data, { markdown: newline + groupedListBody.replaceAll("\n", newline) });
    }
  }
});

test("supports multi-group unordered lists with blank group separators and mixed sub-list types on clean and consumed receipts", () => {
  const variants = [
    groupedListBody,
    // Ordered first, unordered second (English, * bullets, ) ordered delimiter)
    [
      "Completed **Spring Plan 3 (`2.5×` check)** for `garden`, status (`ok`):",
      "",
      "* **Next steps (`A`)**:",
      "  1) Check `seeds`.",
      "  2) Inspect `pump`.",
      "",
      "* **Field notes (`B`)**:",
      "  * `temp` normal, **calibrated `a`/`b`**.",
      "  * Confirmed via `tool`.",
      "",
      "Review logs tomorrow morning.",
    ].join("\n"),
    // Three groups alternating unordered / ordered / unordered with closing sentence
    [
      "三组巡查结果如下：",
      "",
      "- **第一组（东区）**：",
      "  - `湿度` 达标。",
      "  - 补光正常。",
      "",
      "- **第二组（西区）**：",
      "  1. 清理 `滤网`。",
      "  2. 核对传感器错误处理：保留日志。",
      "",
      "- **第三组（北区）**：",
      "  * `营养液` 充足。",
      "  * 通风已开启。",
      "",
      "明早继续复核。",
    ].join("\n"),
    // Two unordered-child groups without closing sentence
    [
      "检查结果如下：",
      "",
      "+  **记录 A**：",
      "   - 核对 `east`。",
      "   - 更新 `notes`。",
      "",
      "+  **记录 B**：",
      "   - 核对 `west`。",
    ].join("\n"),
    // Two ordered-child groups separated by a blank line
    [
      "执行清单如下：",
      "",
      "- **阶段一**：",
      "  1. 检查 `a`。",
      "  2. 检查 `b`。",
      "",
      "- **阶段二**：",
      "  1. 检查 `c`。",
      "  2. 检查 `d`。",
    ].join("\n"),
    // Adjacent grouped unordered + ordered groups (no blank line between groups)
    [
      "进度如下：",
      "",
      "- **现场记录**：",
      "  - `温度` 正常。",
      "  - `水位` 正常。",
      "- **后续任务**：",
      "  1. 检查 `种子`。",
      "  2. 处理 `水泵`。",
    ].join("\n"),
  ];

  for (const phase of phases) {
    for (const newline of endings) {
      for (const body of variants) {
        const trailing = newline + body.replaceAll("\n", newline);
        // Clean receipt uses single-card compression-notice with trailingMarkdown
        const cleanRaw = newline.repeat(3) + compression;
        const cleanItems = roundTrip(cleanRaw + trailing, phase);
        assert.deepEqual(cleanItems.map(item => item.kind), ["compression-notice"]);
        const cleanCard = compressionSchema.parse(cleanItems[0].data);
        assert.equal(cleanCard.raw, cleanRaw);
        assert.equal(cleanCard.trailingMarkdown, trailing);

        // Consumed receipt splits into compression-notice + receipt-markdown without swallowing body into raw
        const consumedRaw = newline.repeat(3) + consumedCovered;
        const consumedItems = roundTrip(consumedRaw + trailing, phase);
        assert.deepEqual(consumedItems.map(item => item.kind), ["compression-notice", "receipt-markdown"]);
        const consumedCard = compressionSchema.parse(consumedItems[0].data);
        assert.equal(consumedCard.raw, consumedRaw);
        assert.equal(consumedCard.trailingMarkdown, undefined);
        assert.deepEqual(consumedCard.skippedRanges, [{ range: "m00010–m00020", reason: "consumed" }]);
        assert.deepEqual(consumedItems[1].data, { markdown: trailing });
      }
    }
  }
});

test("rejects malformed grouped lists, unsafe warnings, truncation, examples and diagnostics with clean or consumed receipts", () => {
  const overlapReceipt = "📦 [ACP] Compressed m00010–m00020, m00015–m00029 → 1 block(s), ~5916 tokens saved. "
    + "Skipped range (m00015..m00029) — overlaps an earlier range in the batch; "
    + "the earlier range takes precedence. Keep ranges disjoint.] folded at 2032-06-18 09:30:10";
  const deadReceipt = "📦 [ACP] Compressed m00010–m00020, m00022–m00029 → 1 block(s), ~5916 tokens saved. "
    + "Skipped range (m00010..m00020) — its refs m00010 are DEAD (the client rewrote or dropped those messages); "
    + "this range can never compress, do not retry it.] folded at 2032-06-18 09:30:10";
  const mediaReceipt = "📦 [ACP] Compressed m00010–m00020 → 1 block(s), ~5916 tokens saved. "
    + "Excluded 1 message(s) carrying unrecoverable media (no stored bytes and no re-access handle in the message) "
    + "from compression range — folding would destroy them permanently (billion-context#1188/#2609). "
    + "Ref-based media (remote URL / file id) folds normally since #5620 with its handle recorded in the summary; "
    + "inline images fold normally too and stay restorable via decompress({ imageRef }).] folded at 2032-06-18 09:30:10";
  const unknownWarning = consumedCovered.replace("] folded", "; Unknown warning detail.] folded");
  const errorWarning = consumedCovered.replace("] folded", "; Errors: failed to fold.] folded");
  const truncatedCovered = consumedCovered.replace(" To rewrite or merge those blocks, reference them by block ID (b7..b7) instead.", "");
  const untimestamped = consumedCovered.split("] folded")[0];

  const badBodies = [
    // Truncated / single-group / empty second group
    "已完成",
    "进度如下：\n\n- **现场记录**：\n  - `温度` 正常。",
    "进度如下：\n\n- **现场记录**：\n  - `温度` 正常。\n\n- **后续任务**：",
    "进度如下：\n\n- **现场记录**：\n  - `温度` 正常。\n\n- **后续任务**：\n\n明早验证。",
    "进度如下：\n\n- **现场记录**：\n  - `温度` 正常。\n\n- **后续任务**：已完成。",
    "进度如下：\n\n- **现场记录**：已完成。\n- **后续任务**：\n  - 检查 `种子`。",
    // Mixing sub-item types or markers within a single group
    groupedListBody.replace("  - 通过 `工具` 确认。", "  1. 通过 `工具` 确认。"),
    groupedListBody.replace("  2. **小组 2（`B`）**：处理 `水泵`。", "  - **小组 2（`B`）**：处理 `水泵`。"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  * 通过 `工具` 确认。"),
    groupedListBody.replace("- **后续任务（等待完成）**：", "* **后续任务（等待完成）**："),
    // Ambiguous / wrong indentation, 3rd-level nesting, blank line violations, missing colon
    groupedListBody.replace("  - `温度`", " - `温度`"),
    groupedListBody.replace("  - `温度`", "   - `温度`"),
    groupedListBody.replace("  - `温度`", "    - `温度`"),
    groupedListBody.replace("  - `温度`", "\t- `温度`"),
    groupedListBody.replace("  - `温度`", "  -     `温度`"),
    groupedListBody.replace("  - `温度`", "  -`温度`"),
    groupedListBody.replace("  - `水位` 正常。", "    - `水位` 正常。"),
    groupedListBody.replace("- **现场记录（`A1` 检查）**：", "- **现场记录（`A1` 检查）**"),
    groupedListBody.replace("- **现场记录（`A1` 检查）**：\n  - `温度`", "- **现场记录（`A1` 检查）**：\n\n  - `温度`"),
    groupedListBody.replace("  - `温度` 正常，**已校准 `a`/`b`**。\n  - 通过", "  - `温度` 正常，**已校准 `a`/`b`**。\n\n  - 通过"),
    groupedListBody.replace("  - `水位` 正常。\n\n- **后续任务", "  - `水位` 正常。\n\n\n- **后续任务"),
    groupedListBody.replace("  2. **小组 2（`B`）**：处理 `水泵`。\n\n两组完成后", "  2. **小组 2（`B`）**：处理 `水泵`。\n两组完成后"),
    groupedListBody.replace("  1. **小组 1（`A`）**", "  2. **小组 1（`A`）**"),
    groupedListBody.replace("  2. **小组 2（`B`）**", "  3. **小组 2（`B`）**"),
    groupedListBody.replace("  2. **小组 2（`B`）**", "  2) **小组 2（`B`）**"),
    // Unclosed inline syntax / truncated closing line / numbered closing line
    groupedListBody.replace("`a`/`b`**", "`a`/`b`"),
    groupedListBody.replace("`工具`", "`工具"),
    groupedListBody.replace("处理 `水泵`。", "查看 [文档](docs.md"),
    groupedListBody.slice(0, -1),
    groupedListBody.replace("两组完成后继续复核（记录 A/C/D）。注意：保留 `日志`，明早验证。", "3. 补充检查。"),
    // Examples, quotes, code fences, diagnostics, embedded notices
    groupedListBody.replace("已完成", "回执示例：已完成"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - 回执示例。"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - > 引用内容"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - ```txt\ncode\n```"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - 告警：温度异常。"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - Error: sensor offline."),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - 写入失败。"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - [System Error] busy."),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - ⚠ 待处理"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - ❌ 失败"),
    groupedListBody + "\n\n[acp-status]",
    groupedListBody + "\n\n📦 [ACP] Compre",
  ];

  const unsafeStreamingBodies = [
    groupedListBody.replace("已完成", "回执示例：已完成"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - 回执示例。"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - ```txt\ncode\n```"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - 告警：温度异常。"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - Error: sensor offline."),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - [System Error] busy."),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - ⚠ 待处理"),
    groupedListBody.replace("  - 通过 `工具` 确认。", "  - ❌ 失败"),
    groupedListBody + "\n\n[acp-status]",
    groupedListBody + "\n\n📦 [ACP] Compre",
    "> 引用内容",
    "    indented code",
    "~~~txt\ncode\n~~~",
    "Example: output follows.",
    "Warning: retry later.",
    "错误：连接失败。",
  ];

  for (const phase of phases) {
    for (const badReceipt of [overlapReceipt, deadReceipt, mediaReceipt, unknownWarning, errorWarning, truncatedCovered, untimestamped]) {
      for (const body of ["已完成核对。", groupedListBody]) {
        assert.equal(parseAcpNoticeItems("\n\n\n" + badReceipt + "\n" + body, phase), undefined, badReceipt);
        const withAnchor = badReceipt.replace("tokens saved. ", "tokens saved. " + protection + anchor + "; ");
        assert.equal(parseAcpNoticeItems(withAnchor + "\n" + body, phase), undefined, withAnchor);
      }
    }
    for (const invalid of [
      anchoredReceipt.slice(0, -1), anchoredReceipt.split("] folded")[0],
      anchoredReceipt.replace("2032-06-18", "2032-02-31"), anchoredReceipt + "] folded at 2032-06-18 14:27:53",
      anchoredReceipt.replace("m00010", "b1"), anchoredReceipt.replace("<PRIVATE> old note", "x".repeat(41)),
      anchoredReceipt.replace('note".', "note"), anchoredReceipt.replace("1 protected", "2 protected"),
      anchoredReceipt.replace("] folded", "; Unknown warning.] folded"),
      "Example:\n" + anchoredReceipt, "> " + anchoredReceipt, "~~~\n" + anchoredReceipt,
    ]) assert.equal(parseAcpNoticeItems(invalid + "\n" + groupedListBody, phase), undefined, invalid);
    for (const badBody of badBodies) {
      assert.equal(parseAcpNoticeItems("\n\n\n" + compression + "\n" + badBody, phase), undefined, badBody);
      if (phase === "complete") {
        assert.equal(parseAcpNoticeItems("\n\n\n" + consumedCovered + "\n" + badBody, phase), undefined, badBody);
        assert.equal(parseAcpNoticeItems(protectedReceipt + "\n" + badBody, phase), undefined, badBody);
        assert.equal(parseAcpNoticeItems(anchoredReceipt + "\n" + badBody, phase), undefined, badBody);
      }
    }
    for (const badBody of unsafeStreamingBodies) {
      assert.equal(parseAcpNoticeItems("\n\n\n" + consumedCovered + "\n" + badBody, phase), undefined, badBody);
    }
    for (const receipt of [protectedReceipt, anchoredReceipt]) {
      for (const badBody of [
        ...unsafeStreamingBodies,
        groupedListBody.replace("  - 通过 `工具` 确认。", "  - > 引用内容"),
        groupedListBody + "\n\n> Quoted reply.",
        "###", "### **Unclosed", "### Warning: stopped.", "Failed to load.",
      ]) {
        for (const nl of endings) {
          assert.equal(parseAcpNoticeItems(receipt + nl + badBody.replaceAll("\n", nl), phase), undefined, badBody);
        }
      }
    }
  }
  for (const badTail of ["已完成。\n\n1. **未完成", "已完成。\n\n3. ", "已完成。\n\n1. [记录](notes.md"]) {
    assert.equal(parseAcpNoticeItems("\n\n\n" + consumedCovered + "\n" + badTail, "complete"), undefined, badTail);
  }
});

test("keeps a validated consumed compression card folded at every UTF-16 streaming boundary without swallowing later searches", () => {
  for (const newline of endings) {
    const raw = newline.repeat(3) + consumedCovered;
    const trailing = newline + groupedListBody.replaceAll("\n", newline);
    const full = raw + trailing;
    // Every character boundary from the closed timestamp through the full body keeps the card folded.
    for (let length = 0; length <= trailing.length; length++) {
      const prefix = raw + trailing.slice(0, length);
      const items = roundTrip(prefix, "streaming");
      const card = compressionSchema.parse(items[0].data);
      assert.equal(items[0].kind, "compression-notice");
      assert.deepEqual(card.skippedRanges, [{ range: "m00010–m00020", reason: "consumed" }]);
      assert.equal(card.trailingMarkdown, undefined);
      if (trailing.slice(0, length).trim()) {
        assert.deepEqual(items.map(item => item.kind), ["compression-notice", "receipt-markdown"]);
        assert.equal(card.raw, raw);
        assert.deepEqual(items[1].data, { markdown: trailing.slice(0, length) });
      } else {
        assert.deepEqual(items.map(item => item.kind), ["compression-notice"]);
        assert.equal(card.raw, prefix);
      }
    }
    // Complete phase still strictly accepts the complete body and rejects truncated prefixes.
    const completeItems = roundTrip(full, "complete");
    assert.deepEqual(completeItems.map(item => item.kind), ["compression-notice", "receipt-markdown"]);
    assert.equal(parseAcpNoticeItems(raw + newline + "已完成", "complete"), undefined);
    assert.equal(parseAcpNoticeItems(raw + trailing.slice(0, trailing.indexOf("  1.")), "complete"), undefined);

    // A following sensitive search while streaming stays isolated as search-pending / query-free search.
    const beforeSearch = raw + newline + "已完成核对。" + newline;
    for (let length = "🔍".length; length <= secret.length; length++) {
      const items = roundTrip(beforeSearch + secret.slice(0, length), "streaming");
      assert.deepEqual(items.map(item => item.kind), ["compression-notice", "receipt-markdown", "activity-notice"]);
      const entry = activityNoticeSchema.parse(items[2].data);
      assert.equal(entry.kind, length === secret.length ? "search" : "search-pending");
      if (entry.kind === "search") assert.equal(entry.pendingSearch, true);
      assert.doesNotMatch(JSON.stringify(items[1].data), /api_key=/);
    }
  }
});
