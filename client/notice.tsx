import { useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  useTranslation,
  type PluginTimelineItemProps,
  type PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { parseActivityNotice } from "./activity-notice.ts";
import {
  parseCompression, parseCompressionBeforeMarkdown, parseTrailingCompression, type CompressionNotice,
} from "./compression.ts";
import { parseFailureNotice } from "./failure-notice.ts";
import { messages } from "./messages.ts";
import { parseOverviewNotice } from "./overview-notice.ts";
import { parseSignatureNotice, type SignatureNotice } from "./signature-notice.ts";
import { parseStatusNotice, type StatusNotice } from "./status-notice.ts";

export const ACP_NOTICE_TRANSFORMER_ID = "acp-notice";
export const COMPRESSION_NOTICE_KIND = "compression-notice";
export const COMPRESSION_NOTICE_VERSION = 1;
export const STATUS_NOTICE_KIND = "status-notice";
export const STATUS_NOTICE_VERSION = 1;
export const SIGNATURE_NOTICE_KIND = "signature-notice";
export const SIGNATURE_NOTICE_VERSION = 1;
export const ACTIVITY_NOTICE_KIND = "activity-notice";
export const ACTIVITY_NOTICE_VERSION = 1;
export const FAILURE_NOTICE_KIND = "failure-notice";
export const FAILURE_NOTICE_VERSION = 1;
export const OVERVIEW_NOTICE_KIND = "overview-notice";
export const OVERVIEW_NOTICE_VERSION = 1;

export const transformAcpNotice: PluginTimelineTransformerContribution<"assistant_message">["transform"] = ({
  item,
}) => {
  const compression = parseCompression(item.text)
    ?? parseTrailingCompression(item.text)
    ?? parseCompressionBeforeMarkdown(item.text);
  if (compression) {
    return {
      items: [{
        type: "plugin",
        kind: COMPRESSION_NOTICE_KIND,
        version: COMPRESSION_NOTICE_VERSION,
        data: compression,
      }],
    };
  }
  const status = parseStatusNotice(item.text);
  if (status) {
    return {
      items: [{
        type: "plugin",
        kind: STATUS_NOTICE_KIND,
        version: STATUS_NOTICE_VERSION,
        data: status,
      }],
    };
  }
  const signature = parseSignatureNotice(item.text);
  if (signature) {
    return {
      items: [{
        type: "plugin",
        kind: SIGNATURE_NOTICE_KIND,
        version: SIGNATURE_NOTICE_VERSION,
        data: signature,
      }],
    };
  }
  const activity = parseActivityNotice(item.text);
  if (activity) {
    return {
      items: [{
        type: "plugin",
        kind: ACTIVITY_NOTICE_KIND,
        version: ACTIVITY_NOTICE_VERSION,
        data: activity,
      }],
    };
  }
  const failure = parseFailureNotice(item.text);
  if (failure) {
    return {
      items: [{
        type: "plugin",
        kind: FAILURE_NOTICE_KIND,
        version: FAILURE_NOTICE_VERSION,
        data: failure,
      }],
    };
  }
  const overview = parseOverviewNotice(item.text);
  if (overview) {
    return {
      items: [{
        type: "plugin",
        kind: OVERVIEW_NOTICE_KIND,
        version: OVERVIEW_NOTICE_VERSION,
        data: overview,
      }],
    };
  }
  return undefined;
};

export function resolveMonoFont(platform?: "ios" | "android" | "web") {
  if (platform === "ios") return "ui-monospace";
  if (platform === "web") {
    return "SFMono-Regular, Menlo, Monaco, Consolas, 'Liberation Mono', 'Courier New', monospace";
  }
  return "monospace";
}

type NoticeTone = "neutral" | "warning" | "danger";

export function NoticeShell({
  theme,
  layout,
  icon,
  summary,
  hint = "",
  warningText = "",
  singleLine = false,
  headerLabel,
  raw,
  defaultExpanded = false,
  defaultShowRaw,
  tone = "neutral",
  rawShowLabel,
  rawHideLabel,
  renderDetails,
}: {
  theme: PluginTimelineItemProps["theme"];
  layout: PluginTimelineItemProps["layout"];
  icon: string;
  summary: ReactNode;
  hint?: string;
  warningText?: string;
  singleLine?: boolean;
  headerLabel: string;
  raw: string;
  defaultExpanded?: boolean;
  defaultShowRaw?: boolean;
  tone?: NoticeTone;
  rawShowLabel?: string;
  rawHideLabel?: string;
  renderDetails: () => ReactNode;
}) {
  const { t } = useTranslation(messages);
  const initialShowRaw = defaultShowRaw ?? defaultExpanded;
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [showRaw, setShowRaw] = useState(initialShowRaw);

  useEffect(() => {
    setExpanded(defaultExpanded);
    setShowRaw(initialShowRaw);
  }, [raw, defaultExpanded, initialShowRaw]);

  const { colors } = theme;
  const baseSize = theme.fontSize?.base ?? 13;
  const smallSize = theme.fontSize?.sm ?? 12;
  const codeSize = theme.fontSize?.code ?? 12;
  const monoFont = resolveMonoFont(layout?.platform);
  const rawToggleLabel = showRaw
    ? (rawHideLabel ?? t("noticeHideRaw"))
    : (rawShowLabel ?? t("noticeShowRaw"));
  const isDanger = tone === "danger";
  const isWarning = tone === "warning";
  const iconColor = isDanger
    ? colors.statusDanger
    : isWarning
      ? colors.statusWarning
      : colors.foregroundMuted;
  const borderColor = isDanger
    ? colors.statusDanger
    : isWarning
      ? colors.statusWarning
      : colors.border;

  return (
    <View style={[
      styles.container,
      (expanded || isDanger) && {
        borderColor,
        backgroundColor: colors.surface1,
      },
    ]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={headerLabel}
        accessibilityState={{ expanded }}
        aria-expanded={expanded}
        onPress={() => setExpanded((open) => !open)}
        style={({ pressed }) => [styles.header, pressed && styles.pressed]}
      >
        <View style={styles.iconSlot}>
          <View style={styles.iconNudge}>
            <Icon name={icon} size={12} color={iconColor} />
          </View>
        </View>
        <Text
          numberOfLines={singleLine ? 1 : undefined}
          style={[
            styles.summary,
            {
              fontSize: baseSize,
              lineHeight: Math.round(baseSize * 1.4),
              color: expanded || isDanger ? colors.foreground : colors.foregroundMuted,
            },
          ]}
        >
          {summary}
          {!!hint && <Text style={{ color: colors.foregroundMuted }}>{" · "}{hint}</Text>}
          {!!warningText && (
            <Text style={[styles.warningText, { color: colors.statusWarning }]}>
              {" · "}{warningText}
            </Text>
          )}
        </Text>
        <View style={styles.chevronSlot}>
          <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={14} color={colors.foregroundMuted} />
        </View>
      </Pressable>

      {expanded && (
        <View style={[styles.details, { borderTopColor: colors.border, backgroundColor: colors.surface0 }]}>
          {renderDetails()}

          <View style={styles.rawSection}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={rawToggleLabel}
              accessibilityState={{ expanded: showRaw }}
              aria-expanded={showRaw}
              onPress={() => setShowRaw((open) => !open)}
              style={({ pressed }) => [styles.rawToggle, pressed && styles.pressed]}
            >
              <Icon name={showRaw ? "ChevronDown" : "ChevronRight"} size={12} color={colors.foregroundMuted} />
              <Text style={[styles.rawToggleText, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                {rawToggleLabel}
              </Text>
            </Pressable>

            {showRaw && (
              <View style={[styles.rawBox, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                <Text
                  selectable
                  style={{
                    fontFamily: monoFont,
                    fontSize: codeSize,
                    lineHeight: Math.round(codeSize * 1.45),
                    color: colors.foreground,
                  }}
                >
                  {raw.trim()}
                </Text>
              </View>
            )}
          </View>
        </View>
      )}
    </View>
  );
}

type CompressionSkippedRange = NonNullable<CompressionNotice["skippedRanges"]>[number];
type CompressionSkippedReason = CompressionSkippedRange["reason"];

const skippedReasonKeys = {
  dead: "noticeSkippedReasonDead",
  overlap: "noticeSkippedReasonOverlap",
  consumed: "noticeSkippedReasonConsumed",
} as const satisfies Record<CompressionSkippedReason, string>;

function subtractSkippedRanges(
  ranges: readonly string[],
  skippedRanges: readonly CompressionSkippedRange[],
): string[] {
  if (skippedRanges.length === 0) return [...ranges];
  const skippedCounts = new Map<string, number>();
  for (const entry of skippedRanges) {
    skippedCounts.set(entry.range, (skippedCounts.get(entry.range) ?? 0) + 1);
  }
  const remaining: string[] = [];
  for (const range of ranges) {
    const count = skippedCounts.get(range) ?? 0;
    if (count > 0) {
      skippedCounts.set(range, count - 1);
    } else {
      remaining.push(range);
    }
  }
  return remaining;
}

function groupSkippedRanges(entries: readonly CompressionSkippedRange[]) {
  const groups: Array<{ reason: CompressionSkippedReason; entries: CompressionSkippedRange[] }> = [];
  const byReason = new Map<CompressionSkippedReason, CompressionSkippedRange[]>();
  for (const entry of entries) {
    let bucket = byReason.get(entry.reason);
    if (!bucket) {
      bucket = [];
      byReason.set(entry.reason, bucket);
      groups.push({ reason: entry.reason, entries: bucket });
    }
    bucket.push(entry);
  }
  return groups;
}

export function CompressionNoticeItem({ item, theme, layout }: PluginTimelineItemProps<CompressionNotice>) {
  const { data } = item;
  const { t, locale } = useTranslation(messages);
  const { colors } = theme;
  const smallSize = theme.fontSize?.sm ?? 12;
  const monoFont = resolveMonoFont(layout?.platform);
  const formatNumber = (n: number) => n.toLocaleString(locale);
  const listSeparator = locale.startsWith("zh") ? "、" : ", ";

  const skippedRanges = data.skippedRanges ?? [];
  const hasSkipped = skippedRanges.length > 0;
  const isCompactSkipped = Boolean(layout?.compact && hasSkipped);
  const remainingRanges = subtractSkippedRanges(data.ranges, skippedRanges);
  const skippedGroups = groupSkippedRanges(skippedRanges);
  const protectedGroups: NonNullable<CompressionNotice["protectedGroups"]> = (data.protectedGroups ?? []).filter(
    (g) => g.refs.length > 0 || Boolean(g.anchorRef) || Boolean(g.laterCount),
  );
  const compactSummary = t("noticeSummaryCompact", {
    count: data.blocks,
    blocks: formatNumber(data.blocks),
  });
  const savedSummary = t("noticeTokensSavedSummary", {
    count: data.tokens,
    tokens: formatNumber(data.tokens),
  });
  const fullSummary = `${compactSummary} · ${savedSummary}`;
  const summary = isCompactSkipped ? compactSummary : fullSummary;
  const skippedHint = hasSkipped
    ? t("noticeSkippedShort", {
      count: skippedRanges.length,
      countLabel: formatNumber(skippedRanges.length),
    })
    : "";
  const mediaHint = data.mediaCounts.length > 0 ? t("noticeMediaShort") : "";
  const [firstProtected] = protectedGroups;
  const protectedHint = !firstProtected
    ? ""
    : protectedGroups.length === 1 && firstProtected.refs.length > 0
      ? t(firstProtected.laterCount ? "noticeProtectedShortMore" : "noticeProtectedShort", {
        count: firstProtected.refs.length,
        countLabel: formatNumber(firstProtected.refs.length),
        laterLabel: formatNumber(firstProtected.laterCount ?? 0),
      })
      : t("noticeProtectedShortMulti", {
        count: protectedGroups.length,
        groups: formatNumber(protectedGroups.length),
      });
  const optionalHint = [skippedHint, mediaHint, protectedHint].filter(Boolean).join(" · ");
  const extraWarningHint = data.hasOtherWarnings ? t("noticeExtraWarnings") : "";
  const headerLabel = [fullSummary, skippedHint, mediaHint, protectedHint, extraWarningHint].filter(Boolean).join(" · ");

  const card = (
    <NoticeShell
      theme={theme}
      layout={layout}
      icon={data.hasOtherWarnings ? "AlertTriangle" : "Layers"}
      summary={summary}
      hint={layout?.compact ? skippedHint : optionalHint}
      warningText={extraWarningHint}
      headerLabel={headerLabel}
      raw={data.raw}
      defaultExpanded={data.hasOtherWarnings}
      tone={data.hasOtherWarnings ? "warning" : "neutral"}
      renderDetails={() => {
        const mediaNote = data.mediaCounts.length === 1
          ? t("noticeMediaSingle", {
            count: data.mediaCounts[0],
            countLabel: formatNumber(data.mediaCounts[0]),
          })
          : data.mediaCounts.length > 1
            ? t("noticeMediaMultiple", {
              counts: data.mediaCounts.map(formatNumber).join(listSeparator),
            })
            : "";

        return (
          <>
            {isCompactSkipped && (
              <View style={styles.metaRow}>
                <Text style={[styles.metaLabel, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                  {t("noticeTokensSavedLabel")}
                </Text>
                <Text
                  selectable
                  style={[styles.metaValue, { fontSize: smallSize, color: colors.foreground }]}
                >
                  {t("noticeTokensSavedValue", {
                    count: data.tokens,
                    tokens: formatNumber(data.tokens),
                  })}
                </Text>
              </View>
            )}

            {remainingRanges.length > 0 && (
              <View style={styles.metaRow}>
                <Text style={[styles.metaLabel, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                  {t(hasSkipped ? "noticeRemainingRanges" : "noticeRanges")}
                </Text>
                <View style={styles.rangeList}>
                  {remainingRanges.map((range, index) => (
                    <Text
                      key={`${range}-${index}`}
                      selectable
                      numberOfLines={1}
                      style={[
                        styles.rangeItem,
                        { fontFamily: monoFont, fontSize: smallSize, color: colors.foreground },
                      ]}
                    >
                      {range}
                    </Text>
                  ))}
                </View>
              </View>
            )}

            {skippedGroups.length > 0 && (
              <View style={styles.metaRow}>
                <Text style={[styles.metaLabel, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                  {t("noticeSkipped")}
                </Text>
                <View style={styles.skippedGroupList}>
                  {skippedGroups.map((group) => (
                    <View
                      key={group.reason}
                      style={[
                        styles.skippedGroup,
                        skippedGroups.length > 1 && [styles.protectedGroupStacked, { borderLeftColor: colors.border }],
                      ]}
                    >
                      {group.entries.map((entry, entryIndex) => (
                        <View key={`${entry.range}-${entryIndex}`} style={styles.skippedEntry}>
                          <Text
                            selectable
                            numberOfLines={1}
                            style={[
                              styles.rangeItem,
                              { fontFamily: monoFont, fontSize: smallSize, color: colors.foreground },
                            ]}
                          >
                            {entry.range}
                          </Text>
                          {entry.reason === "dead" && entry.refs.length > 0 && (
                            <Text style={[styles.note, { fontSize: smallSize, lineHeight: Math.round(smallSize * 1.4), color: colors.foregroundMuted }]}>
                              {t("noticeSkippedDeadRefs", { count: entry.refs.length })}{" "}
                              <Text
                                selectable
                                style={[styles.rangeItem, { fontFamily: monoFont, fontSize: smallSize, color: colors.foreground }]}
                              >
                                {entry.refs.join(listSeparator)}
                              </Text>
                            </Text>
                          )}
                        </View>
                      ))}
                      <Text
                        style={[
                          styles.note,
                          { fontSize: smallSize, lineHeight: Math.round(smallSize * 1.4), color: colors.foregroundMuted },
                        ]}
                      >
                        {t(skippedReasonKeys[group.reason])}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            )}

            {!!data.foldedAt && (
              <View style={styles.metaRow}>
                <Text style={[styles.metaLabel, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                  {t("noticeFoldedAt")}
                </Text>
                <Text
                  selectable
                  style={[styles.metaValue, { fontSize: smallSize, color: colors.foreground }]}
                >
                  {data.foldedAt}
                </Text>
              </View>
            )}

            {protectedGroups.length > 0 && (
              <View style={styles.metaRow}>
                <Text style={[styles.metaLabel, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                  {t("noticeProtected")}
                </Text>
                <View style={styles.protectedGroupList}>
                  {protectedGroups.map((group, groupIndex) => (
                    <View
                      key={`${group.refs.join(",")}-${group.anchorRef ?? ""}-${group.laterCount ?? ""}-${groupIndex}`}
                      style={[
                        styles.protectedGroup,
                        protectedGroups.length > 1 && [styles.protectedGroupStacked, { borderLeftColor: colors.border }],
                      ]}
                    >
                      {group.refs.map((ref, refIndex) => (
                        <Text
                          key={`${ref}-${refIndex}`}
                          selectable
                          numberOfLines={1}
                          style={[styles.rangeItem, { fontFamily: monoFont, fontSize: smallSize, color: colors.foreground }]}
                        >
                          {ref}
                        </Text>
                      ))}
                      {!!group.anchorRef && (
                        <Text style={[styles.note, { fontSize: smallSize, lineHeight: Math.round(smallSize * 1.4), color: colors.foregroundMuted }]}>
                          {t("noticeProtectedAnchor")}{" "}
                          <Text selectable style={[styles.rangeItem, { fontFamily: monoFont, fontSize: smallSize, color: colors.foreground }]}>
                            {group.anchorRef}
                          </Text>
                        </Text>
                      )}
                      {!!group.laterCount && (
                        <Text style={[styles.note, { fontSize: smallSize, lineHeight: Math.round(smallSize * 1.4), color: colors.foregroundMuted }]}>
                          {t("noticeProtectedLater", {
                            count: group.laterCount,
                            countLabel: formatNumber(group.laterCount),
                          })}
                        </Text>
                      )}
                    </View>
                  ))}
                </View>
              </View>
            )}

            {!!mediaNote && (
              <Text
                style={[
                  styles.note,
                  {
                    fontSize: smallSize,
                    lineHeight: Math.round(smallSize * 1.45),
                    color: colors.foregroundMuted,
                  },
                ]}
              >
                {mediaNote}
              </Text>
            )}

            {data.hasOtherWarnings && (
              <Text
                accessibilityRole="alert"
                style={[
                  styles.note,
                  styles.warningText,
                  {
                    fontSize: smallSize,
                    lineHeight: Math.round(smallSize * 1.45),
                    color: colors.statusWarning,
                  },
                ]}
              >
                {t("noticeOtherWarnings")}
              </Text>
            )}
          </>
        );
      }}
    />
  );
  if (!data.leadingMarkdown && !data.trailingMarkdown) return card;
  const renderMarkdown = (markdown: string) =>
    layout?.platform === "web"
      ? <View style={webMarkdownWrapStyle}><Markdown>{markdown}</Markdown></View>
      : <Markdown>{markdown}</Markdown>;
  return (
    <>
      {data.leadingMarkdown && renderMarkdown(data.leadingMarkdown)}
      {card}
      {data.trailingMarkdown && renderMarkdown(data.trailingMarkdown)}
    </>
  );
}

const sortKeys = {
  time: "statusSortTime",
  size: "statusSortSize",
  tool: "statusSortTool",
  age: "statusSortAge",
} as const;

const noteKeys = {
  aged: "statusNoteAged",
  newest: "statusNoteNewest",
  protected: "statusNoteProtected",
} as const;

const notFoldableKeys = {
  unresolvable: "statusRangesNotFoldableUnresolvable",
  "protected-zone": "statusRangesNotFoldableProtected",
  split: "statusRangesNotFoldableSplit",
  "nothing-new": "statusRangesNotFoldableNothing",
} as const;

export function StatusNoticeItem({ item, theme, layout }: PluginTimelineItemProps<StatusNotice>) {
  const { data } = item;
  const { t, locale } = useTranslation(messages);
  const { colors } = theme;
  const smallSize = theme.fontSize?.sm ?? 12;
  const detailLineHeight = Math.round(smallSize * 1.45);
  const monoFont = resolveMonoFont(layout?.platform);
  const formatNumber = (n: number) => n.toLocaleString(locale);
  const formatTool = (tool: string) =>
    tool === "text" ? t("statusToolText") : tool === "exec" ? t("statusToolExec") : tool;

  if ("kind" in data) {
    const totalRanges = data.ranges.length + data.moreRanges;
    const isEmpty = data.visible === 0 && data.unrefedCount === 0 && !data.summaryNodes;
    const wideSummary = isEmpty
      ? t("statusRangesEmptySummary")
      : data.visible > 0
        ? t("statusRangesSummary", {
          count: data.visible,
          visible: formatNumber(data.visible),
          tokens: data.tokens,
        })
        : t("statusRangesNoPlainSummary", { tokens: data.tokens });
    const compactSummary = isEmpty
      ? t("statusRangesEmptySummary")
      : data.visible > 0
        ? t("statusRangesSummaryCompact", {
          count: data.visible,
          visible: formatNumber(data.visible),
          tokens: data.tokens,
        })
        : data.unrefedCount > 0
          ? t("statusRangesProtectedCompact", {
            count: data.unrefedCount,
            countLabel: formatNumber(data.unrefedCount),
            tokens: data.tokens,
          })
          : t("statusRangesNoPlainSummary", { tokens: data.tokens });
    const rangesHint = totalRanges > 0
      ? t("statusRangesCountHint", { count: totalRanges, countLabel: formatNumber(totalRanges) })
      : "";
    const protectedHint = data.unrefedCount > 0
      ? t("statusRangesProtectedHint", { count: data.unrefedCount, countLabel: formatNumber(data.unrefedCount) })
      : "";
    const summaryNodesHint = data.summaryNodes
      ? t("statusRangesSummaryNodesHint", {
        count: data.summaryNodes.total,
        countLabel: formatNumber(data.summaryNodes.total),
      })
      : "";
    const fullHint = [rangesHint, protectedHint, summaryNodesHint].filter(Boolean).join(" · ");
    const headerLabel = [wideSummary, fullHint].filter(Boolean).join(" · ");
    const detailTextStyle = { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground };
    const mutedTextStyle = { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted };
    const monoTextStyle = { ...detailTextStyle, fontFamily: monoFont };

    return (
      <NoticeShell
        key={`ranges:${data.raw}`}
        theme={theme}
        layout={layout}
        icon="List"
        singleLine
        summary={layout?.compact ? compactSummary : wideSummary}
        hint={layout?.compact ? "" : fullHint}
        headerLabel={headerLabel}
        raw={data.raw}
        renderDetails={() => {
          const metaParts = [
            data.sort ? t(sortKeys[data.sort]) : "",
            data.visible > 0
              ? t("statusRangesVisibleMeta", { count: data.visible, countLabel: formatNumber(data.visible) })
              : "",
            data.unrefedCount > 0
              ? t("statusRangesProtectedMeta", {
                count: data.unrefedCount,
                countLabel: formatNumber(data.unrefedCount),
              })
              : "",
          ].filter(Boolean);

          const compress = data.unrefed?.compress;
          const compressDetail = !compress
            ? ""
            : compress.newest === undefined || compress.aged === undefined
              ? t("statusUnrefedCompressPinned")
              : compress.aged === 0
                ? t("statusUnrefedCompressAllWorking")
                : compress.newest > 0
                  ? t("statusUnrefedCompressMixed", {
                    count: compress.aged,
                    newestLabel: formatNumber(compress.newest),
                    agedLabel: formatNumber(compress.aged),
                  })
                  : t("statusUnrefedCompressAgedOnly", {
                    count: compress.aged,
                    agedLabel: formatNumber(compress.aged),
                  });

          return (
            <>
              {metaParts.length > 0 && (
                <Text style={[styles.note, styles.tabular, mutedTextStyle]}>
                  {metaParts.join(" · ")}
                </Text>
              )}

              {isEmpty ? (
                <Text style={[styles.note, mutedTextStyle]}>{t("statusRangesEmptyNote")}</Text>
              ) : data.visible === 0 ? (
                <Text style={[styles.note, mutedTextStyle]}>{t("statusRangesNoPlainNote")}</Text>
              ) : (
                <View style={styles.statusSection}>
                  <View style={styles.statusSectionHeader}>
                    <Text style={[styles.statusSectionHeading, mutedTextStyle]}>
                      {t("statusRangesSectionTitle")}
                    </Text>
                    <Text style={[styles.tabular, mutedTextStyle]}>
                      {data.moreRanges > 0
                        ? t("statusRangesShown", {
                          shown: formatNumber(data.ranges.length),
                          total: formatNumber(totalRanges),
                        })
                        : t("statusRangesTotal", {
                          count: totalRanges,
                          countLabel: formatNumber(totalRanges),
                        })}
                    </Text>
                  </View>

                  <View style={styles.statusList}>
                    {data.ranges.map((row, index) => (
                      <View
                        key={`${row.range}-${index}`}
                        style={[
                          styles.statusListItem,
                          index > 0 && [styles.statusItemDivider, { borderTopColor: colors.border }],
                        ]}
                      >
                        <View style={styles.statusItemHeader}>
                          <Text selectable style={[styles.emphasis, styles.tabular, monoTextStyle]}>
                            {row.range}
                          </Text>
                          <Text selectable style={[styles.tabular, detailTextStyle]}>
                            {row.tokens}
                          </Text>
                          <Text style={[styles.tabular, mutedTextStyle]}>
                            {t("activityBlockMsgs", {
                              count: row.count,
                              countLabel: formatNumber(row.count),
                            })}
                          </Text>
                        </View>
                        <Text style={[styles.note, styles.tabular, mutedTextStyle]}>
                          {formatTool(row.tool)}
                          {row.avgTokens !== undefined
                            ? ` · ${t("statusRangesAvgTokens", { avg: formatNumber(row.avgTokens) })}`
                            : ""}
                          {row.notFoldable && (
                            <Text style={[styles.warningText, { color: colors.statusWarning }]}>
                              {` · ${t(notFoldableKeys[row.notFoldable])}`}
                            </Text>
                          )}
                        </Text>
                      </View>
                    ))}
                  </View>

                  {data.moreRanges > 0 && (
                    <Text style={[styles.note, styles.tabular, mutedTextStyle]}>
                      {t("statusRangesMore", {
                        count: data.moreRanges,
                        countLabel: formatNumber(data.moreRanges),
                      })}
                    </Text>
                  )}
                </View>
              )}

              {data.summaryNodes && (
                <View style={[styles.statusSection, styles.statusDivider, { borderTopColor: colors.border }]}>
                  <View style={styles.statusSectionHeader}>
                    <Text style={[styles.statusSectionHeading, mutedTextStyle]}>
                      {t("statusSummaryNodesTitle")}
                    </Text>
                    <Text style={[styles.tabular, mutedTextStyle]}>
                      {t("statusSummaryNodesMeta", {
                        count: data.summaryNodes.total,
                        countLabel: formatNumber(data.summaryNodes.total),
                        tokens: data.summaryNodes.tokens,
                      })}
                    </Text>
                  </View>
                  <Text style={[styles.note, mutedTextStyle]}>{t("statusSummaryNodesNote")}</Text>
                  <View style={styles.rangeList}>
                    {data.summaryNodes.nodes.map((node, index) => (
                      <Text
                        key={`${node.id}-${index}`}
                        selectable
                        style={[styles.rangeItem, monoTextStyle]}
                      >
                        {node.tier ? `${node.id} (${node.tier}) ${node.tokens}` : `${node.id} ${node.tokens}`}
                      </Text>
                    ))}
                  </View>
                  {data.summaryNodes.moreNodes > 0 && (
                    <Text style={[styles.note, styles.tabular, mutedTextStyle]}>
                      {t("statusSummaryNodesMore", {
                        count: data.summaryNodes.moreNodes,
                        countLabel: formatNumber(data.summaryNodes.moreNodes),
                      })}
                    </Text>
                  )}
                  {data.summaryNodes.actionable && (
                    <Text style={[styles.note, detailTextStyle]}>
                      {t(data.summaryNodes.actionable === "condense"
                        ? "statusSummaryNodesCondenseReady"
                        : "statusSummaryNodesDistillReady")}
                    </Text>
                  )}
                </View>
              )}

              {data.unrefed && (
                <View style={[styles.statusSection, styles.statusDivider, { borderTopColor: colors.border }]}>
                  <View style={[styles.statusCallout, { borderLeftColor: colors.border }]}>
                    <View style={styles.statusSectionHeader}>
                      <Text style={[styles.statusSectionHeading, detailTextStyle]}>
                        {t("statusUnrefedTitle")}
                      </Text>
                      <Text style={[styles.tabular, mutedTextStyle]}>
                        {t("statusUnrefedMeta", {
                          count: data.unrefed.count,
                          countLabel: formatNumber(data.unrefed.count),
                          tokens: data.unrefed.tokens,
                        })}
                      </Text>
                    </View>
                    <Text style={[styles.note, mutedTextStyle]}>{t("statusUnrefedNote")}</Text>

                    {compress && (
                      <View style={styles.statusListItem}>
                        <Text style={[styles.note, styles.tabular, detailTextStyle]}>
                          {t("statusUnrefedCompressTitle", {
                            count: compress.exchanges,
                            countLabel: formatNumber(compress.exchanges),
                            tokens: compress.tokens,
                          })}
                        </Text>
                        <Text style={[styles.note, styles.tabular, mutedTextStyle]}>
                          {compressDetail}
                        </Text>
                      </View>
                    )}

                    {data.unrefed.other && (
                      <View style={styles.statusListItem}>
                        <Text style={[styles.note, styles.tabular, detailTextStyle]}>
                          {t("statusUnrefedOtherTitle", {
                            count: data.unrefed.other.count,
                            countLabel: formatNumber(data.unrefed.other.count),
                            tokens: data.unrefed.other.tokens,
                          })}
                        </Text>
                        <Text style={[styles.note, mutedTextStyle]}>
                          {t("statusUnrefedOtherDetail")}
                        </Text>
                      </View>
                    )}
                  </View>
                </View>
              )}
            </>
          );
        }}
      />
    );
  }

  const summary = t("statusSummary", {
    count: data.total,
    total: formatNumber(data.total),
    tokens: data.tokens,
  });
  const compactSummary = t("statusSummaryCompact", {
    total: formatNumber(data.total),
    tokens: data.tokens,
  });
  const filterTool = data.toolFilter ? formatTool(data.toolFilter) : "";
  const filterHint = data.toolFilter
    ? t("statusFilterShort", { tool: filterTool, percent: data.percent })
    : "";
  const headerLabel = [summary, filterHint].filter(Boolean).join(" · ");

  return (
    <NoticeShell
      key={`messages:${data.raw}`}
      theme={theme}
      layout={layout}
      icon="List"
      singleLine
      summary={layout?.compact ? compactSummary : summary}
      hint={layout?.compact ? "" : filterHint}
      headerLabel={headerLabel}
      raw={data.raw}
      renderDetails={() => {
        const metaParts = [
          t(sortKeys[data.sort]),
          t("statusShown", { shown: formatNumber(data.rows.length), total: formatNumber(data.total) }),
          data.toolFilter ? t("statusFilterDetail", { tool: filterTool, percent: data.percent }) : "",
        ].filter(Boolean);

        return (
          <>
            <Text
              style={[
                styles.note,
                styles.tabular,
                { fontSize: smallSize, lineHeight: Math.round(smallSize * 1.4), color: colors.foregroundMuted },
              ]}
            >
              {metaParts.join(" · ")}
            </Text>

            <View style={styles.table}>
              <View style={[styles.tableRow, styles.tableHeader, { borderBottomColor: colors.border }]}>
                <Text style={[styles.colRef, styles.tableHeaderText, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                  {t("statusColRef")}
                </Text>
                <Text style={[styles.colType, styles.tableHeaderText, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                  {t("statusColType")}
                </Text>
                <Text style={[styles.colTokens, styles.tableHeaderText, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                  {t("statusColTokens")}
                </Text>
              </View>

              {data.rows.map((row, index) => {
                const isUnrefed = row.ref === "(unrefed)";
                const refLabel = isUnrefed ? t("statusUnrefed") : row.ref;
                const toolLabel = formatTool(row.tool);
                const noteLabel = row.note ? t(noteKeys[row.note]) : "";
                return (
                  <View key={`${row.ref}-${index}`} style={styles.tableRow}>
                    <Text
                      selectable={!isUnrefed}
                      style={[
                        styles.colRef,
                        styles.tabular,
                        !isUnrefed && { fontFamily: monoFont },
                        {
                          fontSize: smallSize,
                          lineHeight: Math.round(smallSize * 1.4),
                          color: isUnrefed ? colors.foregroundMuted : colors.foreground,
                        },
                      ]}
                    >
                      {refLabel}
                    </Text>
                    <Text
                      style={[
                        styles.colType,
                        {
                          fontSize: smallSize,
                          lineHeight: Math.round(smallSize * 1.4),
                          color: colors.foreground,
                        },
                      ]}
                    >
                      {toolLabel}
                      {!!noteLabel && (
                        <Text style={{ color: colors.foregroundMuted }}>{" · "}{noteLabel}</Text>
                      )}
                    </Text>
                    <Text
                      style={[
                        styles.colTokens,
                        styles.tabular,
                        {
                          fontSize: smallSize,
                          lineHeight: Math.round(smallSize * 1.4),
                          color: colors.foreground,
                        },
                      ]}
                    >
                      {row.tokens}
                    </Text>
                  </View>
                );
              })}
            </View>
          </>
        );
      }}
    />
  );
}

export function SignatureNoticeItem({ item, theme, layout }: PluginTimelineItemProps<SignatureNotice>) {
  const { data } = item;
  const { t, locale } = useTranslation(messages);
  const { colors } = theme;
  const smallSize = theme.fontSize?.sm ?? 12;
  const monoFont = resolveMonoFont(layout?.platform);

  if ("kind" in data) {
    return (
      <NoticeShell
        key={`signed-batch-split:${data.raw}`}
        theme={theme}
        layout={layout}
        icon="AlertTriangle"
        singleLine
        summary={
          <>
            <Text style={[styles.emphasis, { color: colors.statusDanger }]}>{t("signatureBlockedBadge")}</Text>
            {" · "}
            {t("signatureBlockedShortReason")}
          </>
        }
        headerLabel={t("signatureBlockedHeaderLabel")}
        raw={data.raw}
        defaultExpanded={false}
        defaultShowRaw={false}
        tone="danger"
        rawShowLabel={t("signatureShowRaw")}
        rawHideLabel={t("signatureHideRaw")}
        renderDetails={() => (
          <Text
            accessibilityRole="alert"
            style={[styles.note, { fontSize: smallSize, lineHeight: Math.round(smallSize * 1.45), color: colors.foreground }]}
          >
            {t("signatureBlockedExplanation")}
          </Text>
        )}
      />
    );
  }

  return (
    <NoticeShell
      key={`upstream:${data.raw}`}
      theme={theme}
      layout={layout}
      icon="AlertTriangle"
      summary={
        <>
          <Text style={[styles.emphasis, { color: colors.statusDanger }]}>{t("signatureBadge")}</Text>
          {" · "}
          {t("signatureShortReason")}
        </>
      }
      headerLabel={t("signatureHeaderLabel", { tool: data.tool })}
      raw={data.raw}
      defaultExpanded
      defaultShowRaw={false}
      tone="danger"
      rawShowLabel={t("signatureShowRaw")}
      rawHideLabel={t("signatureHideRaw")}
      renderDetails={() => (
        <>
          <Text
            accessibilityRole="alert"
            style={[styles.note, { fontSize: smallSize, lineHeight: Math.round(smallSize * 1.45), color: colors.foreground }]}
          >
            {t("signatureExplanation")}
          </Text>

          <View style={styles.metaRow}>
            <Text style={[styles.metaLabel, { fontSize: smallSize, color: colors.foregroundMuted }]}>
              {t("signatureToolLabel")}
            </Text>
            <View style={styles.protectedGroup}>
              <Text
                selectable
                style={[styles.metaValue, styles.emphasis, { fontFamily: monoFont, fontSize: smallSize, color: colors.foreground }]}
              >
                {data.tool}
              </Text>
              <Text style={[styles.note, styles.tabular, { fontSize: smallSize, color: colors.foregroundMuted }]}>
                {t("signaturePosition", { position: data.position.toLocaleString(locale) })}
              </Text>
            </View>
          </View>
        </>
      )}
    />
  );
}

const styles = StyleSheet.create({
  // Match Paseo native ExpandableBadge geometry (icon center 6.5px, text start 22px, row height 32px)
  // while keeping symmetric bleed inside host stream padding (20px mobile / 24px desktop).
  container: {
    alignSelf: "stretch",
    minWidth: 0,
    marginHorizontal: -13,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "transparent",
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  pressed: {
    opacity: 0.72,
  },
  iconSlot: {
    width: 22,
    height: 22,
    marginRight: 4,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  iconNudge: {
    marginLeft: -1,
  },
  summary: {
    flex: 1,
    minWidth: 0,
    fontWeight: "400",
    fontVariant: ["tabular-nums"],
  },
  warningText: {
    fontWeight: "500",
  },
  emphasis: {
    fontWeight: "600",
  },
  chevronSlot: {
    marginLeft: 6,
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  details: {
    borderTopWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 6,
  },
  metaRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    gap: 6,
  },
  metaLabel: {
    flexShrink: 0,
  },
  metaValue: {
    flexShrink: 1,
    minWidth: 0,
    fontVariant: ["tabular-nums"],
  },
  rangeList: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    flexWrap: "wrap",
    columnGap: 8,
    rowGap: 2,
  },
  rangeItem: {
    flexShrink: 0,
    fontVariant: ["tabular-nums"],
  },
  protectedGroupList: {
    flex: 1,
    minWidth: 0,
    gap: 4,
  },
  protectedGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: 8,
    rowGap: 2,
  },
  protectedGroupStacked: {
    borderLeftWidth: 2,
    paddingLeft: 6,
  },
  skippedGroupList: {
    flex: 1,
    minWidth: 0,
    gap: 6,
  },
  skippedGroup: {
    gap: 3,
  },
  skippedEntry: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: 8,
    rowGap: 2,
  },
  note: {
    flexShrink: 1,
    minWidth: 0,
  },
  tabular: {
    fontVariant: ["tabular-nums"],
  },
  table: {
    width: "100%",
    maxWidth: 430,
    gap: 3,
  },
  tableRow: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 8,
    paddingVertical: 1,
  },
  tableHeader: {
    borderBottomWidth: 1,
    paddingBottom: 4,
    marginBottom: 2,
  },
  tableHeaderText: {
    fontWeight: "500",
  },
  colRef: {
    width: 78,
    flexShrink: 0,
  },
  colType: {
    flex: 1,
    minWidth: 0,
  },
  colTokens: {
    minWidth: 52,
    flexShrink: 0,
    textAlign: "right",
  },
  statusSection: {
    gap: 5,
    minWidth: 0,
  },
  statusDivider: {
    borderTopWidth: 1,
    paddingTop: 6,
  },
  statusSectionHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: 8,
    rowGap: 2,
  },
  statusSectionHeading: {
    fontWeight: "500",
  },
  statusList: {
    gap: 5,
    minWidth: 0,
  },
  statusListItem: {
    gap: 2,
    minWidth: 0,
  },
  statusItemDivider: {
    borderTopWidth: 1,
    paddingTop: 5,
  },
  statusItemHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 6,
    rowGap: 2,
  },
  statusCallout: {
    borderLeftWidth: 2,
    paddingLeft: 8,
    gap: 4,
    minWidth: 0,
  },
  rawSection: {
    gap: 6,
    paddingTop: 2,
  },
  rawToggle: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-start",
    gap: 4,
    paddingVertical: 2,
  },
  rawToggleText: {
    fontWeight: "500",
  },
  rawBox: {
    borderWidth: 1,
    borderRadius: 6,
    padding: 8,
  },
});

const webMarkdownWrapStyle = {
  minWidth: 0,
  maxWidth: "100%",
  overflowWrap: "anywhere",
} as const;

export { styles as noticeStyles };
