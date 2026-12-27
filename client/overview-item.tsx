import { useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, View, type TextStyle } from "react-native";
import { useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { messages } from "./messages.ts";
import { NoticeShell, noticeStyles, resolveMonoFont } from "./notice.tsx";
import type { OverviewNotice } from "./overview-notice.ts";

const DEFAULT_LIST_LIMIT = 4;

const clampPercent = (value: number) => Math.max(0, Math.min(100, value));
const shortHost = (surface?: string) =>
  surface ? /(?:^|\| )host=([\w.-]+(?: \d+\.\d+\.\d+(?:[-+][\w.-]+)?)?)/.exec(surface)?.[1] ?? "" : "";
const utcTime = (iso: string) => iso.replace("T", " ").replace("Z", " UTC");

function MetaLine({
  label,
  value,
  labelStyle,
  valueStyle,
  selectable = false,
}: {
  label: string;
  value: ReactNode;
  labelStyle: TextStyle;
  valueStyle: TextStyle | TextStyle[];
  selectable?: boolean;
}) {
  return (
    <View style={noticeStyles.metaRow}>
      <Text style={[noticeStyles.metaLabel, labelStyle]}>{label}</Text>
      <Text selectable={selectable} style={[noticeStyles.metaValue, styles.wrapText, valueStyle]}>{value}</Text>
    </View>
  );
}

function ListMoreToggle({
  expanded,
  label,
  color,
  fontSize,
  onPress,
}: {
  expanded: boolean;
  label: string;
  color: string;
  fontSize: number;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded }}
      aria-expanded={expanded}
      onPress={onPress}
      style={({ pressed }) => [styles.moreToggle, pressed && styles.pressed]}
    >
      <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={12} color={color} />
      <Text style={[styles.moreToggleText, { fontSize, color }]}>{label}</Text>
    </Pressable>
  );
}

function OverviewDetails({
  data,
  theme,
  layout,
}: {
  data: OverviewNotice;
  theme: PluginTimelineItemProps["theme"];
  layout: PluginTimelineItemProps["layout"];
}) {
  const { t, locale } = useTranslation(messages);
  const { colors } = theme;
  const smallSize = theme.fontSize?.sm ?? 12;
  const detailLineHeight = Math.round(smallSize * 1.45);
  const badgeSize = Math.max(10, smallSize - 1);
  const monoFont = resolveMonoFont(layout?.platform);
  const formatNumber = (n: number) => n.toLocaleString(locale);
  const formatRate = (rate: string) => rate.endsWith("K") ? rate : Number(rate).toLocaleString(locale, { maximumFractionDigits: 1 });
  const formatMessages = (count: number) => t("activityBlockMsgs", { count, countLabel: formatNumber(count) });
  const historyTokens = (tokens: string) => t("overviewTokens", { count: Number(tokens) || 0, tokens });
  const formatTool = (tool: string) => (tool === "exec" ? t("overviewToolExec") : tool);
  const formatDuration = (duration: string) => {
    const minutes = /^(\d+)m$/.exec(duration);
    if (minutes) return t("overviewDurationMinutes", { value: formatNumber(Number(minutes[1])) });
    const hours = /^(\d+(?:\.\d)?)h$/.exec(duration);
    if (hours) return t("overviewDurationHours", { value: hours[1] });
    return duration;
  };

  const [showAllBlocks, setShowAllBlocks] = useState(false);
  const [showAllRanges, setShowAllRanges] = useState(false);

  const textStyle: TextStyle = { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground };
  const mutedStyle: TextStyle = { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted };
  const monoTextStyle: TextStyle = { ...textStyle, fontFamily: monoFont };
  const dividerStyle = [styles.divider, { borderTopColor: colors.border }];
  const warningStyle = [styles.note, styles.section, { borderLeftColor: colors.statusWarning }];
  const noteStyle = [noticeStyles.note, styles.wrapText, textStyle];

  const segments = [
    { key: "tool", label: t("overviewBreakdownTool"), tokens: data.tool.tokens, percent: clampPercent(data.tool.percent), color: colors.accent },
    { key: "text", label: t("overviewBreakdownText"), tokens: data.text.tokens, percent: clampPercent(data.text.percent), color: colors.statusWarning },
    { key: "summaries", label: t("overviewBreakdownSummaries"), tokens: data.summaries.tokens, percent: clampPercent(data.summaries.percent), color: colors.foregroundMuted },
  ] as const;
  const barTotal = segments.reduce((sum, entry) => sum + entry.percent, 0);
  const topTools = data.top.filter((entry) => entry.name !== "text");

  const visibleBlocks = showAllBlocks ? data.blocks.rows : data.blocks.rows.slice(0, DEFAULT_LIST_LIMIT);
  const hiddenBlocks = Math.max(0, data.blocks.rows.length - DEFAULT_LIST_LIMIT);
  const hasBlocks = data.blocks.total > 0 || data.blocks.rows.length > 0;
  const singleBlock = data.blocks.total === 1 && data.blocks.rows.length === 1;

  const rangeRows = data.ranges?.rows ?? [];
  const includesProtected = rangeRows.some(row => "protectedTokens" in row);
  const visibleRanges = showAllRanges ? rangeRows : rangeRows.slice(0, DEFAULT_LIST_LIMIT);
  const hiddenRanges = Math.max(0, rangeRows.length - DEFAULT_LIST_LIMIT);
  const hasRanges = Boolean(data.ranges && (data.ranges.total > 0 || rangeRows.length > 0));

  const processParts: string[] = [];
  if (data.analysis) {
    const { commits, tokens, injects, duration } = data.analysis;
    if (commits !== undefined) {
      processParts.push(t(tokens ? "overviewAnalysisCommitsTokens" : "overviewAnalysisCommits", {
        count: commits, countLabel: formatNumber(commits), tokens: tokens ?? "",
      }));
    } else if (tokens) {
      processParts.push(t("overviewAnalysisTokensOnly", { tokens }));
    }
    if (injects !== undefined) {
      processParts.push(t(duration ? "overviewAnalysisInjectsDuration" : "overviewAnalysisInjects", {
        count: injects, countLabel: formatNumber(injects), duration: duration ? formatDuration(duration) : "",
      }));
    }
  }
  const { startedHeavy, usage, underHarvest, distillation } = data.analysis ?? {};
  const diagnoses: string[] = [];
  if (data.retired) {
    diagnoses.push(t("overviewRetired", {
      count: data.retired.total, countLabel: formatNumber(data.retired.total), tokens: data.retired.summary,
    }));
  }
  if (data.protectedMass) {
    diagnoses.push(t("overviewProtectedMass", {
      tokens: data.protectedMass.total, hard: formatNumber(data.protectedMass.hard), zone: formatNumber(data.protectedMass.zone),
    }));
  }
  if (data.keepalive) {
    const { pings, lastHitMinutes } = data.keepalive;
    const last = lastHitMinutes === undefined ? "" : " · " + t("overviewKeepaliveHit", { minutes: formatNumber(lastHitMinutes) });
    diagnoses.push(t("overviewKeepalive", { pings: formatNumber(pings) }) + last);
  }
  if (data.store) {
    const { items, hits, calls, delivered, dropped, rangeRestores } = data.store;
    diagnoses.push([
      t("overviewStore", { items: formatNumber(items), hits: formatNumber(hits), calls: formatNumber(calls) }),
      delivered && t("overviewDelivered", { value: formatNumber(delivered) }),
      dropped && t("overviewDropped", { value: formatNumber(dropped) }),
      rangeRestores && t("overviewRangeRestores", { value: formatNumber(rangeRestores) }),
    ].filter(Boolean).join(" · "));
  }
  if (data.blockSpans) diagnoses.push(t("overviewBlockSpans", { count: data.blockSpans, countLabel: formatNumber(data.blockSpans) }));
  if (startedHeavy) {
    diagnoses.push(t("overviewStartedHeavy") + " · " + t("overviewFirstRequest", {
      tokens: startedHeavy.tokens, messages: formatMessages(startedHeavy.messages), size: startedHeavy.size,
    }));
  }
  if (usage) {
    const trends = { climbing: "overviewUsageClimbing", falling: "overviewUsageFalling", plateau: "overviewUsagePlateau" } as const;
    diagnoses.push(t("overviewUsageRates", {
      trend: t(trends[usage.trend]), inflow: formatRate(usage.inflow), drain: formatRate(usage.drain),
    }));
  }
  if (underHarvest) {
    diagnoses.push(t("overviewUnderHarvest", {
      under: underHarvest.under, total: underHarvest.total, percent: underHarvest.worstPercent, time: underHarvest.at,
    }));
  }
  if (distillation) {
    diagnoses.push(t(distillation.ready ? "overviewDistillReady" : "overviewDistillWaiting", {
      pool: distillation.pool, threshold: distillation.threshold,
    }));
  }
  if (data.retrievalQuality) {
    const { total, precise, percent } = data.retrievalQuality;
    const restores = t("overviewWholeBlockRestores", { count: total, countLabel: formatNumber(total) });
    diagnoses.push(precise !== undefined && percent !== undefined
      ? restores + " · " + t("overviewPrecisePath", { precise: formatNumber(precise), percent })
      : restores);
  }
  const hasActiveNudge = data.nudge === "active";
  const hasProcess = processParts.length > 0 || hasActiveNudge;
  const archive = data.archive && data.archive.total > 0 ? data.archive : undefined;
  const conflicts = data.conflicts && data.conflicts.total > 0 ? data.conflicts : undefined;
  const hostVersion = shortHost(data.surface);
  const traffic = data.unrecognizedPaths;
  const native = data.nativeCompaction;
  const dead = data.deadRefs;
  const history = data.uncoveredHistory;
  const hiddenRuns = history ? history.runs - history.rows.length : 0;

  return (
    <>
      {data.cacheRoutingBlocked && (
        <View style={warningStyle}>
          <Text style={[noteStyle, noticeStyles.emphasis]}>{t("overviewCacheRoutingBlocked")}</Text>
          <Text style={noteStyle}>{t("overviewCacheRoutingNote", {
            count: data.cacheRoutingBlocked.destinations, countLabel: formatNumber(data.cacheRoutingBlocked.destinations),
          })}</Text>
        </View>
      )}
      {data.pressure && (
        <View style={warningStyle}>
          <Text style={noteStyle}>
            {t(pressureNotes[data.pressure])}
          </Text>
        </View>
      )}
      {data.forkSkipped && (
        <View style={warningStyle}>
          <Text style={noteStyle}>{t("overviewForkNote", { countLabel: formatNumber(data.forkSkipped) })}</Text>
        </View>
      )}
      {archive && (
        <View style={warningStyle}>
          <Text style={[noteStyle, noticeStyles.emphasis, noticeStyles.tabular]}>
            {t("overviewArchive")} · {t("overviewArchiveBlocks", {
              count: archive.total, countLabel: formatNumber(archive.total),
            })}
          </Text>
          <Text style={noteStyle}>
            {data.blocks.total > 0
              ? t("overviewArchiveNote", {
                count: archive.total,
                active: t("overviewArchiveActiveBlocks", {
                  count: data.blocks.total, countLabel: formatNumber(data.blocks.total),
                }),
              })
              : t("overviewArchiveNoteNoActive", { count: archive.total })}
          </Text>
        </View>
      )}
      {conflicts && (
        <View style={warningStyle}>
          <Text style={[noteStyle, noticeStyles.emphasis, noticeStyles.tabular]}>
            {t("overviewConflicts")} · {t("overviewConflictsCount", {
              count: conflicts.total, countLabel: formatNumber(conflicts.total),
            })}
          </Text>
          <Text style={[noticeStyles.tabular, styles.wrapText, mutedStyle]}>
            {t("overviewConflictsBreakdown", {
              active: formatNumber(conflicts.active),
              historical: formatNumber(conflicts.historical),
              reaped: t("overviewConflictsReaped", {
                count: conflicts.reaped, countLabel: formatNumber(conflicts.reaped),
              }),
            })}
          </Text>
          <Text style={noteStyle}>{t("overviewConflictsNote")}</Text>
          <Text style={[noteStyle, noticeStyles.emphasis]}>{t("overviewConflictsAdvice")}</Text>
        </View>
      )}
      {data.unknownRefs && (
        <View style={warningStyle}>
          <Text style={noteStyle}>{t("overviewUnknownRefsNote")}</Text>
          <Text style={[noteStyle, noticeStyles.emphasis]}>{t("unknownRefsAdvice")}</Text>
        </View>
      )}
      {(native || dead) && (
        <View style={warningStyle}>
          {native && (
            <>
              <Text style={[noteStyle, noticeStyles.emphasis]}>
                {t("overviewNativeCompaction")} · {native.lane === "unknown lane" ? t("overviewUnknownClient") : native.lane}
              </Text>
              <Text style={[noticeStyles.tabular, styles.wrapText, mutedStyle]}>{utcTime(native.at)}</Text>
              <Text style={noteStyle}>
                {native.pendingRebase ? t("overviewNativePending") : t("overviewRefsExpired", {
                  sync: native.rebasedAt ? t("overviewNativeSyncedAt", { time: utcTime(native.rebasedAt) }) : t("overviewNativeSynced"),
                })}
              </Text>
            </>
          )}
          {dead && (
            <>
              <Text style={noteStyle}>{t("overviewDeadNote", { count: dead.total, countLabel: formatNumber(dead.total) })}</Text>
              <Text style={[styles.wrapText, monoTextStyle]}>
                {dead.spans.join(", ")}
                {dead.more > 0 && ` · ${t("overviewMoreSpans", { count: dead.more, countLabel: formatNumber(dead.more) })}`}
              </Text>
            </>
          )}
          <Text style={[noteStyle, noticeStyles.emphasis]}>{t("overviewLiveRefs")}</Text>
        </View>
      )}
      {history && (
        <View style={warningStyle}>
          <Text style={[noteStyle, noticeStyles.emphasis]}>
            {t("overviewUncoveredHistory")} · {formatMessages(history.messages)} · {t("overviewUncoveredRuns", {
              count: history.runs, countLabel: formatNumber(history.runs),
            })} · {historyTokens(history.tokens)}
          </Text>
          <Text style={noteStyle}>{t("overviewUncoveredNote")}</Text>
          {history.rows.map(row => (
            <Text key={row.refs} style={[styles.wrapText, noticeStyles.tabular, mutedStyle]}>
              {row.refs} · {formatMessages(row.count)} · {historyTokens(row.tokens)}
            </Text>
          ))}
          {hiddenRuns > 0 && (
            <Text style={mutedStyle}>{t("overviewMoreRuns", { count: hiddenRuns, countLabel: formatNumber(hiddenRuns) })}</Text>
          )}
        </View>
      )}
      {data.undecryptedTunnels && (
        <View style={warningStyle}>
          <Text style={noteStyle}>{t("overviewTunnelNote", { countLabel: formatNumber(data.undecryptedTunnels) })}</Text>
        </View>
      )}
      {traffic && (
        <View style={[styles.note, { borderLeftColor: colors.statusWarning }]}>
          <Text style={[noticeStyles.note, styles.wrapText, textStyle]}>
            {t("overviewPathsNote", {
              requests: t("overviewRequests", { count: traffic.requests, countLabel: formatNumber(traffic.requests) }),
              paths: t("overviewPaths", { count: traffic.paths, countLabel: formatNumber(traffic.paths) }),
            })}
          </Text>
        </View>
      )}
      {data.billed && (
        <View style={styles.section}>
          <MetaLine
            label={t(data.billed.bounded ? "overviewBoundedLabel" : "overviewBilledLabel")}
            labelStyle={mutedStyle}
            valueStyle={[noticeStyles.emphasis, noticeStyles.tabular, textStyle]}
            selectable
            value={
              <>
                {t("overviewTokens", { count: data.billed.input, tokens: formatNumber(data.billed.input) })}
                {data.billed.ageMinutes !== undefined && (
                  <Text style={{ fontWeight: "400", color: colors.foregroundMuted }}>
                    {` · ${t("overviewMeasuredAgo", { minutes: formatNumber(data.billed.ageMinutes) })}`}
                  </Text>
                )}
              </>
            }
          />
          {data.billed.estimated !== undefined && (
            <MetaLine
              label={t("overviewEstimatedLabel")}
              labelStyle={mutedStyle}
              valueStyle={[noticeStyles.tabular, textStyle]}
              selectable
              value={t("overviewTokens", { count: data.billed.estimated, tokens: formatNumber(data.billed.estimated) })}
            />
          )}
          {data.billed.estimateLow && (
            <Text style={noteStyle}>
              {t(data.billed.bounded ? "overviewEstimateLowBounded" : "overviewEstimateLow")}
            </Text>
          )}
        </View>
      )}

      <View style={[styles.section, data.billed && dividerStyle]}>
        <Text style={[styles.sectionHeading, mutedStyle]}>{t("overviewBreakdownTitle")}</Text>

        <View accessible={false} style={[styles.barTrack, { backgroundColor: colors.surface2 }]}>
          {barTotal > 0 && segments.map((seg) => (
            seg.percent > 0 ? <View key={seg.key} style={[styles.barSegment, { flex: seg.percent, backgroundColor: seg.color }]} /> : null
          ))}
        </View>

        <View style={styles.breakdownList}>
          {segments.map((seg) => (
            <View key={seg.key} style={styles.breakdownRow}>
              <View style={[styles.swatch, { backgroundColor: seg.color }]} />
              <Text style={[styles.breakdownLabel, textStyle]}>{seg.label}</Text>
              <Text selectable style={[styles.breakdownTokens, noticeStyles.tabular, textStyle]}>{seg.tokens}</Text>
              <Text style={[styles.breakdownPercent, noticeStyles.tabular, mutedStyle]}>{`${seg.percent}%`}</Text>
            </View>
          ))}
        </View>

        {topTools.length > 0 && (
          <MetaLine
            label={t("overviewTopToolsLabel")}
            labelStyle={mutedStyle}
            valueStyle={[noticeStyles.tabular, textStyle]}
            value={topTools.map((entry) => `${formatTool(entry.name)} ${entry.percent}%`).join(" · ")}
          />
        )}
      </View>

      {hasBlocks && (
        <View style={[styles.section, dividerStyle]}>
          <View style={styles.sectionHeader}>
            <Text style={[styles.sectionHeading, mutedStyle]}>{t("overviewBlocksTitle")}</Text>
            <Text style={[noticeStyles.tabular, mutedStyle]}>
              {singleBlock
                ? t("overviewBlocksCount", { count: data.blocks.total, countLabel: formatNumber(data.blocks.total) })
                : t("overviewBlocksMeta", {
                  countLabel: formatNumber(data.blocks.total),
                  original: data.blocks.original,
                  summary: data.blocks.summary,
                })}
            </Text>
          </View>

          {visibleBlocks.length > 0 && (
            <View style={styles.list}>
              {visibleBlocks.map((row, index) => (
                <View key={`${row.id}-${index}`} style={[styles.listItem, index > 0 && [styles.itemDivider, { borderTopColor: colors.border }]]}>
                  <View style={styles.itemHeader}>
                    <Text selectable style={[noticeStyles.emphasis, noticeStyles.tabular, monoTextStyle]}>{row.id}</Text>
                    <View style={[styles.tierBadge, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
                      <Text style={[noticeStyles.tabular, { fontFamily: monoFont, fontSize: badgeSize, lineHeight: Math.round(badgeSize * 1.3), color: colors.foregroundMuted }]}>
                        {row.tier}
                      </Text>
                    </View>
                    <Text selectable style={[noticeStyles.tabular, textStyle]}>{`${row.original} → ${row.summary}`}</Text>
                    <Text style={[noticeStyles.tabular, mutedStyle]}>{formatMessages(row.count)}</Text>
                  </View>
                  {!!row.topic && <Text selectable style={[noticeStyles.note, styles.wrapText, textStyle]}>{row.topic}</Text>}
                </View>
              ))}
            </View>
          )}

          {hiddenBlocks > 0 && (
            <ListMoreToggle
              expanded={showAllBlocks}
              label={showAllBlocks
                ? t("overviewShowLessBlocks")
                : t("overviewShowMoreBlocks", { count: hiddenBlocks, countLabel: formatNumber(hiddenBlocks) })}
              color={colors.foregroundMuted}
              fontSize={smallSize}
              onPress={() => setShowAllBlocks((open) => !open)}
            />
          )}

          {(hiddenBlocks === 0 || showAllBlocks) && data.blocks.rows.length > 0 && data.blocks.rows.length < data.blocks.total && (
            <Text style={[noticeStyles.note, noticeStyles.tabular, mutedStyle]}>
              {t("overviewShownCount", { shown: formatNumber(data.blocks.rows.length), total: formatNumber(data.blocks.total) })}
            </Text>
          )}
        </View>
      )}

      {hasRanges && data.ranges && (
        <View style={[styles.section, dividerStyle]}>
          <View style={styles.sectionHeader}>
            <Text style={[styles.sectionHeading, mutedStyle]}>{t(includesProtected ? "overviewAllRanges" : "overviewRangesTitle")}</Text>
            <Text style={[noticeStyles.tabular, mutedStyle]}>
              {t("overviewRangesMeta", { count: data.ranges.total, countLabel: formatNumber(data.ranges.total) })}
            </Text>
          </View>

          {visibleRanges.length > 0 && (
            <View style={styles.list}>
              {visibleRanges.map((row, index) => (
                <View key={`${row.range}-${index}`} style={[styles.listItem, index > 0 && [styles.itemDivider, { borderTopColor: colors.border }]]}>
                  <View style={styles.itemHeader}>
                    <Text selectable style={[noticeStyles.emphasis, noticeStyles.tabular, monoTextStyle]}>{row.range}</Text>
                    <Text selectable style={[noticeStyles.tabular, textStyle]}>{row.tokens}</Text>
                    <Text style={[noticeStyles.tabular, mutedStyle]}>{formatMessages(row.count)}</Text>
                  </View>
                  <Text style={[noticeStyles.note, noticeStyles.tabular, mutedStyle]}>
                    {"toolPercent" in row
                      ? t("overviewRangeBreakdown", { tool: row.toolPercent, text: row.textPercent })
                      : row.compressibleTokens
                        ? t("overviewMixedRange", { compressible: row.compressibleTokens, protected: row.protectedTokens })
                        : t("overviewProtectedRange")}
                    {row.users ? ` · ${t("overviewRangeUsers", { count: row.users, countLabel: formatNumber(row.users) })}` : ""}
                  </Text>
                  {row.dangerous && <Text style={[noteStyle, { color: colors.statusWarning }]}>{t("overviewCautionNote")}</Text>}
                </View>
              ))}
            </View>
          )}

          {hiddenRanges > 0 && (
            <ListMoreToggle
              expanded={showAllRanges}
              label={showAllRanges
                ? t("overviewShowLessRanges")
                : t("overviewShowMoreRanges", { count: hiddenRanges, countLabel: formatNumber(hiddenRanges) })}
              color={colors.foregroundMuted}
              fontSize={smallSize}
              onPress={() => setShowAllRanges((open) => !open)}
            />
          )}

          {(hiddenRanges === 0 || showAllRanges) && rangeRows.length > 0 && rangeRows.length < data.ranges.total && (
            <Text style={[noticeStyles.note, noticeStyles.tabular, mutedStyle]}>
              {t("overviewShownCount", { shown: formatNumber(rangeRows.length), total: formatNumber(data.ranges.total) })}
            </Text>
          )}
        </View>
      )}

      {(hasProcess || diagnoses.length > 0 || !!data.storage || !!hostVersion) && (
        <View style={[styles.section, dividerStyle]}>
          {hasProcess && (
            <Text style={[noticeStyles.note, styles.wrapText, noticeStyles.tabular, textStyle]}>
              <Text style={mutedStyle}>{t("overviewProcessPrefix")}</Text>
              {processParts.length > 0 && ` · ${processParts.join(" · ")}`}
              {hasActiveNudge && (
                <Text style={{ fontWeight: "500", color: colors.statusWarning }}>
                  {` · ${t("overviewNudgeActive")}`}
                </Text>
              )}
            </Text>
          )}
          {diagnoses.map(line => <Text key={line} style={noteStyle}>{line}</Text>)}

          {(!!data.storage || !!hostVersion) && (
            <View style={noticeStyles.metaRow}>
              {!!data.storage && (
                <>
                  <Text style={[noticeStyles.metaLabel, mutedStyle]}>{t("overviewStorageLabel")}</Text>
                  <Text selectable style={[noticeStyles.metaValue, styles.wrapText, monoTextStyle]}>
                    {data.storage}
                  </Text>
                </>
              )}
              {!!hostVersion && (
                <Text selectable style={[noticeStyles.metaValue, styles.wrapText, mutedStyle, { fontFamily: monoFont }]}>
                  {data.storage ? `· ${hostVersion}` : hostVersion}
                </Text>
              )}
            </View>
          )}
        </View>
      )}

      {data.pckOff && (
        <View style={[styles.note, { borderLeftColor: colors.border }]}>
          <Text style={[noticeStyles.note, styles.wrapText, mutedStyle]}>{t("overviewPckNote")}</Text>
        </View>
      )}
    </>
  );
}

const pressureNotes = {
  emergency: "overviewEmergencyNote",
  overLimit: "overviewOverLimitNote",
  escalation: "overviewEscalationNote",
  lowMass: "overviewLowMassNote",
} as const;

export function OverviewNoticeItem({ item, theme, layout }: PluginTimelineItemProps<OverviewNotice>) {
  const { data } = item;
  const archive = data.archive && data.archive.total > 0 ? data.archive : undefined;
  const conflicts = data.conflicts && data.conflicts.total > 0 ? data.conflicts : undefined;
  const { t, locale } = useTranslation(messages);
  const formatNumber = (n: number) => n.toLocaleString(locale);

  const inputPart = data.billed
    ? t(data.billed.bounded ? "overviewBounded" : "overviewInput", {
      count: data.billed.input,
      tokens: formatNumber(data.billed.input),
    })
    : "";
  const blocksPart = data.blocks.total > 0
    ? t("overviewBlocksShort", { count: data.blocks.total, countLabel: formatNumber(data.blocks.total) })
    : "";
  const includesProtected = data.ranges?.rows.some(row => "protectedTokens" in row);
  const rangesPart = data.ranges && data.ranges.total > 0
    ? t(includesProtected ? "overviewRangesMeta" : "overviewRangesShort", {
      count: data.ranges.total, countLabel: formatNumber(data.ranges.total),
    })
    : "";

  const priorityWarnings = [
    data.cacheRoutingBlocked && t("overviewCacheRoutingBlocked"),
    data.pressure && t("overviewPressure"),
    data.forkSkipped && t("overviewForkSkipped"),
    data.undecryptedTunnels && t("overviewTunnelWarning"),
    data.ranges?.rows.some(row => row.dangerous) && t("overviewCaution"),
    includesProtected && t("overviewProtectedRanges"),
  ].filter(Boolean) as string[];
  const otherWarnings = [
    data.unknownRefs && t("overviewUnknownRefs"),
    data.unrecognizedPaths && t("overviewUnrecognizedPaths"),
    data.deadRefs && t("overviewDeadRefs"),
    data.nativeCompaction && t("overviewNativeCompaction"),
    data.uncoveredHistory && t("overviewUncoveredHistory"),
  ].filter(Boolean) as string[];
  const hasBothRisks = Boolean(archive && conflicts);
  const compact = Boolean(layout?.compact);
  const totalWarnings = Number(Boolean(archive)) + Number(Boolean(conflicts)) + otherWarnings.length + priorityWarnings.length;
  const compactMulti = compact && totalWarnings > 1;
  const visibleRiskWarnings = [
    archive && t(compact && hasBothRisks ? "overviewArchiveCompact" : "overviewArchive"),
    conflicts && t(compactMulti ? "overviewConflictsCompact" : "overviewConflicts"),
  ].filter(Boolean) as string[];
  const accessibleRiskWarnings = [
    archive && t("overviewArchiveHeaderLabel", {
      blocks: t("overviewArchiveHeaderBlocks", { count: archive.total, countLabel: formatNumber(archive.total) }),
    }),
    conflicts && t("overviewConflictsHeaderLabel", {
      events: t("overviewConflictsCount", { count: conflicts.total, countLabel: formatNumber(conflicts.total) }),
    }),
  ].filter(Boolean) as string[];
  const hasRisk = visibleRiskWarnings.length > 0;
  const warnings = [...priorityWarnings, ...visibleRiskWarnings, ...(compact && hasBothRisks ? [] : otherWarnings)];
  const warning = warnings.join(" · ");
  const accessibleWarning = [...priorityWarnings, ...accessibleRiskWarnings, ...otherWarnings].join(" · ");
  const sync = data.nativeCompaction ? t(data.nativeCompaction.pendingRebase ? "overviewSyncPending" : "overviewSynced") : "";
  const initial = data.analysis?.startedHeavy ? t("overviewStartedHeavy") : "";
  const title = t("overviewTitle");
  const headerLabel = hasRisk
    ? [accessibleWarning, title, sync, initial, inputPart, blocksPart, rangesPart].filter(Boolean).join(" · ")
    : [title, accessibleWarning, sync, initial, inputPart, blocksPart, rangesPart].filter(Boolean).join(" · ");
  // Give both warnings the full compact row. The accessible label retains all metadata.
  const compactPair = compact && warnings.length > 1;
  const summary = hasRisk ? (
    <>
      <Text style={[noticeStyles.warningText, { color: theme.colors.statusWarning }]}>{warning}</Text>
      {!compactPair && ` · ${compact ? t("overviewCompactTitle") : title}`}
      {sync && !compactPair && ` · ${sync}`}
    </>
  ) : warning ? (
    <>
      {!compactPair && `${compact ? t("overviewCompactTitle") : title} · `}
      <Text style={[noticeStyles.warningText, { color: theme.colors.statusWarning }]}>{warning}</Text>
      {sync && !compactPair && ` · ${sync}`}
    </>
  ) : [title, initial || inputPart].filter(Boolean).join(" · ");
  const hint = [(warning || initial) && inputPart, blocksPart, rangesPart].filter(Boolean).join(" · ");

  return (
    <NoticeShell
      key={data.raw}
      theme={theme}
      layout={layout}
      icon={warning ? "AlertTriangle" : "Activity"}
      tone={warning ? "warning" : "neutral"}
      singleLine
      summary={summary}
      hint={layout?.compact ? "" : hint}
      headerLabel={headerLabel}
      raw={data.raw}
      renderDetails={() => <OverviewDetails data={data} theme={theme} layout={layout} />}
    />
  );
}

const styles = StyleSheet.create({
  section: { gap: 5, minWidth: 0 },
  divider: { borderTopWidth: 1, paddingTop: 6 },
  sectionHeader: {
    flexDirection: "row", flexWrap: "wrap", alignItems: "baseline",
    justifyContent: "space-between", columnGap: 8, rowGap: 2,
  },
  sectionHeading: { fontWeight: "500" },
  wrapText: { maxWidth: "100%" },
  barTrack: { height: 6, borderRadius: 3, overflow: "hidden", flexDirection: "row", gap: 1 },
  barSegment: { height: "100%" },
  breakdownList: { width: "100%", maxWidth: 360, gap: 2 },
  breakdownRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  breakdownLabel: { flex: 1, minWidth: 0 },
  breakdownTokens: { minWidth: 52, flexShrink: 0, textAlign: "right" },
  breakdownPercent: { minWidth: 36, flexShrink: 0, textAlign: "right" },
  list: { gap: 5, minWidth: 0 },
  listItem: { gap: 2, minWidth: 0 },
  itemDivider: { borderTopWidth: 1, paddingTop: 5 },
  itemHeader: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 6, rowGap: 2 },
  tierBadge: { borderWidth: 1, borderRadius: 4, paddingHorizontal: 5, paddingVertical: 1 },
  moreToggle: { flexDirection: "row", alignItems: "center", alignSelf: "flex-start", gap: 4, paddingVertical: 2 },
  moreToggleText: { fontWeight: "500" },
  pressed: { opacity: 0.72 },
  note: { borderLeftWidth: 2, paddingLeft: 8 },
});
