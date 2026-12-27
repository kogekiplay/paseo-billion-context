import type { PluginAgentCommandContext, PluginAgentPanelProps, PluginClientContext } from "@getpaseo/plugin/client";
import { ActivityNoticeItem } from "./client/activity-item.tsx";
import { activityNoticeSchema } from "./client/activity-notice.ts";
import { compressionSchema } from "./client/compression.ts";
import { FailureNoticeItem } from "./client/failure-item.tsx";
import { failureNoticeSchema } from "./client/failure-notice.ts";
import { messages } from "./client/messages.ts";
import {
  ACP_NOTICE_TRANSFORMER_ID,
  ACTIVITY_NOTICE_KIND,
  ACTIVITY_NOTICE_VERSION,
  COMPRESSION_NOTICE_KIND,
  COMPRESSION_NOTICE_VERSION,
  CompressionNoticeItem,
  FAILURE_NOTICE_KIND,
  FAILURE_NOTICE_VERSION,
  OVERVIEW_NOTICE_KIND,
  OVERVIEW_NOTICE_VERSION,
  receiptMarkdownRenderer,
  SIGNATURE_NOTICE_KIND,
  SIGNATURE_NOTICE_VERSION,
  SignatureNoticeItem,
  STATUS_NOTICE_KIND,
  STATUS_NOTICE_VERSION,
  StatusNoticeItem,
  transformAcpNotice,
} from "./client/notice.tsx";
import { OverviewNoticeItem } from "./client/overview-item.tsx";
import { overviewNoticeSchema } from "./client/overview-notice.ts";
import { AgentPanel, Overview } from "./client/panel.tsx";
import { SettingsScreen } from "./client/settings.tsx";
import { signatureNoticeSchema } from "./client/signature-notice.ts";
import { statusNoticeSchema } from "./client/status-notice.ts";
import { toolReceiptRenderer } from "./client/tool-receipt-item.tsx";
import { settingsDefinition } from "./shared/settings.ts";

const openPanel = ({ workspaceLayout, agent }: PluginAgentCommandContext) => {
  workspaceLayout.open({ panelId: "compression", params: { agentId: agent.id } });
};

export default function contribute(client: PluginClientContext) {
  const icon = "Layers";
  const title = messages.message("panel");
  const keywords = ["bili", "antigravity", "codex", "claude", "compression", "压缩"];
  const openSettings = () => client.openSettings(settingsDefinition.id);
  const registrations = [
    client.addSettingsScreen({
      id: settingsDefinition.id, icon: "Settings", title: messages.message("settings"), Component: SettingsScreen,
    }),
    client.addSettingsScreen({
      id: "overview", icon: "Activity", title: messages.message("overview"), Component: Overview,
    }),
    client.addAgentPanel({
      id: "compression", icon, title, locations: ["workspace", "explorer"],
      Component: (props: PluginAgentPanelProps) => <AgentPanel key={props.params.agentId} {...props} openSettings={openSettings} />,
    }),
    client.addCommandCenterItem({
      id: "compression", context: "agent", icon, title, keywords, onSelect: openPanel,
    }),
    client.addCommandCenterItem({
      id: "overview", context: "global", icon, title: messages.message("overviewCommand"), keywords,
      onSelect: () => client.openSettings("overview"),
    }),
    client.addSlashCommand({ name: "bili", description: title, argumentHint: "", context: "agent", onSubmit: openPanel }),
    client.addTimelineTransformer({
      id: ACP_NOTICE_TRANSFORMER_ID,
      query: { itemType: "assistant_message" },
      transform: transformAcpNotice,
    }),
    client.addTimelineRenderer({
      kind: COMPRESSION_NOTICE_KIND,
      version: COMPRESSION_NOTICE_VERSION,
      schema: compressionSchema,
      Component: CompressionNoticeItem,
    }),
    client.addTimelineRenderer({
      kind: STATUS_NOTICE_KIND,
      version: STATUS_NOTICE_VERSION,
      schema: statusNoticeSchema,
      Component: StatusNoticeItem,
    }),
    client.addTimelineRenderer({
      kind: SIGNATURE_NOTICE_KIND,
      version: SIGNATURE_NOTICE_VERSION,
      schema: signatureNoticeSchema,
      Component: SignatureNoticeItem,
    }),
    client.addTimelineRenderer({
      kind: ACTIVITY_NOTICE_KIND,
      version: ACTIVITY_NOTICE_VERSION,
      schema: activityNoticeSchema,
      Component: ActivityNoticeItem,
    }),
    client.addTimelineRenderer({
      kind: FAILURE_NOTICE_KIND,
      version: FAILURE_NOTICE_VERSION,
      schema: failureNoticeSchema,
      Component: FailureNoticeItem,
    }),
    client.addTimelineRenderer({
      kind: OVERVIEW_NOTICE_KIND,
      version: OVERVIEW_NOTICE_VERSION,
      schema: overviewNoticeSchema,
      Component: OverviewNoticeItem,
    }),
    client.addTimelineRenderer(receiptMarkdownRenderer),
    client.addTimelineRenderer(toolReceiptRenderer),
  ];
  return async () => {
    await Promise.all(registrations.reverse().map((remove) => remove()));
  };
}
