import { Text, View } from "react-native";
import { useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import type { FailureNotice } from "./failure-notice.ts";
import { messages } from "./messages.ts";
import { NoticeShell, noticeStyles, resolveMonoFont } from "./notice.tsx";

const causeKeys = {
  "content-changed": "failureCauseContentChanged",
  "substrate-destruction": "failureCauseSubstrateDestruction",
  unknown: "failureCauseUnknown",
} as const;

export function FailureNoticeItem({ item, theme, layout }: PluginTimelineItemProps<FailureNotice>) {
  const { data } = item;
  const { t, locale } = useTranslation(messages);
  const { colors } = theme;
  const smallSize = theme.fontSize?.sm ?? 12;
  const detailLineHeight = Math.round(smallSize * 1.45);
  const monoFont = resolveMonoFont(layout?.platform);
  const formatNumber = (n: number) => n.toLocaleString(locale);
  const listSeparator = locale.startsWith("zh") ? "、" : ", ";

  const deadCount = data.deadRefs.length;
  const firstRef = data.deadRefs[0] ?? "";
  const badge = t("failureBadge");
  const unknown = data.unknownRanges;
  const unknownLabel = ({ startRef, endRef, endpoint }: NonNullable<FailureNotice["unknownRanges"]>[number]) =>
    endpoint === "start"
      ? t("failureUnknownStart", { ref: startRef })
      : t("failureUnknownEnd", { ref: endRef });
  const fullDeadSummary = deadCount === 1
    ? t("failureSummarySingle", { ref: firstRef })
    : deadCount > 1
      ? t("failureSummaryMulti", {
        first: firstRef,
        countLabel: formatNumber(deadCount),
      })
      : t("failureSummaryFallback");
  const compactDeadSummary = deadCount > 1
    ? t("failureSummaryMultiCompact", { countLabel: formatNumber(deadCount) })
    : fullDeadSummary;
  const fullSummary = !unknown ? fullDeadSummary
    : unknown.length === 1 ? unknownLabel(unknown[0])
      : t("failureUnknownMultiple", { countLabel: formatNumber(unknown.length) });
  const headerLabel = `${badge} · ${fullSummary}`;

  const causeKey = Object.hasOwn(causeKeys, data.cause)
    ? causeKeys[data.cause as keyof typeof causeKeys]
    : undefined;
  const causeText = unknown ? t("failureUnknownCause")
    : causeKey ? t(causeKey) : t("failureCauseOther", { cause: data.cause });
  const candidatesText = t("failureCandidatesValue", {
    count: data.rangeCount,
    countLabel: formatNumber(data.rangeCount),
  });

  return (
    <NoticeShell
      key={data.raw}
      theme={theme}
      layout={layout}
      icon="AlertTriangle"
      tone="danger"
      singleLine={!!unknown}
      summary={
        <>
          <Text style={[noticeStyles.emphasis, { color: colors.statusDanger }]}>
            {layout?.compact && unknown ? t("failureCompactBadge") : badge}
          </Text>
          {" · "}
          {layout?.compact && !unknown ? compactDeadSummary : fullSummary}
        </>
      }
      headerLabel={headerLabel}
      raw={data.raw}
      renderDetails={() => (
        <>
          <View style={noticeStyles.metaRow}>
            <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
              {unknown ? t("failureRequestedRanges", { count: unknown.length }) : t("failureRangeLabel")}
            </Text>
            <Text
              selectable
              style={[
                noticeStyles.metaValue,
                { fontFamily: monoFont, fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
              ]}
            >
              {unknown && unknown.length > 1
                ? unknown.map(range => `${range.startRef}–${range.endRef} · ${unknownLabel(range)}`).join("\n")
                : `${data.startRef}–${data.endRef}`}
            </Text>
          </View>

          {!unknown && <View style={noticeStyles.metaRow}>
            <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
              {t("failureDeadRefsLabel", { count: deadCount })}
            </Text>
            <Text
              selectable
              style={[
                noticeStyles.metaValue,
                { fontFamily: monoFont, fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
              ]}
            >
              {data.deadRefs.join(listSeparator)}
            </Text>
          </View>}

          <View style={noticeStyles.metaRow}>
            <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
              {t("failureCauseLabel")}
            </Text>
            <Text
              style={[
                noticeStyles.metaValue,
                { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
              ]}
            >
              {causeText}
            </Text>
          </View>

          <View style={noticeStyles.metaRow}>
            <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
              {t("failureCandidatesLabel")}
            </Text>
            <Text
              style={[
                noticeStyles.metaValue,
                noticeStyles.tabular,
                { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
              ]}
            >
              {candidatesText}
            </Text>
          </View>

          <Text
            accessibilityRole="alert"
            style={[
              noticeStyles.note,
              { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
            ]}
          >
            {t(unknown ? "unknownRefsAdvice" : "failureAdvice")}
          </Text>
        </>
      )}
    />
  );
}
