import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useTranslation, type PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Markdown } from "@getpaseo/plugin/client/ui";
import { hasCredentialHint, type ActivityNotice } from "./activity-notice.ts";
import { messages } from "./messages.ts";
import { NoticeShell, noticeStyles, resolveMonoFont } from "./notice.tsx";

type SearchEntry = Extract<ActivityNotice, { kind: "search-batch" }>["entries"][number]
  | Extract<ActivityNotice, { kind: "search" }>;

const generationKeys = {
  young: "activityGenYoung",
  old: "activityGenOld",
} as const;

const WIDE_CHAR = /[\u1100-\u115F\u2E80-\u303E\u3040-\u33FF\u3400-\u4DBF\u4E00-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;
const TIER_PART = /^(T[123]): (\S+) \(([1-9]\d{0,15}) blocks\)$/;

const webMarkdownWrapStyle = {
  minWidth: 0,
  maxWidth: "100%",
  overflowWrap: "anywhere",
} as const;

function charWidth(ch: string): number {
  return (ch.codePointAt(0) ?? 0) > 0xffff || WIDE_CHAR.test(ch) ? 2 : 1;
}

function clipByWidth(value: string, maxWidth: number): string {
  const normalized = value.replace(/[\r\n\t]+/g, " ").replace(/ {2,}/g, " ").trim()
    || value.replace(/[\r\n]+/g, " ");
  const chars = Array.from(normalized);
  let total = 0;
  for (const ch of chars) total += charWidth(ch);
  if (total <= maxWidth) return normalized;

  const limit = Math.max(1, maxWidth - 1);
  let used = 0;
  let out = "";
  for (const ch of chars) {
    const width = charWidth(ch);
    if (used + width > limit) break;
    out += ch;
    used += width;
  }
  return `${out}…`;
}

function resolveSearchQueryBudget(compact: boolean, isZh: boolean, originals: boolean): number {
  if (!compact) return originals ? 36 : 42;
  if (originals) return isZh ? 14 : 10;
  return isZh ? 18 : 16;
}

function renderWithTrailingMarkdown(
  card: ReactNode,
  trailingMarkdown: string | undefined,
  platform?: "ios" | "android" | "web",
) {
  if (!trailingMarkdown) return card;
  return (
    <>
      {card}
      {platform === "web"
        ? <View style={webMarkdownWrapStyle}><Markdown>{trailingMarkdown}</Markdown></View>
        : <Markdown>{trailingMarkdown}</Markdown>}
    </>
  );
}

export function ActivityNoticeItem({ item, theme, layout }: PluginTimelineItemProps<ActivityNotice>) {
  const { data } = item;
  const { t, locale } = useTranslation(messages);
  const { colors } = theme;
  const smallSize = theme.fontSize?.sm ?? 12;
  const detailLineHeight = Math.round(smallSize * 1.45);
  const monoFont = resolveMonoFont(layout?.platform);
  const formatNumber = (n: number) => n.toLocaleString(locale);
  const isZh = locale.startsWith("zh");
  const listSeparator = isZh ? "、" : ", ";
  const renderSurfaceRow = (surface?: string) => (
    surface ? (
      <View style={noticeStyles.metaRow}>
        <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
          {t("activityBlocksSurface")}
        </Text>
        <Text
          selectable
          style={[
            noticeStyles.metaValue,
            { fontFamily: monoFont, fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
          ]}
        >
          {surface}
        </Text>
      </View>
    ) : null
  );
  const renderBlockDetails = ({ surface, protectedMass }: Extract<ActivityNotice, { kind: "blocks" | "blocks-empty" }>) => (
    <>
      {renderSurfaceRow(surface)}
      {protectedMass && (
        <Text style={[
          noticeStyles.note,
          noticeStyles.tabular,
          { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted },
        ]}>
          {t("overviewProtectedMass", {
            tokens: protectedMass.total,
            hard: formatNumber(protectedMass.hard),
            zone: formatNumber(protectedMass.zone),
          })}
        </Text>
      )}
    </>
  );

  if (data.kind === "blocks") {
    const summary = t("activityBlocksSummary", {
      count: data.total,
      total: formatNumber(data.total),
      original: data.original,
      summary: data.summary,
    });
    const showCountMeta = data.rows.length < data.total;
    const formattedTiers = (() => {
      if (!data.tiers) return "";
      const parts = data.tiers.split(" | ");
      const formatted: string[] = [];
      for (const part of parts) {
        const match = TIER_PART.exec(part);
        if (!match) return data.tiers;
        const count = Number(match[3]);
        formatted.push(t("activityTierPart", {
          count,
          tier: match[1],
          tokens: match[2],
          countLabel: formatNumber(count),
        }));
      }
      return formatted.join(" · ");
    })();

    return (
      <NoticeShell
        theme={theme}
        layout={layout}
        icon="Layers"
        summary={summary}
        headerLabel={summary}
        raw={data.raw}
        renderDetails={() => (
          <>
            {showCountMeta && (
              <Text
                style={[
                  noticeStyles.note,
                  noticeStyles.tabular,
                  { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted },
                ]}
              >
                {t("activityBlocksShown", {
                  shown: formatNumber(data.rows.length),
                  total: formatNumber(data.total),
                })}
              </Text>
            )}

            {!!formattedTiers && (
              <View style={noticeStyles.metaRow}>
                <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
                  {t("activityBlocksTiers")}
                </Text>
                <Text
                  selectable
                  style={[noticeStyles.metaValue, noticeStyles.tabular, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground }]}
                >
                  {formattedTiers}
                </Text>
              </View>
            )}

            {renderBlockDetails(data)}

            {data.rows.length > 0 && (
              <View style={styles.blockList}>
                {data.rows.map((row, index) => {
                  const genKey = generationKeys[row.generation.toLowerCase() as keyof typeof generationKeys];
                  const genLabel = row.generation ? (genKey ? t(genKey) : row.generation) : "";
                  const hasAge = Boolean(row.generation);
                  const metaParts = [
                    row.retired ? t("activityBlockRetired") : "",
                    t("activityBlockMsgs", { count: row.count, countLabel: formatNumber(row.count) }),
                    hasAge ? t("activityBlockAge", { age: formatNumber(row.age) }) : "",
                    hasAge && genLabel ? genLabel : "",
                    row.nested.length > 0
                      ? t("activityBlockNested", { nested: row.nested.join(listSeparator) })
                      : "",
                  ].filter(Boolean);

                  return (
                    <View
                      key={`${row.id}-${index}`}
                      style={[
                        styles.blockItem,
                        index > 0 && [styles.blockDivider, { borderTopColor: colors.border }],
                      ]}
                    >
                      <View style={styles.blockHeader}>
                        <Text
                          selectable
                          style={[
                            noticeStyles.emphasis,
                            noticeStyles.tabular,
                            { fontFamily: monoFont, fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
                          ]}
                        >
                          {row.id}
                        </Text>
                        <View
                          style={[
                            styles.tierBadge,
                            { borderColor: colors.border, backgroundColor: colors.surface1 },
                          ]}
                        >
                          <Text
                            style={[
                              noticeStyles.tabular,
                              {
                                fontFamily: monoFont,
                                fontSize: Math.max(10, smallSize - 1),
                                lineHeight: Math.round(Math.max(10, smallSize - 1) * 1.3),
                                color: colors.foregroundMuted,
                              },
                            ]}
                          >
                            {row.tier}
                          </Text>
                        </View>
                        <Text
                          style={[
                            noticeStyles.tabular,
                            { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
                          ]}
                        >
                          {`${row.original} → ${row.summary}`}
                        </Text>
                      </View>

                      {!!row.topic && (
                        <Text
                          selectable
                          style={[
                            noticeStyles.note,
                            { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
                          ]}
                        >
                          <Text style={{ color: colors.foregroundMuted }}>{`${t("activityBlockTopic")} `}</Text>
                          {row.topic}
                        </Text>
                      )}

                      <Text
                        selectable={row.nested.length > 0}
                        style={[
                          noticeStyles.note,
                          noticeStyles.tabular,
                          { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted },
                        ]}
                      >
                        {metaParts.join(" · ")}
                      </Text>
                    </View>
                  );
                })}
              </View>
            )}
          </>
        )}
      />
    );
  }

  if (data.kind === "blocks-empty") {
    const summary = t("activityBlocksEmptySummary");

    return (
      <NoticeShell
        theme={theme}
        layout={layout}
        icon="Layers"
        singleLine
        summary={summary}
        headerLabel={summary}
        raw={data.raw}
        renderDetails={() => (
          <>
            <Text
              style={[
                noticeStyles.note,
                { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
              ]}
            >
              {t("activityBlocksEmptyDetail")}
            </Text>
            {renderBlockDetails(data)}
          </>
        )}
      />
    );
  }

  function searchDetail(entry: SearchEntry): string {
    const session = entry.historical ? `${t("activitySearchHistorical")} · ` : "";
    if (entry.kind === "search-empty") return session + t("activitySearchEmptyDetail");
    const values = { count: entry.count, countLabel: formatNumber(entry.count) };
    if (entry.kind === "search-miss") {
      const scope = t(entry.originals ? "activitySearchScopeOriginals" : "activitySearchScope");
      return session + t("activitySearchMissDetail", values) + (isZh ? "" : " ") + scope;
    }
    return session + t(entry.originals ? "activitySearchDetailOriginals" : "activitySearchDetailBlocks", values);
  }

  if (data.kind === "search") {
    const countLabel = formatNumber(data.count);
    const hasTrailing = Boolean(data.trailingMarkdown);
    const sensitiveQuery = hasCredentialHint(data.query);
    const hideTitleQuery = hasTrailing || sensitiveQuery || Boolean(data.pendingSearch || data.historical);
    const noQuerySummary = data.originals
      ? t("activitySearchOriginalsNoQuery", { count: data.count, countLabel })
      : t("activitySearchBlocksNoQuery", { count: data.count, countLabel });
    const formatSummary = (query: string) =>
      data.originals
        ? t("activitySearchOriginals", { count: data.count, query, countLabel })
        : t("activitySearchBlocks", { count: data.count, query, countLabel });
    const summary = hideTitleQuery
      ? noQuerySummary
      : formatSummary(clipByWidth(data.query, resolveSearchQueryBudget(Boolean(layout?.compact), isZh, data.originals)));
    const headerLabel = hideTitleQuery ? noQuerySummary : formatSummary(data.query);

    const card = (
      <NoticeShell
        theme={theme}
        layout={layout}
        icon="Search"
        singleLine={hideTitleQuery}
        summary={summary}
        headerLabel={headerLabel}
        raw={data.raw}
        renderDetails={() => (
          <>
            {!hideTitleQuery && (
              <View style={noticeStyles.metaRow}>
                <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
                  {t("activitySearchQueryLabel")}
                </Text>
                <Text
                  selectable
                  style={[
                    noticeStyles.metaValue,
                    { fontFamily: monoFont, fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
                  ]}
                >
                  {data.query}
                </Text>
              </View>
            )}

            <View style={noticeStyles.metaRow}>
              <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
                {t("activitySearchResultLabel")}
              </Text>
              <Text
                style={[
                  noticeStyles.metaValue,
                  { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
                ]}
              >
                {searchDetail(data)}
              </Text>
            </View>
          </>
        )}
      />
    );
    return renderWithTrailingMarkdown(card, data.trailingMarkdown, layout?.platform);
  }

  if (data.kind === "search-batch") {
    const countLabel = formatNumber(data.entries.length);
    const summary = t("activitySearchBatchSummary", {
      count: data.entries.length,
      countLabel,
    });

    const card = (
      <NoticeShell
        theme={theme}
        layout={layout}
        icon="Search"
        singleLine
        summary={summary}
        headerLabel={summary}
        raw={data.raw}
        renderDetails={() => (
          <>
            {data.entries.map((entry, index) => (
              <View key={index} style={noticeStyles.metaRow}>
                <Text
                  style={[
                    noticeStyles.metaLabel,
                    noticeStyles.tabular,
                    { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted },
                  ]}
                >
                  {t("activitySearchBatchItemLabel", { index: formatNumber(index + 1) })}
                </Text>
                <Text
                  style={[
                    noticeStyles.metaValue,
                    { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
                  ]}
                >
                  {searchDetail(entry)}
                </Text>
              </View>
            ))}
          </>
        )}
      />
    );
    return renderWithTrailingMarkdown(card, data.trailingMarkdown, layout?.platform);
  }

  function noteCard(icon: string, summary: string, detail: string) {
    return (
      <NoticeShell
        theme={theme}
        layout={layout}
        icon={icon}
        singleLine
        summary={summary}
        headerLabel={summary}
        raw={data.raw}
        renderDetails={() => (
          <Text
            style={[
              noticeStyles.note,
              { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
            ]}
          >
            {detail}
          </Text>
        )}
      />
    );
  }

  if (data.kind === "search-pending") {
    return noteCard("Search", t("activitySearchPendingSummary"), t("activitySearchPendingDetail"));
  }
  if (data.kind === "search-empty" || data.kind === "search-miss") {
    const summary = t(data.kind === "search-empty" ? "activitySearchEmptySummary" : "activitySearchMissSummary");
    return renderWithTrailingMarkdown(noteCard("Search", summary, searchDetail(data)), data.trailingMarkdown, layout?.platform);
  }

  const countLabel = formatNumber(data.count);
  if (data.kind === "expand-images") {
    if (!data.count) return noteCard("Image", t("activityImagesEmpty"), t("activityImagesEmptyDetail"));
    const summary = t(data.ref ? "activityImagesRestored" : "activityImagesList", { count: data.count, countLabel });
    const detail = data.ref ? `${t("activityImagesSource")} · ${data.ref}` : t("activityImagesListDetail");
    return noteCard("Image", summary, detail);
  }

  const summary = t("activityExpandSummary", {
    count: data.count,
    id: data.id,
    countLabel,
  });
  const showFull = data.full && data.count > 0;
  const fullHint = data.range || (showFull ? t("activityExpandFullHint") : "");
  const compactHint = data.range ? clipByWidth(data.range, layout?.compact ? 18 : 36) : fullHint;
  const headerLabel = [summary, fullHint].filter(Boolean).join(" · ");

  return (
    <NoticeShell
      theme={theme}
      layout={layout}
      icon="FileText"
      summary={summary}
      hint={layout?.compact ? "" : compactHint}
      headerLabel={headerLabel}
      raw={data.raw}
      renderDetails={() => (
        <>
          <View style={noticeStyles.metaRow}>
            <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
              {t("activityExpandBlockLabel")}
            </Text>
            <Text
              selectable
              style={[
                noticeStyles.metaValue,
                noticeStyles.emphasis,
                { fontFamily: monoFont, fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
              ]}
            >
              {data.id}
            </Text>
          </View>

          <View style={noticeStyles.metaRow}>
            <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
              {t("activityExpandCountLabel")}
            </Text>
            <Text
              style={[
                noticeStyles.metaValue,
                { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
              ]}
            >
              {t("activityExpandCountValue", { count: data.count, countLabel })}
              {showFull && (
                <Text style={{ color: colors.foregroundMuted }}>{` · ${t("activityExpandFullDetail")}`}</Text>
              )}
            </Text>
          </View>

          {data.count === 0 && (
            <Text style={[noticeStyles.note, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground }]}>
              {t("activityExpandEmpty")}
            </Text>
          )}
          {data.derived && (
            <Text style={[noticeStyles.note, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
              {t("activityExpandDerived")}
            </Text>
          )}

          {!!data.range && (
            <View style={noticeStyles.metaRow}>
              <Text style={[noticeStyles.metaLabel, { fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foregroundMuted }]}>
                {t("activityExpandRangeLabel")}
              </Text>
              <Text
                selectable
                style={[
                  noticeStyles.metaValue,
                  { fontFamily: monoFont, fontSize: smallSize, lineHeight: detailLineHeight, color: colors.foreground },
                ]}
              >
                {data.range}
              </Text>
            </View>
          )}
        </>
      )}
    />
  );
}

const styles = StyleSheet.create({
  blockList: {
    gap: 6,
  },
  blockItem: {
    gap: 2,
  },
  blockDivider: {
    borderTopWidth: 1,
    paddingTop: 6,
  },
  blockHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: 6,
    rowGap: 2,
  },
  tierBadge: {
    borderWidth: 1,
    borderRadius: 4,
    paddingHorizontal: 5,
    paddingVertical: 1,
  },
});
