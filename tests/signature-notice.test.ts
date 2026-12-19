import assert from "node:assert/strict";
import test from "node:test";
import { parseSignatureNotice, signatureNoticeSchema, type SignatureNotice } from "../client/signature-notice.ts";

const message = "⚠ INVALID_ARGUMENT (code 400): Function call is missing a thought_signature in functionCall parts. "
  + "This is required for tools to work correctly, and missing thought_signature may lead to degraded model performance. "
  + "Additional data, function call `default_api:read_file` , position 2. "
  + "Please refer to https://aistudio.google.com/docs/thought-signatures for more details.";

test("recognizes the complete standalone signature error and preserves the qualified tool and raw text", () => {
  for (const raw of [message, `\n${message}\n`, `\r\n  ${message}\t\r\n`]) {
    const expected: SignatureNotice = { raw, tool: "default_api:read_file", position: 2 };
    assert.deepEqual(parseSignatureNotice(raw), expected);
    assert.deepEqual(signatureNoticeSchema.parse(expected), expected);
  }
  const raw = message.replace("read_file", "list_files").replace("position 2", "position 0");
  assert.deepEqual(parseSignatureNotice(raw), { raw, tool: "default_api:list_files", position: 0 });
});

test("ignores examples, quotes, partial errors and changes to the error template", () => {
  for (const raw of [
    "", "thought_signature", "Example: " + message, "> " + message, "---\n" + message,
    "```\n" + message + "\n```", message + " trailing", message + "\nmore", message + "\n" + message,
    message.slice(0, -1), message.slice(2), message.replace("400", "403"),
    message.replace("INVALID_ARGUMENT", "UNKNOWN"), message.replace("functionCall", "functionResponse"),
    message.replace("may lead", "will lead"), message.replace("` ,", "`,"),
    message.replace("Additional data", "\nAdditional data"), message.replaceAll("`", '"'),
    message.replace("aistudio.google.com", "example.org"), message.replace("https:", "http:"),
  ]) assert.equal(parseSignatureNotice(raw), undefined, raw);
});

test("rejects invalid tool names and unsafe or malformed positions", () => {
  for (const tool of ["", "read_file", ":read_file", "default_api:", "a:b:c", "a:b c", "a:b\nc", "a:b`c", "a:b()"]) {
    assert.equal(parseSignatureNotice(message.replace("default_api:read_file", tool)), undefined);
  }
  const withPosition = (n: string) => message.replace("position 2", "position " + n);
  const max = Number.MAX_SAFE_INTEGER;
  const maxRaw = withPosition(String(max));
  assert.deepEqual(parseSignatureNotice(maxRaw), { raw: maxRaw, tool: "default_api:read_file", position: max });
  for (const n of ["", "-1", "+1", "01", "1.5", "1e2", String(max + 1), "9".repeat(10000)]) {
    assert.equal(parseSignatureNotice(withPosition(n)), undefined);
  }
});

const signedBatchSplit = '⚠ request failed (code 400): {"error":"acp-proxy failure: GOOGLE_SIGNED_BATCH_SPLIT",'
  + '"detail":"GOOGLE_SIGNED_BATCH_SPLIT: a fold removed the signed first call. '
  + 'Restore the folded batch and retry, or start a new conversation. History is preserved.",'
  + '"retryable":false}';

test("recognizes the complete standalone GOOGLE_SIGNED_BATCH_SPLIT local error and preserves raw text", () => {
  for (const raw of [signedBatchSplit, `\n${signedBatchSplit}\n`, `\r\n  ${signedBatchSplit}\t\r\n`]) {
    const expected: SignatureNotice = { raw, kind: "signed-batch-split" };
    assert.deepEqual(parseSignatureNotice(raw), expected);
    assert.deepEqual(signatureNoticeSchema.parse(expected), expected);
  }
});

test("rejects mixed text, unknown fields, similar proxy errors, and truncated GOOGLE_SIGNED_BATCH_SPLIT payloads", () => {
  for (const raw of [
    "Example: " + signedBatchSplit,
    "Prefix\n" + signedBatchSplit,
    "> " + signedBatchSplit,
    "---\n" + signedBatchSplit,
    "```\n" + signedBatchSplit + "\n```",
    signedBatchSplit + " trailing",
    signedBatchSplit + "\nmore",
    signedBatchSplit + "\n" + signedBatchSplit,
    signedBatchSplit + "\n" + message,
    signedBatchSplit.slice(0, -1),
    signedBatchSplit.slice(0, -18),
    signedBatchSplit.slice(0, 64),
    signedBatchSplit.slice(2),
    signedBatchSplit.replace(',"retryable":false}', ',"retryable":false,"extra":true}'),
    signedBatchSplit.replace(',"retryable":false}', ',"retryable":false,"upstreamFailure":{"kind":"unknown"}}'),
    signedBatchSplit.replace(',"retryable":false}', ',"retryable":false,"tool":"default_api:read_file"}'),
    signedBatchSplit.replace(',"retryable":false}', "}"),
    signedBatchSplit.replace('"retryable":false', '"retryable":true'),
    signedBatchSplit.replace('"retryable":false', '"retryable":"false"'),
    signedBatchSplit.replace("(code 400)", "(code 502)"),
    signedBatchSplit.replace("(code 400)", "(code 403)"),
    signedBatchSplit.replace("request failed", "INVALID_ARGUMENT"),
    signedBatchSplit.replace("acp-proxy failure: GOOGLE_SIGNED_BATCH_SPLIT", "acp-proxy failure"),
    signedBatchSplit.replace("acp-proxy failure: GOOGLE_SIGNED_BATCH_SPLIT", "acp-proxy failure: OTHER_SPLIT"),
    signedBatchSplit.replace("History is preserved.", "History was reset."),
    signedBatchSplit.replace('{"error":', '{ "error": '),
    signedBatchSplit.replace('"detail":', '\n"detail":'),
    '⚠ request failed (code 502): {"error":"acp-proxy failure","detail":"upstream timeout"}',
  ]) assert.equal(parseSignatureNotice(raw), undefined, raw);

  for (const invalid of [
    { raw: signedBatchSplit },
    { raw: signedBatchSplit, kind: "other" },
    { raw: signedBatchSplit, kind: "signed-batch-split", extra: true },
    { raw: signedBatchSplit, kind: "signed-batch-split", tool: "default_api:read_file", position: 0 },
    { raw: message, tool: "default_api:read_file", position: 2, extra: true },
  ]) assert.equal(signatureNoticeSchema.safeParse(invalid).success, false);
});
