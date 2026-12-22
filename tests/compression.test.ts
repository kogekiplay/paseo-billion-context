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
  for (const trailing of ["\n**The garden is ready!**", "\r\n`mint` is ready.", "\n花园已经准备好了。"]) {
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
