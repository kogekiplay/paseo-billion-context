import { z } from "zod";

const upstreamSignatureNoticeSchema = z.strictObject({
  raw: z.string(),
  tool: z.string().regex(/^[A-Za-z_][\w.-]*:[A-Za-z_][\w.-]*$/),
  position: z.int().nonnegative(),
});

const signedBatchSplitNoticeSchema = z.strictObject({
  raw: z.string(),
  kind: z.literal("signed-batch-split"),
});

export const signatureNoticeSchema = z.union([
  upstreamSignatureNoticeSchema,
  signedBatchSplitNoticeSchema,
]);

export type SignatureNotice = z.infer<typeof signatureNoticeSchema>;

const prefix = "⚠ INVALID_ARGUMENT (code 400): Function call is missing a thought_signature in functionCall parts. "
  + "This is required for tools to work correctly, and missing thought_signature may lead to degraded model performance. "
  + "Additional data, function call ";
const suffix = " Please refer to https://aistudio.google.com/docs/thought-signatures for more details.";
const call = /^`([^`\s]+)` , position (0|[1-9]\d{0,15})\.$/;

const signedBatchSplit = "⚠ request failed (code 400): "
  + JSON.stringify({
    error: "acp-proxy failure: GOOGLE_SIGNED_BATCH_SPLIT",
    detail: "GOOGLE_SIGNED_BATCH_SPLIT: a fold removed the signed first call. "
      + "Restore the folded batch and retry, or start a new conversation. History is preserved.",
    retryable: false,
  });

export function parseSignatureNotice(text: string): SignatureNotice | undefined {
  const line = text.trim();
  if (line === signedBatchSplit) {
    return signatureNoticeSchema.safeParse({ raw: text, kind: "signed-batch-split" }).data;
  }
  if (!line.startsWith(prefix) || !line.endsWith(suffix)) return;
  const match = call.exec(line.slice(prefix.length, -suffix.length));
  if (!match) return;
  return signatureNoticeSchema.safeParse({ raw: text, tool: match[1], position: Number(match[2]) }).data;
}
