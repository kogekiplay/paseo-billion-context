import { Text } from "react-native";
import { defineTranslations, useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import type { z } from "zod";
import { NoticeShell, noticeStyles } from "./notice.tsx";
import { toolReceiptSchema } from "./tool-receipt.ts";

const en = {
  success: "Completed", noop: "No change", partial: "Partial failure", failed: "Failed",
  disabled: "Disabled", warning: "Warning",
  cacheSummary: "Cache report", cacheFull: "Full cache report", cacheError: "Cache report unavailable",
  requests_one: "{{count}} request", requests_other: "{{count}} requests",
  retrieved: "Original retrieved", exported: "Original exported", missingOriginal: "Original unavailable",
  missingRef: "Message reference required", writeError: "Export failed",
  recorded: "Rule recorded", removed: "Rule removed", listed: "Rules listed", cleared: "Rules cleared",
  empty: "No saved rules", duplicate: "Rule already saved", ruleRejected: "Rule request rejected",
  retired: "Blocks retired", restored: "Blocks restored", rewritten: "Block summaries updated",
  alreadyRetired: "Already retired", alreadyActive: "Already active", blockRejected: "Block request rejected",
  skipped: "Some blocks skipped", unavailable: "Tool disabled on this proxy",
  absorbed: "Tool output summarized", alreadyAbsorbed: "Already summarized",
  longSummaryTitle: "Summary didn’t shrink", longSummary: "Summary saved without reducing size",
  absorbRejected: "Cannot summarize tool output",
  imageRestored: "Original image restored", badImage: "Cannot restore image",
  missingQuery: "Search query required", unknownSession: "Unknown search session",
  missingBlock: "Block ID required", badRange: "Cannot restore range",
} as const;

const zh = {
  success: "已完成", noop: "无变更", partial: "部分失败", failed: "失败", disabled: "未启用", warning: "警告",
  cacheSummary: "缓存报告", cacheFull: "完整缓存报告", cacheError: "无法生成缓存报告",
  requests_other: "{{count}} 次请求",
  retrieved: "已取回原文", exported: "已导出原文", missingOriginal: "原文不可用",
  missingRef: "缺少消息引用", writeError: "导出失败",
  recorded: "已记录规则", removed: "已移除规则", listed: "已列出规则", cleared: "已清空规则",
  empty: "暂无规则", duplicate: "规则已存在", ruleRejected: "规则请求被拒绝",
  retired: "已移出上下文", restored: "已恢复区块", rewritten: "已更新区块摘要",
  alreadyRetired: "区块已移出", alreadyActive: "区块已激活", blockRejected: "区块请求被拒绝",
  skipped: "已跳过部分区块", unavailable: "代理未启用此工具",
  absorbed: "已提炼工具输出", alreadyAbsorbed: "已提炼过此输出",
  longSummaryTitle: "已保存摘要，长度未缩减", longSummary: "已保存摘要，长度未缩减",
  absorbRejected: "无法提炼工具输出",
  imageRestored: "已恢复原图", badImage: "无法恢复原图",
  missingQuery: "缺少搜索词", unknownSession: "找不到搜索会话",
  missingBlock: "缺少区块 ID", badRange: "无法恢复指定范围",
} as const;

const messages = defineTranslations({ resources: { en, "zh-CN": zh } });

function ToolReceiptItem({ item, theme, layout }: PluginTimelineItemProps<z.infer<typeof toolReceiptSchema>>) {
  const { t } = useTranslation(messages);
  const { raw, tool, status, detail, requests } = item.data;
  const alert = status !== "success" && status !== "noop";
  const tone = status === "failed" ? "danger" : alert ? "warning" : "neutral";
  const showTool = status === "disabled" || status === "partial";
  const title = showTool
    ? `${t(status)} · ${tool}`
    : [alert && t(status), t(detail), requests !== undefined && t("requests", { count: requests })].filter(Boolean).join(" · ");
  const description = showTool ? t(detail) : `${tool} · ${t(status)}`;

  return (
    <NoticeShell
      key={raw}
      theme={theme}
      layout={layout}
      icon={alert ? "AlertTriangle" : "Layers"}
      tone={tone}
      singleLine
      summary={detail === "longSummary" ? `${t(status)} · ${t("longSummaryTitle")}` : title}
      headerLabel={showTool ? `${title} · ${description}` : `${tool} · ${title}`}
      raw={raw}
      renderDetails={() => (
        <Text accessibilityRole={alert ? "alert" : undefined} style={[noticeStyles.note, { color: theme.colors.foreground }]}>
          {description}
        </Text>
      )}
    />
  );
}

export const toolReceiptRenderer = {
  kind: "tool-receipt",
  version: 1,
  schema: toolReceiptSchema,
  Component: ToolReceiptItem,
};
