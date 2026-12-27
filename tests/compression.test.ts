import assert from "node:assert/strict";
import test from "node:test";
import {
  compressionSchema, parseCompression, parseCompressionBeforeMarkdown, parseTrailingCompression, type CompressionNotice,
} from "../client/compression.ts";

const time = "2000-02-29 01:02:03";
const stamp = `] folded at ${time}`;
const success = "📦 [ACP] Compressed m00001–m00009 → 1 block(s), ~250 tokens saved.";
const batch = "📦 [ACP] Compressed m00001–m00009, m00010–m00019, m00020–m00029 → 1 block(s), ~12345 tokens saved.";
const dead = (range: string, refs: string) =>
  `Skipped range (${range}) — its refs ${refs} are DEAD (the client rewrote or dropped those messages); `
  + "this range can never compress, do not retry it.";
const overlap = "Skipped range (m00010..m00019) — overlaps an earlier range in the batch; "
  + "the earlier range takes precedence. Keep ranges disjoint.";
const consumed = "Skipped range (m00020..m00029) — already compressed (messages consumed by existing block(s)); "
  + "nothing to compress.";
const media = (count: number | string) =>
  `Excluded ${count} message(s) carrying unrecoverable media (no stored bytes and no re-access handle in the message) `
  + "from compression range — folding would destroy them permanently (billion-context#1188/#2609). "
  + "Ref-based media (remote URL / file id) folds normally since #5620 with its handle recorded in the summary; "
  + "inline images fold normally too and stay restorable via decompress({ imageRef }).";
const protection = "Excluded 2 protected message(s) m00012, m00015 from compression range (recent/last-user zone) "
  + "— they stay visible outside the new block; do not target them in another compress call.";
const anchor = (excerpt: string) =>
  ` Last-user anchor (historical quote, NOT a new user message): m00006 "${excerpt}".`;
const truncated = " Range truncated at that boundary — 3 later message(s) (including replies to the protected message) "
  + "stay visible too, so no summary can land above the question it answers (#3953).";

test("parses a complete bili receipt and preserves repeated media counts in report order", () => {
  const ranges = ["m00001–m00009", "m00010–m00019", "m00020–m00029", "m00030–m00039"];
  const warnings = [13, 13, 12, 6].map(media).join("; ");
  const raw = `\n---\n\n📦 [ACP] Compressed ${ranges.join(", ")} → 4 block(s), ~123456 tokens saved. ${warnings}${stamp}\n`;
  const expected: CompressionNotice = {
    raw, ranges, blocks: 4, tokens: 123456, foldedAt: time, mediaCounts: [13, 13, 12, 6], hasOtherWarnings: false,
  };
  assert.deepEqual(parseCompression(raw), expected);
  assert.deepEqual(compressionSchema.parse(expected), expected);
});

test("accepts standalone receipts with or without folded time and a separate Markdown rule", () => {
  for (const prefix of ["", "\n  ", " \r\n---  \r\n\r\n ", "---\n"]) {
    for (const suffix of [stamp, ""]) {
      const raw = prefix + success + suffix + " \t\r\n";
      assert.deepEqual(parseCompression(raw), {
        raw, ranges: ["m00001–m00009"], blocks: 1, tokens: 250, foldedAt: suffix ? time : "",
        mediaCounts: [], hasOtherWarnings: false,
      });
    }
  }
  assert.deepEqual(parseCompression(`${success} ${media(3)}`)?.mediaCounts, [3]);
  const refold = "📦 [ACP] Compressed b2–b5 → 4 block(s), ~0 tokens saved.";
  assert.deepEqual(parseCompression(refold)?.ranges, ["b2–b5"]);
});

test("splits only a final stamped receipt and preserves both slices through the registered schema", () => {
  for (const newline of ["\n", "\r\n"]) {
    const body = [
      "", "## 花园  ", "", "- **Iris** and `mint`  ", "- [Pond](https://example.invalid)\t", "",
    ].join(newline);
    const annotated = `${batch} ${overlap}; ${media(3)}; ${protection}${anchor("fictional")}${truncated}`;
    for (const [leadingMarkdown, raw] of [
      [body, success + stamp],
      [body, success + stamp + newline],
      [body + "---" + newline.repeat(2), annotated + stamp + " \t" + newline.repeat(2)],
    ]) {
      const text = leadingMarkdown + raw;
      assert.equal(parseCompression(text), undefined);
      const parsed = compressionSchema.parse(parseTrailingCompression(text));
      assert.deepEqual(parsed, { ...parseCompression(raw), leadingMarkdown });
      assert.equal(parsed.leadingMarkdown + parsed.raw, text);
    }
  }
});

const pair = "📦 [ACP] Compressed m00001–m00009, m00010–m00019 → 2 block(s), ~500 tokens saved.";
const afterReceipt = [
  "", "", "## Garden notes  ", "", "Run `water` at [dawn](https://example.invalid).", "",
  "- *Iris*", "- Mint\t", "", "```ts", "const plant = 'mint';", "```", "",
].join("\n");

test("keeps the first stamped line with its leading newlines and all following Markdown verbatim", () => {
  for (const newline of ["\n", "\r\n"]) {
    const trailingMarkdown = afterReceipt.replaceAll("\n", newline);
    for (const raw of [pair + stamp, newline + pair + stamp, newline.repeat(2) + success + " " + media(2) + stamp]) {
      const text = raw + trailingMarkdown;
      assert.equal(parseCompression(text), undefined);
      assert.equal(parseTrailingCompression(text), undefined);
      const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
      assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
      assert.equal(parsed.raw + parsed.trailingMarkdown, text);
    }
  }
});

test("keeps a complete bold paragraph one newline after a clean initial receipt", () => {
  for (const newline of ["\n", "\r\n"]) {
    const title = "**温室的花都开了！**";
    const body = ["", "", "[Iris](https://example.invalid) blooms.  ", "", "- Check `mint`", "- Visit the pond.",
      "", "See [notes](https://example.invalid) for `spring`.\t", ""].join(newline);
    for (const raw of [success + stamp, newline + pair + stamp, newline.repeat(2) + batch + stamp]) {
      for (const suffix of ["", newline, body]) {
        const trailingMarkdown = newline + title + suffix;
        const text = raw + trailingMarkdown;
        assert.equal(parseCompression(text), undefined);
        assert.equal(parseTrailingCompression(text), undefined);
        const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
        assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
        assert.equal(parsed.raw + parsed.trailingMarkdown, text);
      }
    }
  }
});

test("keeps prose starting with inline code one newline after a clean initial receipt", () => {
  for (const newline of ["\n", "\r\n"]) {
    for (const raw of [success + stamp, newline + pair + stamp]) {
      for (const body of [
        "`garden/check.cjs` is ready, and `garden/task` (test `demo/{a,b}`) is running (`job-14`). "
          + "Waiting before the `size / 1.5×` `test` run.",
        "`薄荷`已发芽，接下来检查 `水分`。  " + newline,
        "`seed` and `soil`" + newline + "are ready for `spring`.",
        "`a + b` **matches** `c`." + newline.repeat(2) + "See [notes](https://example.invalid) for `d`.\t",
      ]) {
        const trailingMarkdown = newline + body;
        const text = raw + trailingMarkdown;
        assert.equal(parseCompression(text), undefined);
        assert.equal(parseTrailingCompression(text), undefined);
        const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
        assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
        assert.equal(parsed.raw + parsed.trailingMarkdown, text);
      }
    }
  }
});

test("keeps complete sentences one newline after a clean initial receipt without changing either slice", () => {
  const progress = "温室的新一轮观察已经完成，A区和B区的水量记录都已整理好。我会按光照/湿度重新归类这12组数据，"
    + "再把薄荷、鸢尾和紫苏的生长趋势放在同一张图里，方便明天核对灌溉计划，并确认第二批的进度。";
  for (const newline of ["\n", "\r\n"]) {
    for (const raw of [success + stamp, newline + pair + stamp, newline.repeat(3) + pair + stamp]) {
      for (const body of [
        progress, "Plain text with `mint`.", "第一轮已完成！", "明天继续吗？", "3 beds are **ready**. Check `iris`?",
        "Garden trial complete!",
        ["Garden trial complete!", "", "See [notes](https://example.invalid) for details.  ",
          "", "- Water `mint`", "- Check **iris**\t", ""].join(newline),
      ]) {
        const trailingMarkdown = newline + body;
        const text = raw + trailingMarkdown;
        assert.equal(parseCompression(text), undefined);
        assert.equal(parseTrailingCompression(text), undefined);
        const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
        assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
        assert.equal(parsed.raw + parsed.trailingMarkdown, text);
      }
    }
  }
});

test("a colon introduces a numbered list after one newline without changing either slice", () => {
  for (const nl of ["\n", "\r\n"]) {
    for (const raw of [success + stamp, nl.repeat(3) + batch + stamp]) {
      for (const lines of [
        ["苗床已完成 100%，按以下顺序整理：", "", "1. **薄荷**", "   - 在 `east` 摆好 **`mint`**。  ",
          "", "2. **鸢尾**", "    - 记录 `iris` 和 `rain`。", "", "明早检查花圃。", ""],
        ["We have two beds to tend:  ", "", "1) **`mint`**", "  + Check `dew`", "2) Iris", "   * Trim leaves"],
        ["Garden tasks:", "", "1. Water `basil`.", "", "2 beds need **`2 * 3`** liters."],
        ["Steps:", "", "1. **[Mint](#mint)**", "   - Mark `**`."],
      ]) {
        const trailingMarkdown = nl + lines.join(nl);
        const text = raw + trailingMarkdown;
        const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
        assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
        assert.equal(parsed.raw + parsed.trailingMarkdown, text);
      }
    }
  }
});

test("keeps nested bullets and the closing sentence outside a clean two-block receipt", () => {
  for (const nl of ["\n", "\r\n"]) {
    const raw = nl + pair + stamp;
    for (const lines of [
      ["已按 `east` 和 `west` 整理好**春季养护**计划：", "",
        "1. **准备 `mint` 苗床**", "   - 翻松表土。", "   - 摆好花盆。", "",
        "2. **核对灌溉表**", "   - 检查水位。", "   - 按[浇水表](./garden/water.md)分区：",
        "     - **薄荷**用 `dew`。", "     - 给鸢尾补水。", "     - 记录 `rain`。",
        "     - 检查水管。", "     - 关闭喷头。", "     - 观察**新芽**。",
        "     - 更新 `garden/greenhouse/spring/herbs/raised-beds/east/mint/watering/morning.md`。  ", "",
        "3. **巡查花圃**", "   - 观察叶色：", "     - 薄荷", "     - 鸢尾", "     - 紫苏", "     - 迷迭香",
        "   - 收好工具。", "", "明天**清晨**再检查一遍。"],
      ["Use `east` and `west` for **spring planting**:", "",
        "1. **Prepare `mint`**", "   - Loosen the soil.", "   - Label the pots.", "",
        "2. **Water the beds**", "   - See [the chart](./garden/water.md):", "     - Check **`dew`**.",
        "     - Adjust the flow.", "   - Close the valve.", "", "Check **moisture** tomorrow.", ""],
    ]) {
      const trailingMarkdown = nl + lines.join(nl);
      const text = raw + trailingMarkdown;
      assert.equal(parseCompression(text), undefined);
      assert.equal(parseTrailingCompression(text), undefined);
      const parsed = parseCompressionBeforeMarkdown(text);
      assert.ok(parsed);
      assert.deepEqual(compressionSchema.parse(parsed), { ...parseCompression(raw), trailingMarkdown });
      assert.equal(parsed.raw + parsed.trailingMarkdown, text);
    }
  }
});

test("nested bullets follow each parent's marker and padding, including after dedentation", () => {
  const raw = success + stamp;
  for (const items of [
    ["1. Mint", "  + Soil", "    - Dew", "      * Dawn", "  + Rain", "    - Noon"],
    ["1) Mint", "    * Leaf", "      - Bud", "2) Iris", "   +  Soil", "      - Moss"],
    ["10. Herbs", "    -  Basil", "       * Water", "    - Mint", "      + Trim"],
    ["10)  Herbs", "     + Mint", "       - Rain", "       - Dew", "11) Tea"],
    ["1. Herbs", "   - Mint", "     - See [Map](./beds(iris).md) and [Plan](./water.md)."],
  ]) {
    const trailingMarkdown = ["", "Garden tasks:", "", ...items].join("\n");
    assert.deepEqual(parseCompressionBeforeMarkdown(raw + trailingMarkdown), { ...parseCompression(raw), trailingMarkdown });
  }
});

test("rejects orphaned, misaligned, incomplete or annotated nested garden tasks", () => {
  const raw = "\n" + pair + stamp;
  const intro = "\nGarden tasks:\n\n";
  const parent = "1. Herbs\n   - Mint\n";
  const nested = parent + "     - Water";
  for (const bad of [
    "     - Water", "1. Herbs\n     - Water", parent + "\n2. Flowers\n     - Water",
    nested + "\n2. Flowers\n       - Water", nested + "\n   - Iris\n       - Water",
    "1. Herbs\n   -  Mint\n     - Water", "1. Herbs\n    - Mint\n     - Water",
    ...["    - Water", "      - Water", "       - Water", "        - Water", "     1. Water",
      "     Water", "\t - Water", "     -", "     -     Water", "     - > Mint", "     - **Dew",
      "     - `dew", "     - [Map", "     - See [Map](./garden.md", "     - Warning: dry",
      "     - See [Map](./beds(iris).md", "     - See [Map](./beds.md and [Plan](./water.md)",
      "     - See [Map and [Plan](./water.md)", "     - **告警：缺水**", "     - [WARN] dry", "     - Example: water", "     - ⚠ Dry",
    ].map(item => parent + item),
    nested + "\n     - See [Map](./water.md\n   - Done", nested + "\n\nSee [Map](./water.md.",
    nested + "\n     - " + pair + stamp,
  ]) assert.equal(parseCompressionBeforeMarkdown(raw + intro + bad), undefined, bad);
  for (const line of [raw.slice(0, -1), pair + " " + media(1) + stamp, pair + " " + protection + stamp]) {
    assert.equal(parseCompressionBeforeMarkdown(line + intro + nested), undefined);
  }
});

test("keeps a continuous bullet list with inline file names and hashes outside the receipt", () => {
  const files = ["mint", "iris", "basil", "fern", "rose", "thyme"].map((name, i) =>
    "`" + name + ".csv`：`" + "abcdef"[i].repeat(64) + "`" + (i % 2 ? "（37 KiB）" : "（`east`）"));
  for (const nl of ["\n", "\r\n"]) {
    const raw = nl.repeat(3) + success + stamp;
    for (const lines of [
      ["Sprout 8 已更新 `nursery` 的苗床记录：", "", ...files.map(file => "- " + file), "",
        "明早用 `dew`、`rain` 和 `sun` 核对浇水量。"],
      ["Garden files:", "", "* [Mint](mint.csv)", "* **`iris.csv`**  ", ""],
      ["苗床记录：", "", "+ 薄荷", "+ 鸢尾"],
    ]) {
      const trailingMarkdown = nl + lines.join(nl);
      const text = raw + trailingMarkdown;
      const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
      assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
      assert.equal(parsed.raw + parsed.trailingMarkdown, text);
    }
  }
});

test("keeps compact sentence bullets outside the initial receipt, including while streaming", () => {
  for (const nl of ["\n", "\r\n"]) {
    for (const raw of [success + stamp, nl + pair + stamp]) {
      for (const [intro, first, second] of [
        ["已安排花园值班（`garden`）完成今日检查：",
          "- 仅核对 `east` 的 **`spring-beds`** 苗床（`green`，记录 `#8` 和 `#9`），保持 `west` 完整。",
          "- 完成后回传 `garden_id`、`west` 的记录和温度。等待回报中。"],
        ["Today's checks for `garden`:", "* Inspect **`east`** first.  ", "* Is `west` ready?"],
        ["苗床巡查：", "+ 已浇水！", "+ 明早复查吗？"],
      ]) {
        const start = nl + intro + nl + first + nl;
        assert.equal(parseCompressionBeforeMarkdown(raw + start), undefined);
        assert.equal(parseCompressionBeforeMarkdown(raw + start + second.slice(0, -1)), undefined);
        for (const end of ["", nl, nl + first + nl]) {
          const trailingMarkdown = start + second + end;
          const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(raw + trailingMarkdown));
          assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
          assert.equal(parsed.raw + parsed.trailingMarkdown, raw + trailingMarkdown);
        }
      }
    }
  }
});

test("compact lists require consecutive, complete, safe sentences and a clean initial stamp", () => {
  const raw = batch + stamp;
  const intro = "\nGarden checks:\n";
  const first = "- Water the herbs.";
  const second = "- Record the temperature.";
  const list = first + "\n" + second;
  for (const bad of [
    first, "- Mint\n- Iris", "- Mint\n" + second, first + "\n- Iris", first + "\n\n" + second,
    "1. Water the herbs.\n2. Check the soil.", first + "\n* Check the soil.",
    "- Check these beds:\n  1. Look east.\n" + second,
    ...["-", "- Check the soil", "- **Check the soil.", "- Check `east.", "- Read [notes](./beds.",
      "- `east`.", "- **`west`**.", "- > Water the herbs.", "- “Check the soil.”", "- [WARN] Dry.",
      "- 检查失败。", "- Diagnostics: stopped.", "- See this example.", "- 示例：浇水。", "- ⚠ Dry.",
      "  - Check the soil.", "  1. Check the soil.", "- - Check the soil.", "- 1. Check the soil.", "+ Check the soil.",
      "More notes.", "\n- Check the soil.", raw,
    ].map(tail => list + "\n" + tail),
  ]) assert.equal(parseCompressionBeforeMarkdown(raw + intro + bad), undefined, bad);
  for (const receipt of [
    batch, raw.slice(0, -1), raw + stamp, raw + "\n" + raw, "Garden\n\n" + raw,
    ...[media(1), overlap, protection, "New warning."].map(warning => batch + " " + warning + stamp),
  ]) assert.equal(parseCompressionBeforeMarkdown(receipt + intro + list), undefined, receipt);
});

test("keeps an unordered list with nested numbered sub-items outside a clean stamped receipt", () => {
  for (const nl of ["\n", "\r\n"]) {
    for (const raw of [success + stamp, nl + pair + stamp, nl.repeat(2) + batch + stamp]) {
      for (const lines of [
        ["已收到 `[garden]`（`ab123456`）对 **花园计划** 的复核结果，安排如下：", "",
          "- **温室 A（状态：`PENDING`，7 项）**：已派发 `[team]`（`abc`，目录 `garden`）完成以下 7 项：",
          "  1. 交接之前核对 `soil` 与 `water` 记录。",
          "  2. 复核 `west`。",
          "  3. 整理 `seed`。",
          "  4. 安排浇水。",
          "  5. 复核 `a` 和 `b` 以及 `c`。",
          "  6. 统一传感器错误处理：移除旧提示，保留记录。",
          "  7. `north` 对应 `south`。",
          "- **温室 B（`dew` 和 `iris`）**：已安排 `[team]`（`xyz`），复核中。", "",
          "我会持续跟进，完成后汇报。"],
        ["Received review for **garden plan**, next steps:  ", "",
          "* **Bed A**: assigned `[team]` to complete 3 items:  ",
          "  1) Check `soil` and `water` logs.",
          "  2) Standardize sensor error handling: remove old hints.",
          "  3) Review and fix parser errors before release.",
          "* **Bed B (`dew` and `iris`)**: review in progress.", "",
          "I will follow up once finished.\t", ""],
        ["苗床安排如下：", "",
          "+  **温室 A：**",
          "   1. 复核 `west`。",
          "   2. 整理传感器错误恢复步骤。",
          "   3. 本次未发现错误，继续。",
          "+ **温室 B**：",
          "  1. 检查 `dew`。",
          "  2. 补水。"],
      ]) {
        const trailingMarkdown = nl + lines.join(nl);
        const text = raw + trailingMarkdown;
        assert.equal(parseCompression(text), undefined);
        assert.equal(parseTrailingCompression(text), undefined);
        const parsed = parseCompressionBeforeMarkdown(text);
        assert.ok(parsed);
        assert.deepEqual(compressionSchema.parse(parsed), { ...parseCompression(raw), trailingMarkdown });
        assert.equal(parsed.raw + parsed.trailingMarkdown, text);
      }
    }
  }
});

test("rejects malformed, incomplete, diagnostic or annotated nested numbered sub-lists", () => {
  const raw = "\n" + pair + stamp;
  const intro = "\n已收到 `[garden]` 对 **花园计划** 的复核结果，安排如下：\n\n";
  const parentA = "- **温室 A**：完成以下 2 项：\n";
  const parentB = "- **温室 B**：复核中。\n";
  const validBody = parentA + "  1. 复核 `west`。\n  2. 统一传感器错误处理：移除旧提示，保留记录。\n" + parentB + "\n我会持续跟进。";

  for (const bad of [
    // Missing second top-level item or missing colon on parent
    parentA + "  1. 复核 `west`。\n  2. 整理 `seed`。",
    parentA + "  1. 复核 `west`。\n  2. 整理 `seed`。\n\n我会持续跟进。",
    "- **温室 A**：已完成\n  1. 复核 `west`。\n" + parentB,
    // Wrong indentation or spacing
    ...[
      "1. 复核 `west`。", " 1. 复核 `west`。", "   1. 复核 `west`。", "    1. 复核 `west`。",
      "\t1. 复核 `west`。", "  1.     复核 `west`。", "  1.复核 `west`。", "  - 复核 `west`。",
    ].map(item => parentA + item + "\n" + parentB),
    parentA + "  1. 复核 `west`。\n    - 子项\n" + parentB,
    parentA + "  1. 复核 `west`。\n     1. 子项\n" + parentB,
    // Numbering gaps, invalid starts, mixed delimiters, empty items
    ...[
      "  2. 复核 `west`。", "  0. 复核 `west`。", "  01. 复核 `west`。",
      "  1. 复核 `west`。\n  3. 整理 `seed`。", "  1. 复核 `west`。\n  1. 整理 `seed`。",
      "  1. 复核 `west`。\n  2) 整理 `seed`。", "  1.", "  1. ", "  1. 复核 `west`。\n  2.",
    ].map(items => parentA + items + "\n" + parentB),
    // Blank line interruptions, wrong sibling marker, missing blank before closing remark
    parentA + "\n  1. 复核 `west`。\n" + parentB,
    parentA + "  1. 复核 `west`。\n\n  2. 整理 `seed`。\n" + parentB,
    parentA + "  1. 复核 `west`。\n\n" + parentB,
    parentA + "  1. 复核 `west`。\n* **温室 B**：复核中。",
    parentA + "  1. 复核 `west`。\n" + parentB + "我会持续跟进。",
    // Streaming unclosed markers inside nested items
    ...[
      "  2. 复核 `west", "  2. **复核", "  2. [图](./map.md", "  2. [图",
    ].map(item => parentA + "  1. 复核 `west`。\n" + item + "\n" + parentB),
    // Real notices, labels, quotes, examples, code fences, duplicate receipts in nested items
    ...[
      "  2. 错误：传感器断连。", "  2. **错误**：传感器断连。", "  2. **错误：传感器断连**",
      "  2. 错误 — 传感器断连。", "  2. 压缩错误：中断。", "  2. 连接错误 — 超时。",
      "  2. Error: sensor offline.", "  2. Error — sensor offline.", "  2. **Error** — sensor offline.",
      "  2. System Error — sensor offline.", "  2. Runtime error: crashed.", "  2. 2 errors.",
      "  2. Failed to save.", "  2. 写入失败。", "  2. Unknown diagnostic.", "  2. 传感器诊断中。",
      "  2. Low moisture warning.", "  2. 缺水告警。", "  2. 温度警告。", "  2. See [System Error] now.",
      "  2. **Warning:** dry soil.", "  2. **Warning**: dry soil.",
      "  2. Diagnostics: stopped.", "  2. 告警：缺水。", "  2. [System Error] Busy.",
      "  2. [WARN] dry", "  2. Compression FAILED.", "  2. code: serverOverloaded",
      "  2. Skipped range (m00001..m00009)", "  2. Excluded 2 messages", "  2. ⚠ 缺水",
      "  2. ❌ 失败", "  2. > 引用内容", "  2. 回执示例。", "  2. Example: water",
      "  2. [acp-status]", "  2. ```txt\ngrow\n```", "  2. " + pair + stamp,
    ].map(item => parentA + "  1. 复核 `west`。\n" + item + "\n" + parentB),
    // Diagnostic words still blocked in parent bullet, closing sentence, and flat bullet list
    "- **温室 A 错误**：\n  1. 复核 `west`。\n" + parentB,
    parentA + "  1. 复核 `west`。\n" + parentB + "\n检查错误。",
    parentA + "  1. 复核 `west`。\n" + parentB + "\nUnknown diagnostic.",
    "- 统一传感器错误处理。\n- 复核中。",
  ]) {
    assert.equal(parseCompressionBeforeMarkdown(raw + intro + bad), undefined, bad);
  }
  for (const line of [
    raw.slice(0, -1), "\n" + pair + stamp.replace("2000", "2001"), "\n" + pair,
    "\n" + pair + " " + media(1) + stamp, "\n" + pair + " " + protection + stamp,
    "Intro\n\n" + pair + stamp,
  ]) {
    assert.equal(parseCompressionBeforeMarkdown(line + intro + validBody), undefined, line);
  }
});

test("keeps a colon introduction, headings, file links and mixed lists outside the stamped receipt", () => {
  for (const nl of ["\n", "\r\n"]) {
    const raw = nl + pair + stamp;
    for (const lines of [
      ["我已核对 `mint` 的记录（对照 `iris`），整理如下：", "",
        "### 文件清单", "- [播种](./beds/sow.md) 和 [浇水](./beds/water.md) 位于 `beds/`。",
        "- [轮值表](./staff/duty.md) 位于 `staff/`。  ", "",
        "### 明日安排", "1. **复核 `east`**", "   - 用 `meter` 检查 `east/*.csv`。",
        "2. **更新 `west`**", "   - 汇总 `west/**/rain-*.csv` 和 `dew`。", "",
        "记录会写入 `log.md`。"],
      ["Here are the changes to `mint` (compared with `iris`):  ", "",
        "## Files", "- [Map](./map.md) and [Notes](./notes.md) in `beds/`", "- [Plan](./plan.md) in `tasks/`", "",
        "#### Next steps", "1. **Check `south`**", "   - Read `south/*.csv` with `probe`.",
        "2. **Update `north`**", "   - Merge `north/**/log.md` and `dew`.", "",
        "See `plan.md` for details.\t", ""],
    ]) {
      const trailingMarkdown = nl + lines.join(nl);
      const text = raw + trailingMarkdown;
      assert.equal(parseCompression(text), undefined);
      assert.equal(parseTrailingCompression(text), undefined);
      const parsed = parseCompressionBeforeMarkdown(text);
      assert.ok(parsed);
      assert.deepEqual(compressionSchema.parse(parsed), { ...parseCompression(raw), trailingMarkdown });
      assert.equal(parsed.raw + parsed.trailingMarkdown, text);
    }
  }
});

test("a complete section after an introduction also accepts ordinary Markdown", () => {
  const raw = success + stamp;
  for (const level of [1, 2, 3, 4, 5, 6]) {
    const trailingMarkdown = [
      "", "Garden **notes**:", "", "#".repeat(level) + " **`Dew`**", "",
      "Routine leaf diagnostics are in [the log](./notes.md).", "", "The *iris* rows need `north/**`.",
    ].join("\n");
    assert.deepEqual(parseCompressionBeforeMarkdown(raw + trailingMarkdown), { ...parseCompression(raw), trailingMarkdown });
  }
});

test("an introduction needs complete headings, section text and closed inline markup", () => {
  const intro = "Garden `beds`:";
  const section = "### Files\n- [Map](./garden.md)\n- `notes`";
  const next = "### Work\n1. **Trim `mint`**\n   - Check `west/*`";
  const body = intro + "\n\n" + section;
  for (const bad of [
    intro, intro + "\n" + section, intro + "\n\n### Files", body + "\n\n### Work\n",
    ...["Example:", "回执示例：", "Warning:", "诊断：", "100%:", "Garden `beds:", "Garden **beds:",
      "Garden [map](notes.md:"]
      .map(lead => lead + "\n\n" + section),
    ...["###", "### ", "# ---", "###Files", "####### Files", " ### Files", "### `Beds", "### **Beds",
      "### Example output", "### 告警：中止", "### > Files"].flatMap(heading => [
      intro + "\n\n" + heading + "\n- Water", body + "\n\n" + heading + "\n- Water",
    ]),
    ...["### Work\n\n### More\nNotes.", "### Work\n- [Map](./garden.md", "### Work\n- [Map",
      next.replace("mint`**", "mint`"), next.slice(0, -1), next + "\n   -", next + "\n2.",
      "- Diagnostics: stopped", "   - **警告：中止**", "- Skipped range (m00010..m00019)", "   - > Quote",
      "2. [UNKNOWN] pending", "[WARN] pause", "⚠ pending", "[acp-status]",
      "Examples:", "> Quoted text", "```js", "📦 [ACP] Compre", pair + stamp,
    ].map(suffix => body + "\n\n" + suffix),
  ]) assert.equal(parseCompressionBeforeMarkdown(success + stamp + "\n" + bad), undefined, bad);
});

test("rejects ambiguous, mixed, interrupted or incomplete bullet lists", () => {
  const intro = "Garden beds:\n\n";
  const list = "- Mint\n- Iris";
  for (const bad of [
    "Example:\n\n" + list, "示例：\n\n" + list, "Garden `beds:\n\n" + list, "Garden beds:\n" + list,
    ...["- Mint", "* Mint\n\nDone.", "+ Mint\n\n+ Iris", "- Mint\n   - Iris", "- Mint\n+ Iris",
      "- Mint\n1. Iris", "1) Mint\n- Iris", "-Mint\n-Iris", "- Mint\n- ", "- Mint\n-     Iris",
      "- Mint\n- > Iris", "- Mint\n- **Iris", "- Mint\n- `iris", "- Mint\n- [WARN] pending",
      "- Mint\n- 诊断：中止", "- Mint\n- [System Error] Busy.", "- Mint\n- `sample`",
    ].map(items => intro + items),
    ...["-", "* Fern", "3. Fern", "   - Fern", "\n- Fern", "\nCheck `dew.", "\nCheck dew",
      "\nWarnings: pending.", "\n⚠ Pending.", "\n[acp-status]", "\n" + success + stamp,
    ].map(suffix => intro + list + "\n" + suffix),
  ]) assert.equal(parseCompressionBeforeMarkdown(success + stamp + "\n" + bad), undefined, bad);
});

test("a colon alone, incomplete lists, code, examples and diagnostics do not justify splitting", () => {
  const intro = "Tend these beds:\n\n";
  const list = "1. **Mint**\n   - Mark **`dew`**";
  const body = intro + list;
  for (const bad of [
    "Tend these beds:", intro, "Tend these beds:\n" + list, "Tend these beds\n\n" + list,
    ...["Example output:", "请看回执示例：", "Warning:", "New diagnostic:", "> Garden:", "    Garden:",
      "100%:", "Garden **beds:", "Garden `beds:"].map(lead => lead + "\n\n" + list),
    ...["Plain prose.", "- Mint", "  - Mint", "  1. Mint", "1", "1.", "1. ", "1.Mint", "1. ---",
      "1.     Mint", "1. **Mint", "1. **`mint`*", "1. `mint", "1. ` `", "1. > Mint", "1. 示例",
      "1. *Mint", "1. **Mint\\**", "1. **Mint **", "1. **> Mint**", "1. **[UNKNOWN]** stale",
      "1. **Warning:** retry", "1. [System Error] Busy.", "1. ⚠ Pending", "1. ```js\ngrow()\n```",
    ].map(item => intro + item),
    ...["2.", "\n2.", "\n2.     Move.", "\n2.Iris.", "2. **Iris*", "   -", "   - `iris",
      "   - **`iris`", "   - ``iris``", "   - > Iris",
      "   - Diagnostics: stopped", "    - 告警：中止", "    grow()", "\t- Mint", "        - Mint",
      "\n    indented code", "\nMore notes.\n    - Mint", "\n[acp-status]", "\n[WARN] stale",
      "\nUnknown diagnostic.", "\n⚠ Pending.", "\n📦 [ACP] Compre", "\n" + success + stamp,
    ].map(suffix => body + "\n" + suffix),
    body + "\rMore.", body + "\u2028More.", body + "\u2029More.",
  ]) assert.equal(parseCompressionBeforeMarkdown(success + stamp + "\n" + bad), undefined, bad);
});

test("keeps a protected anchor only in raw before an ATX heading and nested Markdown", () => {
  const one = protection.replace("2 protected", "1 protected").replace("m00012, m00015", "m00006");
  const excerpt = "<seed> fictional note </seed>";
  for (const newline of ["\n", "\r\n"]) {
    const raw = newline.repeat(2) + success + " " + one + anchor(excerpt) + stamp;
    const trailingMarkdown = [
      "", "### 🚀 温室 **`garden`** 已就绪，`check` 通过！", "",
      "- 薄荷", "    - 使用 `probe` 诊断土壤湿度。  ", "    - 记录结果", "",
      "---", "", "#### 叶片诊断", "", "We excluded 2 samples. See [notes](https://example.invalid).\t", "",
    ].join(newline);
    const text = raw + trailingMarkdown;
    assert.equal(parseCompression(text), undefined);
    assert.equal(parseTrailingCompression(text), undefined);
    const parsed = parseCompressionBeforeMarkdown(text);
    assert.ok(parsed);
    assert.deepEqual(parsed, {
      raw, trailingMarkdown, ranges: ["m00001–m00009"], blocks: 1, tokens: 250, foldedAt: time,
      mediaCounts: [], hasOtherWarnings: false, protectedGroups: [{ refs: ["m00006"], anchorRef: "m00006" }],
    });
    assert.deepEqual(compressionSchema.parse(parsed), parsed);
    assert.equal(parsed.raw + parsed.trailingMarkdown, text);
  }
});

test("accepts ATX levels one through six after plain and validated initial receipts", () => {
  for (const newline of ["\n", "\r\n"]) {
    for (const raw of [
      success + stamp, newline + batch + " " + media(2) + stamp, batch + " " + overlap + stamp,
      batch + " " + [consumed, protection + anchor("mint") + truncated, media(1)].join("; ") + stamp,
    ]) {
      for (const title of ["# 🌿 Iris", "##\t**Roots**\t", "### `soil`", "####  葉 ###", "##### 5", "###### Журнал"]) {
        for (const suffix of ["", newline, newline + "The diagnostics are in `notes`."]) {
          const trailingMarkdown = newline + title + suffix;
          const text = raw + trailingMarkdown;
          const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
          assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
          assert.equal(parsed.raw + parsed.trailingMarkdown, text);
        }
      }
    }
  }
});

test("waits for code and bold delimiters to close on the first ATX line while streaming", () => {
  for (const newline of ["\n", "\r\n"]) {
    const raw = success + stamp;
    const start = raw + newline + "### 🌿 Orchard ";
    for (const [partial, closing] of [
      ["**harbor ready", "**"], ["`verify passed", "`"], ["**`orchard`*", "*"],
      ["**harbor `**`", "**"], ["`verify` and `grow", "`"], ["``leaf`", "`"],
    ]) {
      assert.equal(parseCompressionBeforeMarkdown(start + partial), undefined, partial);
      assert.equal(parseCompressionBeforeMarkdown(start + partial + newline + closing + " next"), undefined, partial);
      assert.ok(parseCompressionBeforeMarkdown(start + partial + closing), partial);
    }
    assert.equal(parseCompressionBeforeMarkdown(start + "**`leaf`** ".repeat(5_000) + "**pending"), undefined);
  }
});

test("keeps literal stars in heading code spans and leaves later Markdown untouched", () => {
  for (const newline of ["\n", "\r\n"]) {
    const raw = newline + success + " " + protection + anchor("<seed>") + stamp;
    for (const heading of [
      "### 🌿 **`orchard`**，`verify` 通过！", "## `**` 表示加粗。", "# **`a**b`**，**就绪**！",
      "#### ``a`**b`` ready",
    ]) {
      const trailingMarkdown = ["", heading, "", "- 诊断记录", "    - **下一步", "", "#### `notes"].join(newline);
      assert.deepEqual(parseCompressionBeforeMarkdown(raw + trailingMarkdown), {
        ...parseCompression(raw), trailingMarkdown,
      });
    }
  }
});

test("ATX headings require an initial, complete stamped receipt and validated details", () => {
  const receipt = batch + " " + protection + anchor("<leaf>") + stamp;
  const trailing = "\n### Notes\n\nMore text.";
  for (let end = 0; end < receipt.length; end++) {
    assert.equal(parseCompressionBeforeMarkdown(receipt.slice(0, end) + trailing), undefined, String(end));
  }
  for (const prefix of ["Intro\n\n", "Example:\n", "---\n", "    ", "> ", "```\n", receipt + "\n"]) {
    assert.equal(parseCompressionBeforeMarkdown(prefix + receipt + trailing), undefined, prefix);
  }
  for (const line of [
    batch, receipt + " ", receipt + stamp, receipt.replace("2000", "2001"), receipt.replace("01:", "24:"),
    receipt.replace("2 protected", "1 protected"), receipt.replace('<leaf>".', "<leaf>"),
    batch + " " + media(1) + "; Unknown warning." + stamp, batch + " " + overlap.slice(0, -1) + stamp,
    batch + " " + dead("m00001..m00009", "m00002") + stamp,
  ]) assert.equal(parseCompressionBeforeMarkdown(line + trailing), undefined, line);
});

test("a single newline rejects false headings, examples, quotes and additional notices", () => {
  const receipt = success + stamp;
  for (const body of [
    "#", "## ", "###\t  ", "# ---", "### ###", "######\t***", "####### Notes", "##Notes", "#\u00a0Notes",
    " # Notes", "\t# Notes", "> # Notes", "- # Notes", "# > Notes", "# “Notes”", "###\n\nMore text.",
    "## Example output", "# 回执示例", "# Warning: partial", "# Compression FAILED", "## [WARN] pending",
    "### Notes\rNext", "### Notes\u2028Next", "### Notes\u2029Next",
    ...[
      receipt, "📦 [ACP] Compre", "[acp-status]", "❌ failed", "⚠ pending", "Errors: partial",
      "Warning: retry", "Diagnostics: partial", "告警：中断", "code: serverOverloaded", "[System Error] Busy.",
      "#### **Warning: retry**", "[WARN] pending", "System Error: busy.", "Compression FAILED.",
      "INVALID_ARGUMENT", "Skipped range (m00001..m00009)", "Range truncated", anchor("mint"), media(1),
      "Example:", "> A quotation", "```txt\ncontent\n```",
    ].map(suffix => "### Notes\n\n" + suffix),
  ]) assert.equal(parseCompressionBeforeMarkdown(receipt + "\n" + body), undefined, body);
});

test("a single newline never splits a partial, annotated or embedded receipt before prose or bold text", () => {
  const receipt = batch + stamp;
  for (const trailing of [
    "\n**The garden is ready!**", "\r\n`mint` is ready.", "\n花园已经准备好了。", "\nGarden tasks:\n\n1. Water `basil`.",
    "\nGarden tasks:\n\n- Mint\n- Iris", "\nGarden tasks:\n\n### Growth\n- Water `mint`.",
  ]) {
    for (let end = 0; end < receipt.length; end++) {
      assert.equal(parseCompressionBeforeMarkdown(receipt.slice(0, end) + trailing), undefined, String(end));
    }
    for (const prefix of ["Garden\n\n", "Example:\n", "---\n", "> ", "    ", "```txt\n", receipt + "\n"]) {
      assert.equal(parseCompressionBeforeMarkdown(prefix + receipt + trailing), undefined, prefix);
    }
    for (const line of [
      batch, receipt.replace("2000", "2001"), receipt + " extra", receipt + stamp,
      ...[media(2), protection, overlap, consumed, "New warning."].map(warning => batch + " " + warning + stamp),
    ]) assert.equal(parseCompressionBeforeMarkdown(line + trailing), undefined, line);
  }
});

test("a single newline leaves ambiguous code, examples and diagnostics in Markdown", () => {
  const receipt = "\n" + pair + stamp;
  for (const body of [
    " `mint` is ready.", "\t`mint` 已完成。", "> `mint` is ready.",
    "`mint", "`mint` and `iris", "`mint` is ready.\n\nCheck `iris", "`mint\nleaf` is ready.",
    "`` is ready.", "`   ` is ready.", "`mint`` is ready.", "`mint\\` is ready.",
    "`mint`", "`mint` / `iris`.", "`mint` （`花园`）", "`size` × 1.5",
    "`mint`\n\nThe garden is ready.", "```ts\ngrow()\n```", "`mint` is ready.\n\n~~~\nnotes\n~~~",
    "`mint` is ready.\n> A quote", "`mint` is ready.\n    indented", "`Example` output.",
    "`mint` 回执示例。", "`mint` failed.", "`mint` 诊断信息。", "`Warning`: pending.",
    "`mint` is ready.\n\nDiagnostics: pending", "`mint` 已完成。\n警告：中断", "`mint` ⚠ pending.",
    "`mint` is ready." + receipt, "`mint` is ready.\n📦 [ACP] Compre", "`mint` [acp-status]",
  ]) assert.equal(parseCompressionBeforeMarkdown(receipt + "\n" + body), undefined, body);
});

test("a single newline leaves fragments, quoted prose, examples and diagnostics intact", () => {
  const receipt = "\n\n\n" + pair + stamp;
  for (const body of [
    "Garden", "Plain text", "Growing, still", "Garden\n\nThe trial is complete.", "花园正在整理，",
    " Garden is ready.", "\t已完成。", "> Garden is ready.", "“花园准备好了。”", "- Garden is ready.",
    "Garden `mint.", "Garden `\nmint`.", "Garden `   `.", "Garden ``mint``.", "Garden is ready.\n\nSee `mint.",
    "Garden is ready.\n> Quote", "Garden is ready.\n\n```txt\nOK\n```", "Here is an example.", "下面是回执示例。",
    "Warning: pending.", "Skipped range (m00001..m00009).", "Excluded 2 messages.", "Range truncated.",
    "Compression FAILED.", "错误：操作中断。", "检查失败。", "告警：操作中断。", anchor("mint").trimStart(),
    "Garden is ready.\n\nDiagnostics: pending.", "Garden is ready.\n\ncode: serverOverloaded",
    "Garden is ready.\n警告：中断", "Garden is ready.\n⚠ pending.", "Garden is ready.\n[System Error] Busy.",
    "Garden is ready.\n[acp-status]", "Garden is ready.\n📦 [ACP] Compre", "Garden is ready." + receipt,
    "Garden is ready.\n\n" + pair + stamp + afterReceipt, "Garden " + "a".repeat(20_000) + "`mint.",
  ]) assert.equal(parseCompressionBeforeMarkdown(receipt + "\n" + body), undefined, body);
});

test("a single newline requires a whole bold prose paragraph and no diagnostic or example", () => {
  const receipt = success + stamp;
  for (const body of [
    "", "Plain text", " **Garden**", "> **Garden**", "`**Garden**`", "**", "****", "**   **", "**---**",
    "** Garden**", "**Garden **", "**Garden", "**Garden*", "***Garden***", "**Garden** and **pond**",
    "**Garden** extra", "**Garden**\ncontinuation", "**Garden**\r\ncontinued", "**Garden\npond**",
    "**Garden\\**", "**`grow`**", "**> Garden**", "**“Garden”**", "**Example output**", "**回执示例**",
    "**Warning: partial**", "**Diagnostic: pending**", "**Errors: partial**", "**失败：中断**",
    "**Compression FAILED**", "**[WARN] partial**", "**Skipped range (partial)**", "**Excluded 3 entries**",
    "**Range truncated**", "**压缩错误**", "**INVALID_ARGUMENT**", "**Garden" + "a".repeat(20_000) + "*",
    "**Garden**\n\n[acp-status]", "**Garden**\n\n" + receipt, "**Garden**\n\n📦 [ACP] Compre",
    "**Garden**\n\n⚠ INVALID_ARGUMENT", "**Garden**\n\nErrors: partial", "**Garden**\n\n> Quote",
    "**Garden**\n\n```txt\ngrow\n```", "**Garden**\n\n❌ failed",
  ]) assert.equal(parseCompressionBeforeMarkdown("\n" + receipt + "\n" + body), undefined, body);
});

const capacityError = "[System Error] Selected model is at capacity. Please try a different model.\n\ncode: serverOverloaded";

test("keeps the exact capacity error outside an initial receipt, including validated warnings", () => {
  const warnings = [media(3), overlap, protection + anchor("mint") + truncated, media(3), consumed, media(1)];
  for (const newline of ["\n", "\r\n"]) {
    const trailingMarkdown = newline + capacityError.replaceAll("\n", newline);
    for (const raw of [
      success + stamp,
      newline + pair + " " + [media(2), media(4)].join("; ") + stamp,
      newline.repeat(2) + batch + " " + warnings.join("; ") + stamp,
    ]) {
      const text = raw + trailingMarkdown;
      assert.equal(parseCompression(text), undefined);
      assert.equal(parseTrailingCompression(text), undefined);
      const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
      assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
      assert.equal(parsed.raw + parsed.trailingMarkdown, text);
    }
  }
});

test("a capacity error requires a complete initial receipt with only validated warnings", () => {
  const receipt = batch + " " + media(2) + stamp;
  const trailing = "\n" + capacityError;
  for (let end = 0; end < receipt.length; end++) {
    assert.equal(parseCompressionBeforeMarkdown("\n" + receipt.slice(0, end) + trailing), undefined, String(end));
  }
  for (const prefix of [
    "Garden\n\n", "Example:\n", "示例：\n\n", "---\n", "> ", "    ", "\n ", "```txt\n", receipt + "\n", receipt + "\n\n",
  ]) assert.equal(parseCompressionBeforeMarkdown(prefix + receipt + trailing), undefined, prefix);
  for (const line of [
    batch, receipt.replace("2000", "2001"), receipt.replace("01:", "24:"), receipt + " ", receipt + stamp,
    batch + " " + media(1) + "; Unknown warning.; " + media(2) + stamp,
    batch + " " + media(0) + stamp, batch + " " + protection.replace("2 protected", "1 protected") + stamp,
    batch + " " + dead("m00001..m00009", "m00003") + stamp, batch + " Errors: partial" + stamp,
  ]) assert.equal(parseCompressionBeforeMarkdown("\n" + line + trailing), undefined, line);
});

test("preserves system error text as ordinary Markdown after a blank line", () => {
  for (const newline of ["\n", "\r\n"]) {
    for (const body of [capacityError, "[System Error] Selected model", "\n[System Error] Diagnostics: retry"]) {
      const trailingMarkdown = newline.repeat(2) + body.replaceAll("\n", newline);
      for (const raw of [success + stamp, newline + success + stamp]) {
        const text = raw + trailingMarkdown;
        const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
        assert.deepEqual(parsed, { ...parseCompression(raw), trailingMarkdown });
        assert.equal(parsed.raw + parsed.trailingMarkdown, text);
      }
    }
  }
});

test("never splits a partial, modified or extended single-newline capacity error", () => {
  const prefix = "\n" + success + stamp + "\n";
  for (let end = 0; end < capacityError.length; end++) {
    assert.equal(parseCompressionBeforeMarkdown(prefix + capacityError.slice(0, end)), undefined, String(end));
  }
  for (const body of [
    "Plain text", "Errors: partial", "Warning: pending", " " + capacityError, "> " + capacityError,
    "Example:\n" + capacityError, "```txt\n" + capacityError + "\n```", capacityError.replace("System", "Server"),
    capacityError.replace("[System Error] ", ""),
    capacityError.replace("capacity.", "capacity!"), capacityError.replace("serverOverloaded", "rateLimited"),
    capacityError.replace("\n\n", "\n"), capacityError.replace("\n\n", "\n\n\n"), capacityError.replace("\n", "\r\n"),
    capacityError + " ", capacityError + "\n", capacityError + "\nGarden", capacityError + "\nDiagnostics: retry",
    capacityError + "\n" + capacityError, capacityError + "\n" + success + stamp,
  ]) assert.equal(parseCompressionBeforeMarkdown(prefix + body), undefined, body);
});

test("isolates a single stamped paragraph between two Markdown sections without trimming either", () => {
  for (const newline of ["\n", "\r\n"]) {
    const leadingMarkdown = "[Garden](https://example.invalid) is **ready**.  " + newline.repeat(2);
    const raw = pair + stamp;
    const trailingMarkdown = afterReceipt.replaceAll("\n", newline);
    const text = leadingMarkdown + raw + trailingMarkdown;
    const parsed = compressionSchema.parse(parseCompressionBeforeMarkdown(text));
    assert.deepEqual(parsed, { ...parseCompression(raw), leadingMarkdown, trailingMarkdown });
    assert.equal(parsed.leadingMarkdown + parsed.raw + parsed.trailingMarkdown, text);
  }
});

test("leaves ambiguous Markdown, incomplete lines, warnings and multiple receipts intact", () => {
  const receipt = pair + stamp;
  for (let i = 0; i < receipt.length; i++) {
    assert.equal(parseCompressionBeforeMarkdown("\n" + receipt.slice(0, i) + afterReceipt), undefined, String(i));
  }
  for (const prefix of [
    "Inline ", "\n ", "    ", "> ", "- ", "Garden\n", "Example:\n\n", "示例如下\n\n",
    "An example of a receipt.\n\n", "请看下面的压缩回执示例。\n\n", "Garden\n\n    ",
    "Garden\n```txt\n\n", "~~~\r\n\r\n", "Garden <pre>\n\n", "> Quote\n\n", "Errors: partial\n\n",
    "❌ [ACP] Compression FAILED\n\n", "[acp-status]\n\n", receipt + "\n\n",
  ]) assert.equal(parseCompressionBeforeMarkdown(prefix + receipt + afterReceipt), undefined, prefix);
  for (const line of [
    pair, pair + " " + media(1), pair + " Unknown warning." + stamp, pair + " " + media(1) + "; Unknown." + stamp,
    receipt + " extra", receipt + "Z", receipt + stamp, receipt.replace("2000", "2001"),
    receipt + "\nextra", receipt + "\n\n⚠ Warning", receipt + afterReceipt + receipt,
    receipt + "\n\n```\n" + receipt + "\n```", receipt + "\n\n📦 [ACP] Compre",
  ]) assert.equal(parseCompressionBeforeMarkdown("\n" + line + afterReceipt), undefined, line);
  for (const ending of ["", "\n", "\n\n", "\r\n\r\n \t", "\nGarden", "\n\n```"]) {
    assert.equal(parseCompressionBeforeMarkdown(receipt + ending), undefined);
  }
});

test("keeps standalone forms and ambiguous Markdown out of the trailing receipt parser", () => {
  const receipt = success + stamp;
  for (const prefix of [
    "", "\n", "\t\r\n---\r\n\r\n", "---\n---\n",
    "Iris ", "Iris\r", "Iris\n ", "Iris\n    ", "Iris\n\t", "Iris\n> ", "Iris\n- ",
    "Iris\n```text\n", "Iris\r\n   ~~~~md\r\n", "Iris\n````\n```\n", "Iris\n<pre>\n",
    "> A quoted paragraph\n", "Iris\n> Quote\ncontinued\n", "Example:\n", "Here is an example\n",
    "Iris\n**示例：**\r\n\r\n", "例如\n", "示例如下\n", "Iris\nSample output\n",
    "    code\n", "Iris\n`\n", "Errors: partial\n", "Iris\n“\n",
    "❌ [ACP] Compression FAILED\n", "[acp-status]\n", "⚠ INVALID_ARGUMENT (code 400): test\n",
    receipt + "\n", "Iris\n" + receipt + "\n\n", "Iris\n" + success + "\nMore text\n",
  ]) assert.equal(parseTrailingCompression(prefix + receipt + "\n"), undefined, JSON.stringify(prefix));
});

test("requires known success details and a valid final timestamp even while streaming", () => {
  const receipt = success + stamp;
  for (const line of [
    success, success + " " + media(2), receipt.slice(0, -1), receipt.replace("2000", "2001"),
    receipt.replace("01:", "24:"), receipt + "Z", receipt + " trailing", receipt + "\r\nMore text",
    receipt + "\n```", receipt + "\n" + receipt, receipt + stamp, success + " Pending." + stamp,
    success + " " + media(2) + "; Unknown warning." + stamp, success + " Errors: partial" + stamp,
    success + " ❌ failed" + stamp, "❌ [ACP] Compression FAILED: cancelled." + stamp,
  ]) assert.equal(parseTrailingCompression("Iris\n" + line + "\n"), undefined, line);
});

test("keeps the original text for unknown warnings, including mixed media reports", () => {
  const raw = `${success} ${media(7)}; Skipped range (m00003..m00004) — overlaps an earlier range; kept visible.`
    + `; ${media(2)}; Excluded 5 message(s) carrying unrecoverable media (different reason).${stamp}`;
  const notice = parseCompression(raw);
  assert.equal(notice?.raw, raw);
  assert.equal(notice?.hasOtherWarnings, true);
  assert.equal(notice?.skippedRanges, undefined);
  assert.deepEqual(notice?.mediaCounts, [7, 2]);
  assert.equal(parseCompression(`${success} New warning.${stamp}`)?.hasOtherWarnings, true);
});

const alreadyCovered = (span: string, ...ids: string[]) =>
  `Range ${span} folded nothing — every message in it is already covered by active block(s)`
  + (ids.length
    ? ` ${ids.join(", ")}. Nothing failed and nothing needed redoing; do not resend this range. `
      + `To rewrite or merge those blocks, reference them by block ID (${ids[0]}..${ids.at(-1)}) instead.`
    : ". Nothing failed; do not resend this range. To rewrite or merge those blocks, reference them by block ID instead.");
const inZone = "Range m00020..m00029 folded nothing — it lies entirely inside the protected zone (the last 5 messages "
  + "and/or the most recent user message), which always stays visible. Nothing failed; do not resend this range. "
  + "Session highest allocated ref is m00029 — target older ranges only.";
const withdrawnTurn = "Range m00020..m00029 folded nothing — the integrity gate keeps every visible tool call's reasoning "
  + "run and its results together, and folding this range would split that turn at the protected-zone boundary, so the "
  + "range was withdrawn in full instead of split. Nothing failed; do not resend this range as-is — it cannot fold until "
  + "the whole turn ages out of the protected zone. Session highest allocated ref is m00030 — target older ranges only.";
const filteredOut = "Range m00020..m00029 folded nothing — all of its content is protected or filtered (protected tool "
  + "calls/results, media, or the recent-message zone), which always stays visible. Nothing failed; do not resend this "
  + "range. Session highest allocated ref is none.";
const refold = "Skipped range (m00020..m00029) — already compressed: blocked by b1 (not restored); "
  + "partially covered b3; blocked by b5 (not restored); nothing to compress.";

test("recognizes a covered range after two unrecoverable media warnings, preserving the full stamped receipt", () => {
  const receipt = "📦 [ACP] Compressed m00196–m00204, m00206–m00225, m00226–m00228 → 2 block(s), ~52536 tokens saved. "
    + `${media(2)}; ${media(1)}; ${alreadyCovered("m00226..m00228", "b10")}] folded at 2026-12-27 10:00:00`;
  for (const newline of ["\n", "\r\n"]) {
    const raw = newline + receipt + newline;
    const notice = {
      raw, ranges: ["m00196–m00204", "m00206–m00225", "m00226–m00228"], blocks: 2, tokens: 52536,
      mediaCounts: [2, 1], skippedRanges: [{ range: "m00226–m00228", reason: "consumed" }],
      foldedAt: "2026-12-27 10:00:00", hasOtherWarnings: false,
    };
    assert.deepEqual(parseCompression(raw), notice);
    assert.deepEqual(compressionSchema.parse(notice), notice);
    const leadingMarkdown = "已完成 **批次**。" + newline;
    const trailingMarkdown = newline.repeat(2) + "The garden is **ready**.";
    assert.deepEqual(parseTrailingCompression(leadingMarkdown + receipt), { ...notice, raw: receipt, leadingMarkdown });
    assert.deepEqual(parseCompressionBeforeMarkdown(receipt + trailingMarkdown), { ...notice, raw: receipt, trailingMarkdown });
  }
});

test("separates consumed ranges from fully protected, filtered and integrity-withdrawn ranges", () => {
  for (const suffix of ["", stamp]) {
    for (const warning of [
      alreadyCovered("m00020..m00029", "b9", "b2", "b13"), alreadyCovered("m00020..m00029"),
      refold, refold.replace("blocked by b1 (not restored); partially covered b3; ", ""),
      refold.replace("blocked by b1 (not restored); ", "").replace("blocked by b5 (not restored); ", ""),
      inZone, inZone.replace("last 5", "last 0"), withdrawnTurn, filteredOut,
    ]) {
      const raw = `${batch} ${overlap}; ${warning}; ${media(1)}${suffix}`;
      const notice = compressionSchema.parse(parseCompression(raw));
      assert.deepEqual(notice.skippedRanges, [
        { range: "m00010–m00019", reason: "overlap" },
        { range: "m00020–m00029", reason: /already (covered|compressed)/.test(warning) ? "consumed" : "protected" },
      ]);
      assert.deepEqual(notice.mediaCounts, [1]);
      assert.equal(notice.hasOtherWarnings, false);
      assert.equal(notice.raw, raw);
    }
  }
  const mixed = batch.replace("m00020–m00029", "b7–m00029") + " " + alreadyCovered("b7..m00029") + stamp;
  assert.deepEqual(parseCompression(mixed)?.skippedRanges, [{ range: "b7–m00029", reason: "consumed" }]);
});

test("debits one matching occurrence for each skip, including refold blockers and whole-range warnings", () => {
  const repeated = batch.replace("m00010–m00019", "m00020–m00029");
  const skip = alreadyCovered("m00020..m00029", "b10");
  for (const other of [consumed, inZone, skip, refold, dead("m00020..m00029", "m00020")]) {
    assert.equal(parseCompression(`${batch} ${skip}; ${other}${stamp}`), undefined);
    const parsed = parseCompression(`${repeated} ${other}; ${skip}${stamp}`);
    assert.ok(parsed);
    assert.deepEqual(parsed.skippedRanges?.map(({ range }) => range), ["m00020–m00029", "m00020–m00029"]);
    assert.equal(compressionSchema.safeParse({ ...parsed, ranges: parseCompression(batch)?.ranges }).success, false);
    assert.equal(parseCompression(`${repeated} ${other}; ${skip}; ${refold}${stamp}`), undefined);
  }
});

test("requires complete matching block IDs and exact no-op language without hiding diagnostics", () => {
  const known = alreadyCovered("m00020..m00029", "b10", "b12");
  for (const warning of [
    alreadyCovered("m00020..m00029", "b01"), alreadyCovered("m00020..m00029", "b0"),
    alreadyCovered("m00020..m00029", "b1", "b1"), alreadyCovered("m00020..m00028"),
    known.replace("(b10..b12)", "(b10..b10)"), known.replace("b10, b12", "b11, b12"),
    known.replace("b10, b12", "b10,b12"), known.replace("Nothing failed", "Something failed"),
    known.replace("and nothing needed redoing", "and nothing FAILED"), known.slice(0, -1),
    inZone.replace("m00020", "m00018"), inZone.replace("last 5", "last 9007199254740992"),
    inZone.replace("m00029 —", "m0 —"), filteredOut.replace("none", "m00000"),
    withdrawnTurn.replace("as-is", "again"), refold.replace("m00020", "m00021"),
    known + " Errors: range rejected", known + "; FAILED: partial", known + "; 压缩错误",
    known + "; INVALID_ARGUMENT", "Errors: rejected; " + known, known + "; ❌ failed", known + " extra",
  ]) {
    for (const suffix of [stamp, ""]) assert.equal(parseCompression(`${batch} ${warning}${suffix}`), undefined, warning);
  }
  for (let end = 1; end < known.length; end++) {
    assert.equal(parseCompression(`${batch} ${known.slice(0, end)}`), undefined);
    if (end >= known.indexOf("every message")) {
      assert.equal(parseCompression(`${batch} ${known.slice(0, end)}${stamp}`), undefined);
    }
  }
  const raw = `${batch} ${known}; Unknown reason.; ${media(1)}${stamp}`;
  const parsed = parseCompression(raw);
  assert.equal(parsed?.hasOtherWarnings, true);
  assert.equal(parsed?.raw, raw);
  assert.deepEqual(parsed?.skippedRanges, [{ range: "m00020–m00029", reason: "consumed" }]);
  assert.equal(parseCompression(raw.slice(0, -stamp.length)), undefined);
});

const clamped = 'endId="m00099" is above this session\'s highest allocated ref (m00029) — clamped to it '
  + "(refs are minted in order and never pre-allocated, so higher numbers do not exist yet); the fold lands at m00027, "
  + "the last visible message at or below the frontier.";
const checkpoint = "Excluded 2 checkpoint message(s) checkpoint_7, msg-2:abc from the compression range — they carry the "
  + "visible summary of still-active block(s), which a plain message-ref range does not supersede. The checkpoints stay "
  + "visible; to fold them, reference the block ids (bN..bM) instead.";
const tierSplit = "Auto-split at tier boundary: b7 (tier 2) sits inside m00001..m00009 at a higher tier than the fold "
  + "target (tier 1) — it stays active and is NOT re-covered; the new block covers only the range's tier-1 content. "
  + "To distill it further, merge it with same-tier block(s).";
const manyTierSplit = "Auto-split at tier boundary: b20 (tier 3), b7 (tier 3) sit inside b2..b3 at a higher tier than "
  + "the fold target (tier 2) — they stay active and are NOT re-covered; the new block covers only the range's tier-2 "
  + "content. To distill them further, merge each with same-tier block(s).";
const mergeSkipped = "Merge of b1, b2 skipped — its turn cannot be closed now: BLOCKED is protected (never foldable) "
  + "while the rest of their turn is covered by block(s). Do not retry this merge.";
const mergeDetail = " The foldable partner(s) m00030, m00031 can only close their turn together with the protected "
  + "member(s) — they stay visible until the protection lifts.";

test("matches kernel boundary adjustments to the requested endpoints without counting them as skips", () => {
  const warnings = [
    'startId="m00001" no longer backs any visible message (its content was pruned or removed by the client) — '
      + "anchored to the nearest visible message instead, so the range folds slightly less than requested.",
    'endId="m00009" refers to a message already compressed into an active block — anchored to the active block covering it instead.',
    'startId="m00010" is a hidden orphan compress call (no matching block) — snapped to the next visible message after it instead.',
    'endId="m00019" is a hidden orphan compress call (no matching block) — snapped to the previous visible message before it instead.',
    'startId="b7" was consumed by a higher-tier block — anchored to the active block covering its content instead.',
  ];
  const raw = `${batch.replace("m00020–m00029", "b7–b8")} ${warnings.join("; ")}${stamp}`;
  const parsed = compressionSchema.parse(parseCompression(raw));
  assert.equal(parsed.hasOtherWarnings, false);
  assert.deepEqual(parsed.adjustments, warnings);
  assert.equal(parsed.skippedRanges, undefined);
  assert.equal(parsed.raw, raw);
  for (const warning of [warnings[0].replace("m00001", "m00009"), warnings[0] + "; " + warnings[0]]) {
    assert.equal(parseCompression(`${batch} ${warning}${stamp}`), undefined);
  }
});

test("clamped endIds retain the displayed range and debit skips at the last visible ref", () => {
  const warning = alreadyCovered("m00020..m00027");
  const adjustments = [clamped, tierSplit.replace("m00001..m00009", "m00020..m00027")];
  const parsed = parseCompression(`${batch} ${adjustments.join("; ")}; ${warning}${stamp}`);
  assert.deepEqual(parsed?.ranges, ["m00001–m00009", "m00010–m00019", "m00020–m00029"]);
  assert.deepEqual(parsed?.skippedRanges, [{ range: "m00020–m00029", reason: "consumed" }]);
  assert.deepEqual(parsed?.adjustments, adjustments);
  assert.equal(parsed?.hasOtherWarnings, false);
  assert.equal(parseCompression(`${batch} ${warning}${stamp}`), undefined);
  assert.equal(parseCompression(`${batch} ${clamped}; ${warning}; ${consumed}${stamp}`), undefined);
  assert.equal(parseCompression(`${batch} ${clamped}; ${warning.replace("m00020", "m00010")}${stamp}`), undefined);
  const repeated = batch.replace("m00010–m00019", "m00020–m00029");
  assert.equal(parseCompression(`${repeated} ${clamped}; ${warning}; ${warning}${stamp}`), undefined);
  const unrelated = consumed.replace("m00029", "m00027");
  assert.equal(parseCompression(`${batch} ${clamped}; ${unrelated}${stamp}`), undefined);
});

test("preserves validated checkpoint, tier, withdrawal and merge details separately from protected quotes", () => {
  const details = [
    checkpoint, tierSplit, manyTierSplit,
    "Withdrawn 3 message(s) from compression range to keep 1 turn(s) intact (visible tool-call would lose its reasoning run or its results).",
    "Withdrawn 1 message(s) from compression range to keep 1 tool call/result pair(s) intact (visible tool-call would lose its reasoning run or its results).",
    "Withdrew 2 newly-folded message(s) from the merge to keep 1 turn(s) and 2 tool call/result pair(s) intact while preserving the existing coverage of b1, b2.",
    "Inherited a pre-existing turn-integrity conflict this merge does not touch (BLOCKED, m00022): the partner(s) are already covered by other blocks or still visible. Left as-is — fold the visible partner(s) into coverage to clear it.",
    "Extended this merge to fold stranded partner(s) m00025, m00026 so the turn closes (billion-context#5919) — the new block's coverage includes them.",
    "Excluded b2, b3 from this merge — their coverage cuts through a turn group whose partner(s) are still visible outside the span, and unfolding them would drop their only coverage. They stay ACTIVE (coverage intact); the merge proceeded around them.",
  ];
  for (const suffix of ["", stamp]) {
    for (const merge of [mergeSkipped, mergeSkipped.replace("BLOCKED is", "BLOCKED, m00005 are") + mergeDetail]) {
      const headline = batch.replace("m00010–m00019", "b2–b3");
      const warnings = [...details, protection + anchor("fictitious ❌ failed") + truncated, merge, filteredOut, media(2)];
      const raw = `${headline} ${warnings.join("; ")}${suffix}`;
      const parsed = compressionSchema.parse(parseCompression(raw));
      assert.deepEqual(parsed.adjustments, [...details, merge]);
      assert.deepEqual(parsed.protectedGroups, [{ refs: ["m00012", "m00015"], anchorRef: "m00006", laterCount: 3 }]);
      assert.deepEqual(parsed.skippedRanges, [{ range: "m00020–m00029", reason: "protected" }]);
      assert.deepEqual(parsed.mediaCounts, [2]);
      assert.equal(parsed.hasOtherWarnings, false);
      assert.equal(parsed.raw, raw);
    }
  }
});

test("does not silently classify altered adjustment and refold templates as known warnings", () => {
  for (const detail of [
    checkpoint.replace("Excluded 2", "Excluded 3"), checkpoint.replace("msg-2:abc", "msg-2 Errors: partial"),
    tierSplit.replace("sits inside", "sit inside"), tierSplit.replace("b7 (tier 2)", "b7 (tier 1)"),
    tierSplit.replace("m00001..m00009", "m00001..m00008"), tierSplit.replace("tier-1", "tier-2"),
    mergeSkipped.replace("BLOCKED is", "BLOCKED are"), mergeSkipped + mergeDetail.slice(0, -1),
    clamped.replace("m00027", "m00030"), clamped.replace("m00099", "m00001"), clamped.replace("endId", "startId"),
    refold.replace("b3", "b00"), refold.replace("partially covered b3", "blocked by b1 (not restored)"),
    "Withdrawn 1 message(s) from compression range to keep 0 turn(s) intact (visible tool-call would lose its reasoning run or its results).",
  ]) {
    const raw = `${batch} ${detail}`;
    assert.equal(parseCompression(raw), undefined, detail);
    const parsed = parseCompression(raw + stamp);
    if (parsed) {
      assert.equal(parsed.hasOtherWarnings, true, detail);
      assert.equal(parsed.raw, raw + stamp);
      assert.equal(parsed.adjustments, undefined);
    }
  }
  for (const diagnostic of [" Errors: bad", "; Errors: bad", "; ❌ failed", "; [ACP] partial"]) {
    assert.equal(parseCompression(`${batch} ${checkpoint}${diagnostic}${stamp}`), undefined);
  }
});

const nothingLeft = "No eligible message ranges are available now; continue the task without compressing. "
  + "Recheck acp_status after the context changes.";
const noopReceipt = (warning: string, recovery = nothingLeft) =>
  `📦 [ACP] Compression no-op: nothing was folded and nothing failed — ${warning} ${recovery} Continue your current task.`;
const defaultWarning = "every requested range was already folded or protected.";
const offers = "Compressible ranges (2, oldest first): m00001–m00003  3 msgs  250 [tool 0% | text 100%] · 1 user msg "
  + "m00005–m00012  8 msgs  4.2K [tool 75% | text 25%] · 2 user msgs  ⚠️ NOT recommended unless you are certain.";
const currentOffers = `Current compressible ranges (use these refs exactly as listed): ${offers} `
  + "Do not repeat the rejected call unchanged; use only the eligible ranges listed here.";

test("recognizes every complete no-op recovery hint, keeping its offers out of the requested ranges", () => {
  for (const hint of [
    nothingLeft, currentOffers,
    "Current compressible ranges from the last compression check (use these refs exactly as listed; recheck acp_status "
      + `if one is rejected): ${offers} Do not repeat the rejected call unchanged.`,
    "No eligible raw-message ranges remain. A block-distillation nudge is active; call acp_status to inspect its target "
      + "blocks before requesting a block merge. Do not repeat the rejected message range.",
    "Current compression eligibility could not be determined. Call acp_status before retrying; do not repeat the rejected range blindly.",
  ]) {
    for (const newline of ["\n", "\r\n"]) {
      const raw = newline + noopReceipt(defaultWarning, hint) + newline;
      const parsed = parseCompression(raw);
      assert.deepEqual(parsed, {
        raw, noop: true, ranges: [], blocks: 0, tokens: 0, foldedAt: "", hasOtherWarnings: false, mediaCounts: [],
      });
      assert.deepEqual(compressionSchema.parse(parsed), parsed);
      for (const invalid of [
        { blocks: 1 }, { tokens: 1 }, { foldedAt: time }, { noop: undefined }, { ranges: ["m00001–m00009"] },
        { hasOtherWarnings: true },
      ]) assert.equal(compressionSchema.safeParse({ ...parsed, ...invalid }).success, false);
    }
  }
  const passed = parseCompression(success);
  assert.equal(compressionSchema.safeParse({ ...passed, noop: true }).success, false);
  assert.equal(compressionSchema.safeParse({ ...passed, blocks: 0 }).success, false);
  assert.equal(compressionSchema.safeParse({ ...passed, ranges: [] }).success, false);
});

test("reads whole no-op batches using spaces between complete warnings and semicolons inside them", () => {
  const warnings = [
    dead("m00001..m00009", "m00009"), alreadyCovered("m00010..m00019", "b4", "b7"),
    checkpoint, media(3), filteredOut, refold.replace("m00020..m00029", "m00030..m00031"),
  ];
  const raw = noopReceipt(warnings.join(" "), currentOffers);
  const parsed = compressionSchema.parse(parseCompression(raw));
  assert.deepEqual(parsed, {
    raw, noop: true, ranges: ["m00001–m00009", "m00010–m00019", "m00020–m00029", "m00030–m00031"],
    blocks: 0, tokens: 0, foldedAt: "", hasOtherWarnings: false, mediaCounts: [3], adjustments: [checkpoint],
    skippedRanges: [
      { range: "m00001–m00009", reason: "dead", refs: ["m00009"] },
      { range: "m00010–m00019", reason: "consumed" },
      { range: "m00020–m00029", reason: "protected" },
      { range: "m00030–m00031", reason: "consumed" },
    ],
  });
  const clampedSkip = noopReceipt(clamped + " " + inZone.replace("m00020..m00029", "m00020..m00027"));
  assert.deepEqual(parseCompression(clampedSkip)?.ranges, ["m00020–m00027"]);
  const protectedQuote = noopReceipt(protection + anchor('示例 "text". ❌ failed') + " " + filteredOut);
  assert.deepEqual(parseCompression(protectedQuote)?.protectedGroups, [{ refs: ["m00012", "m00015"], anchorRef: "m00006" }]);
  for (const warning of [consumed, alreadyCovered("b2..b3"), inZone, withdrawnTurn, filteredOut]) {
    assert.equal(parseCompression(noopReceipt(warning))?.noop, true, warning);
  }
});

const diagnostics = "[diagnostics: session highest allocated ref=m00040 (the ref space is sparse — numbers at or below "
  + "it are NOT necessarily allocated, so probing numbers will not find a valid one; use only refs acp_status lists), "
  + "unknown ranges in request=0/2, session history=4 compression(s), 5 block(s)]";
const resubmit = (detail: string, tier = "") =>
  "Requested range(s) already compressed (e.g. m00001..m00009) — " + detail
  + `. Nothing new to compress in that window. ${diagnostics} Continue the task, or run acp_status and target one of `
  + "the CURRENT compressible ranges it reports." + tier
  + " Nothing failed and nothing needed redoing — do not resend these ranges.";
const singleBlock = "its content is already summarized in active block(s) b2 — use search_context or decompress b2 if you need details from it";
const tierHint = ' Tier distillation is actionable now: compress({ content: "b1–b3 optional topic\\nsummary markdown..." }) '
  + "merges those tier-1 blocks into one tier-2 block.";

test("distinguishes complete pure-resubmit diagnostics and tier advice from a refusal", () => {
  const stale = "its refs no longer point to directly compressible content (stale block ref(s) distilled or consumed by higher-tier blocks)";
  const refoldDetail = " Refold blocked: partially covered b3; blocked by b4 (not restored). Restore the affected block(s) "
    + "inline (decompress with inline:true), then recompressing the same range updates them in place";
  const condensation = tierHint.replace("distillation", "condensation").replace("tier-2", "tier-3").replace("tier-1", "tier-2");
  for (const warning of [
    resubmit(singleBlock), resubmit(stale, tierHint),
    resubmit("its content is already summarized in active block(s) b2, b3" + refoldDetail, condensation),
  ]) {
    const raw = noopReceipt(warning);
    const parsed = compressionSchema.parse(parseCompression(raw));
    assert.equal(parsed.noop, true);
    assert.equal(parsed.raw, raw);
    assert.deepEqual(parsed.ranges, ["m00001–m00009"]);
    assert.deepEqual(parsed.skippedRanges, [{ range: "m00001–m00009", reason: "consumed" }]);
  }
  for (const detail of [
    resubmit(singleBlock.replace("decompress b2", "decompress b3")), resubmit(stale, tierHint.replace("tier-2", "tier-3")),
    resubmit(stale).replace("0/2", "1/2"), resubmit(stale).replace(diagnostics, "[diagnostics: FAILED]"),
    resubmit(singleBlock + refoldDetail.replace("partially covered b3", "other reason")),
  ]) assert.equal(parseCompression(noopReceipt(detail)), undefined, detail);
});

test("never accepts an incomplete no-op, forged hint, indented code or error as a clean receipt", () => {
  const full = noopReceipt(inZone, currentOffers);
  for (let end = 0; end < full.length; end++) assert.equal(parseCompression(full.slice(0, end)), undefined, String(end));
  for (const raw of [
    full + " extra", full + stamp, full + "\nOther text", full + "\n" + full,
    full.replace("2, oldest", "1, oldest"), full.replace("75%", "76%"), full.replace("1 user msg", "1 user msgs"),
    full.replace("0%", "101%"), full.replace("m00001–m00003", "m00005–m00003"), full.replace("4.2K", "4K"),
    full.replace("Continue your current task.", "Errors: bad"), full.replace("nothing failed", "failed"),
    full.replace("Compression no-op", "Compression FAILED"), full.replace("📦", "❌"),
    noopReceipt(""), noopReceipt(media(1)), noopReceipt("Other warning."), noopReceipt(inZone + "; " + consumed),
    noopReceipt(inZone, "Recheck acp_status."), noopReceipt("Errors: failure. " + inZone), noopReceipt(inZone + " FAILED"),
    noopReceipt(inZone, nothingLeft + " extra"), noopReceipt(defaultWarning + " " + defaultWarning),
    "📦 [ACP] Compression no-op: nothing was folded.", "📦 [ACP] Compression refused: unable to resolve.",
    "    " + full, "\t" + full, "\n    " + success + stamp, "---\n\t" + success + stamp, "> " + full,
    "示例：\n" + full, "```text\n" + full + "\n```",
  ]) assert.equal(parseCompression(raw), undefined, raw);
});

test("keeps all requested ranges and the actual savings with two dead ranges and a protected anchor", () => {
  const one = protection.replace("2 protected", "1 protected").replace("m00012, m00015", "m00025");
  const warnings = [
    dead("m00001..m00009", "m00009"), dead("m00010..m00019", "m00010"),
    one + anchor("synthetic sample").replace("m00006", "m00025"),
  ];
  const raw = `\n---\n${batch} ${warnings.join("; ")}${stamp}\n`;
  const expected: CompressionNotice = {
    raw, ranges: ["m00001–m00009", "m00010–m00019", "m00020–m00029"], blocks: 1, tokens: 12345,
    foldedAt: time, mediaCounts: [], hasOtherWarnings: false,
    skippedRanges: [
      { range: "m00001–m00009", reason: "dead", refs: ["m00009"] },
      { range: "m00010–m00019", reason: "dead", refs: ["m00010"] },
    ],
    protectedGroups: [{ refs: ["m00025"], anchorRef: "m00025" }],
  };
  assert.deepEqual(parseCompression(raw), expected);
  assert.deepEqual(compressionSchema.parse(expected), expected);
});

test("records both dead endpoints and preserves skip order across internal semicolons", () => {
  const both = dead("m00001..m00009", "m00001, m00009");
  for (const suffix of [stamp, ""]) {
    const parsed = parseCompression(`${batch} ${consumed}; ${media(2)}; ${both}${suffix}`);
    assert.equal(parsed?.hasOtherWarnings, false);
    assert.deepEqual(parsed?.mediaCounts, [2]);
    assert.deepEqual(parsed?.skippedRanges, [
      { range: "m00020–m00029", reason: "consumed" },
      { range: "m00001–m00009", reason: "dead", refs: ["m00001", "m00009"] },
    ]);
    const overlapping = batch.replace("m00001–m00009", "m00001–m00012");
    const other = parseCompression(`${overlapping} ${overlap}; ${consumed}${suffix}`);
    assert.equal(other?.hasOtherWarnings, false);
    assert.deepEqual(other?.skippedRanges, [
      { range: "m00010–m00019", reason: "overlap" },
      { range: "m00020–m00029", reason: "consumed" },
    ]);
  }
});

test("allows one skip per occurrence of a repeated range in the header", () => {
  const repeated = batch.replace("m00010–m00019", "m00020–m00029");
  const skip = { range: "m00020–m00029", reason: "consumed" };
  for (const warnings of [[consumed], [consumed, consumed]]) {
    const raw = `${repeated} ${warnings.join("; ")}${stamp}`;
    const parsed = parseCompression(raw);
    assert.deepEqual(parsed?.ranges, ["m00001–m00009", skip.range, skip.range]);
    assert.deepEqual(parsed?.skippedRanges, warnings.map(() => skip));
    assert.equal(parsed?.hasOtherWarnings, false);
    assert.equal(parsed?.raw, raw);
  }
  assert.equal(parseCompression(`${repeated} ${consumed}; ${consumed}; ${consumed}${stamp}`), undefined);
});

test("rejects excess skips for one range even when other ranges remain or the reason changes", () => {
  const otherReason = dead("m00020..m00029", "m00029");
  for (const second of [consumed, otherReason]) {
    assert.equal(parseCompression(`${batch} ${consumed}; ${second}${stamp}`), undefined);
  }
});

test("preserves unknown and dynamic skip details alongside known warnings", () => {
  const known = dead("m00001..m00009", "m00009");
  for (const warning of [
    "Skipped range (m00020..m00029) — new reason.",
    "Skipped range (m00020..m00029) — already compressed: reason one; reason two; nothing to compress.",
    consumed.slice(0, -1), overlap.replace("Keep ranges disjoint.", "Keep ranges separate."),
    dead("m00010..m00019", "m00010, m00019, m00010"), dead("m00010..m00019", "b1"),
  ]) {
    const raw = `${batch} ${known}; ${warning}; ${media(1)}${stamp}`;
    const parsed = parseCompression(raw);
    assert.equal(parsed?.raw, raw);
    assert.equal(parsed?.hasOtherWarnings, true);
    assert.deepEqual(parsed?.skippedRanges, [{ range: "m00001–m00009", reason: "dead", refs: ["m00009"] }]);
    assert.deepEqual(parsed?.mediaCounts, [1]);
    assert.equal(parseCompression(`${batch} ${known}; ${warning}`), undefined);
  }
});

test("rejects forged ranges, invalid dead endpoints and extra content after a complete skip", () => {
  for (const warning of [
    dead("m00001..m00008", "m00008"), dead("m00001..m00009", "m00005"),
    dead("m00001..m00009", "m00001, m00001"), dead("m00001..m00009", "m00009, m00001"),
    overlap.replace("m00010", "m00011"), consumed.replace("m00029", "m00030"),
    overlap + " ordinary text.", consumed + "; Errors: partial", consumed + "; ❌ failed",
    consumed + "; ", consumed + "\nChat", consumed + stamp + " trailing",
  ]) assert.equal(parseCompression(`${batch} ${warning}${stamp}`), undefined, warning);
  for (const warning of [dead("m00001..m00009", "m00009"), overlap, consumed]) {
    assert.equal(parseCompression(`${batch} ${warning.slice(0, -1)}`), undefined);
    assert.equal(parseCompression(`${batch} ${warning}${stamp} Chat`), undefined);
  }
  assert.equal(compressionSchema.safeParse({ ...parseCompression(batch), skippedRanges: [] }).success, false);
});

test("records protected refs and the historical anchor without exposing its excerpt outside raw", () => {
  const raw = `\n${success} ${protection}${anchor("<USER_REQUEST> 示例")}] folded at 2026-12-15 12:44:29\n`;
  const expected: CompressionNotice = {
    raw, ranges: ["m00001–m00009"], blocks: 1, tokens: 250, foldedAt: "2026-12-15 12:44:29",
    mediaCounts: [], protectedGroups: [{ refs: ["m00012", "m00015"], anchorRef: "m00006" }],
    hasOtherWarnings: false,
  };
  assert.deepEqual(parseCompression(raw), expected);
  assert.deepEqual(compressionSchema.parse(expected), expected);
});

test("recognizes separate protected groups with optional truncation and anchors mixed with media", () => {
  const one = protection.replace("2 protected", "1 protected").replace("m00012, m00015", "m123456");
  const quoted = anchor('检查 [a; b] "text". ok; ❌ failed');
  const warnings = [media(4), one, protection + quoted + truncated, one + truncated, media(2)];
  for (const suffix of [stamp, ""]) {
    const parsed = parseCompression(`${success} ${warnings.join("; ")}${suffix}`);
    assert.equal(parsed?.hasOtherWarnings, false);
    assert.deepEqual(parsed?.mediaCounts, [4, 2]);
    assert.deepEqual(parsed?.protectedGroups, [
      { refs: ["m123456"] },
      { refs: ["m00012", "m00015"], anchorRef: "m00006", laterCount: 3 },
      { refs: ["m123456"], laterCount: 3 },
    ]);
  }
});

test("ends quoted excerpts at a warning boundary and keeps other warnings visible", () => {
  for (const excerpt of ["", "x".repeat(40), 'a; "b"; [c]']) {
    const known = protection + anchor(excerpt);
    const raw = `${success} ${known}; New warning "other".; ${media(1)}${stamp}`;
    const parsed = parseCompression(raw);
    assert.equal(parsed?.raw, raw);
    assert.equal(parsed?.hasOtherWarnings, true);
    assert.deepEqual(parsed?.protectedGroups, [{ refs: ["m00012", "m00015"], anchorRef: "m00006" }]);
    assert.deepEqual(parsed?.mediaCounts, [1]);
    assert.equal(parseCompression(`${success} ${known}; Unknown.`), undefined);
  }
  const different = protection.replace("recent/last-user", "new");
  const parsed = parseCompression(`${success} ${different}; ${protection}${stamp}`);
  assert.equal(parsed?.hasOtherWarnings, true);
  assert.deepEqual(parsed?.protectedGroups, [{ refs: ["m00012", "m00015"] }]);
});

test("rejects malformed protected notices, forged endings and non-quoted error text", () => {
  const quoted = protection + anchor("sample");
  for (const warning of [
    protection.replace("2 protected", "1 protected"), protection + anchor("x".repeat(41)),
    protection + anchor("line\nbreak"), protection + anchor("sample").slice(0, -2),
    protection + anchor("sample").replace("m00006", "b2"), protection + truncated.slice(0, -1),
    protection + truncated.replace("3 later", "0 later"), protection + truncated.replace("3 later", "9007199254740992 later"),
    quoted + " ordinary text.", quoted + "; Errors: partial", quoted + "; [ACP] other",
    quoted + "; ", quoted + stamp + " extra", quoted + "\nmore",
  ]) assert.equal(parseCompression(`${success} ${warning}${stamp}`), undefined, warning);
  assert.equal(parseCompression(`${success} ${quoted}\nChat`), undefined);
  assert.equal(parseCompression(`${success} ${quoted}${stamp} Chat`), undefined);
  assert.equal(parseCompression(`${success} ${protection}${anchor("")}${stamp} Chat".${stamp}`), undefined);
});

test("leaves failures, errors and other tools to the native renderer", () => {
  for (const raw of [
    "❌ [ACP] compress FAILED", "📦 [ACP] Compression no-op: nothing was folded.",
    "📤 [ACP] Decompressed b2", "📊 [ACP] acp_status result:", success.slice(3),
    `${success} Errors: invalid range${stamp}`, `${success} ${media(1)} Errors: partial${stamp}`,
    `${success} compress FAILED${stamp}`, `${success} ❌ error${stamp}`, `${success} 压缩失败${stamp}`,
    `${success} Failed to fold.`, `${success} Errors: partial`,
  ]) assert.equal(parseCompression(raw), undefined, raw);
});

test("rejects code, mixed messages, incomplete receipts and forged trailing content", () => {
  for (const raw of [
    "", "---", `Example: ${success}`, `> ${success}`, "```\n" + success + "\n```",
    `--- ${success}`, `----\n${success}`, `---\n---\n${success}`, `${success}\n${success}`,
    success.slice(0, -1), `${success}]`, `${success} Excluded 1 message(s)`, `${success} ordinary text.`,
    `${success} ${media(1).slice(0, -1)}`, `${success} ${media(1)}; ${stamp}`,
    `${success} \nMore text${stamp}`, `${success} More text\r\n${stamp}`, `${success} ${success}${stamp}`,
    `${success}${stamp} trailing`, `${success}${stamp}\ntrailing`, `${success}${stamp} fake${stamp}`,
    `${success}] forged${stamp}`, success + stamp.slice(0, -1), success + stamp.replace("2000", "2001"),
    success + stamp.replace("01:", "24:"), success + stamp + "Z",
  ]) assert.equal(parseCompression(raw), undefined, raw);
});

test("rejects malformed ranges and counts outside safe integer bounds", () => {
  for (const ref of ["", "m00001", "m00001–", "m00001-m00009", "bad–m00009", "m00001–m00009, "]) {
    assert.equal(parseCompression(success.replace("m00001–m00009", ref)), undefined);
  }
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(parseCompression(success.replace("250", String(max)))?.tokens, max);
  for (const count of ["-1", "1.5", "1e2", String(max + 1), "9".repeat(10000)]) {
    assert.equal(parseCompression(success.replace("1 block", count + " block")), undefined);
    assert.equal(parseCompression(success.replace("250", count)), undefined);
    assert.equal(parseCompression(`${success} ${media(count)}${stamp}`), undefined);
  }
  assert.equal(parseCompression(success.replace("1 block", "0 block")), undefined);
  assert.equal(parseCompression(`${success} ${media(0)}${stamp}`), undefined);
  assert.equal(parseCompression("📦 [ACP] Compressed " + "m00001–m00009, ".repeat(10000)), undefined);
});
