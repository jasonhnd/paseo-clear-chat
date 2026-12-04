import React from "react";
import { Pressable, Text, View } from "react-native";
import { approvalActionPair, type ApprovalAction, type PendingApprovalRow } from "../../shared/pending-approvals";
import { approvalHandle, respondToPendingApproval, type ApprovalAgents } from "../approval-actions";
import { AgentConversationIcon } from "./conversation-provider-icon";
import type { Translate } from "../translation";
import type { ExtendedThemeTokens } from "./theme-tokens";

interface Props {
  row: PendingApprovalRow;
  depth: number;
  t: Translate;
  tokens: ExtendedThemeTokens;
  compact: boolean;
  waitText: string;
  waitLong: boolean;
  agents?: ApprovalAgents;
  openAgent?: (id: string) => void;
  refresh(): Promise<void>;
}

export function ApprovalWaitingRow({ row, depth, t, tokens, compact, waitText, waitLong, agents, openAgent, refresh }: Props) {
  const { agentId, toolName, request, parent, parentRunning } = row;
  const [expanded, setExpanded] = React.useState(false);
  const [confirm, setConfirm] = React.useState<ApprovalAction["behavior"] | null>(null);
  const [finished, setFinished] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const busy = React.useRef(false);
  const name = row.title?.trim() ? row.title : t("myMessages.screenUntitled");
  const conversation = parent ? t("myMessages.unanswered.subAgent", { title: name }) : name;
  const label = toolName ? t("myMessages.unanswered.approvalTool", { tool: toolName }) : t("myMessages.unanswered.approval");
  const lead = parentRunning ? t("myMessages.unanswered.approvalLeadMayHandle") : undefined;
  const pair = approvalActionPair(request);
  const actions = agents && !parentRunning && pair && approvalHandle(agents, agentId) ? pair : null;
  const open = openAgent && (() => openAgent(agentId));
  const toggle = () => { setExpanded(value => !value); setConfirm(null); };
  const mainPress = request && (!parent || !open) ? toggle : open;
  const buttonStyle = { paddingVertical: compact ? 10 : 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: tokens.border };
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { ...body, color: tokens.foregroundMuted, fontSize: tokens.fs(12) };
  const small = { ...muted, fontSize: tokens.fs(11) };
  const danger = { ...muted, color: tokens.danger };

  const respond = async (action: ApprovalAction) => {
    if (!agents || !actions || busy.current || finished || parentRunning) return;
    const confirmed = confirm === action.behavior;
    if (!actions.hostDefaults && action.variant === "danger" && !confirmed) {
      setConfirm(action.behavior);
      return;
    }
    busy.current = true;
    setConfirm(null);
    setFinished(true);
    const ok = await respondToPendingApproval(agents, row, action.behavior, confirmed);
    if (!ok) setFailed(true);
    else await refresh();
  };

  const texts = [request?.title, request?.description, request?.command]
    .filter((value): value is string => Boolean(value?.trim()));
  return (
    <View style={{ marginLeft: Math.min(depth, 3) * 16, paddingVertical: 7, paddingHorizontal: 8, borderRadius: 8, backgroundColor: tokens.surface0, gap: 5 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pressable
          testID="my-messages-unanswered-approval"
          accessibilityRole="button"
          accessibilityLabel={`${conversation}, ${label}, ${waitText}${lead ? `, ${lead}` : ""}`}
          accessibilityHint={mainPress === open && open ? t("myMessages.screenOpenHint") : undefined}
          accessibilityState={mainPress === toggle ? { expanded } : undefined}
          disabled={!mainPress}
          onPress={mainPress}
          style={{ flex: 1, minWidth: 0, gap: 3, minHeight: compact ? 44 : undefined }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0 }}>
            <AgentConversationIcon agentId={agentId} />
            <Text style={{ ...muted, flex: 1, minWidth: 0 }} numberOfLines={1}>{conversation}</Text>
            <Text style={waitLong ? { ...danger, fontWeight: "600" } : small}>{waitText}</Text>
          </View>
          <Text style={body} numberOfLines={1}>{label}</Text>
          {lead ? <Text style={muted}>{lead}</Text> : null}
        </Pressable>
        {request && parent && open ? (
          <Pressable testID="my-messages-approval-details-toggle" accessibilityRole="button"
            accessibilityLabel={t("myMessages.unanswered.approvalDetails")} accessibilityState={{ expanded }}
            style={{ ...buttonStyle, minWidth: compact ? 44 : undefined, minHeight: compact ? 44 : undefined,
              alignItems: "center", justifyContent: "center" }} onPress={toggle}>
            <Text style={body}>{expanded ? "▾" : "▸"}</Text>
          </Pressable>
        ) : null}
      </View>
      {expanded && request ? (
        <View testID="my-messages-approval-details" style={{ gap: 7 }}>
          {[...new Set(texts)].map((text, index) => <Text key={index} selectable style={body}>{text}</Text>)}
          {failed ? <Text accessibilityRole="alert" testID="my-messages-approval-error" style={danger}>{t("myMessages.unanswered.approvalFailed")}</Text> : null}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {actions ? ([actions.allow, actions.deny]).map(action => (
              <Pressable key={action.behavior} testID={`my-messages-approval-${action.behavior}`} accessibilityRole="button"
                disabled={finished} accessibilityState={{ disabled: finished }} style={buttonStyle}
                onPress={() => { void respond(action); }}>
                <Text style={action.variant === "danger" ? danger : body}>
                  {action.behavior === "allow"
                    ? t(confirm === "allow" ? "myMessages.unanswered.approvalConfirmAllow" : "myMessages.unanswered.approvalAllow")
                    : t(confirm === "deny" ? "myMessages.unanswered.approvalConfirmDeny" : "myMessages.unanswered.approvalDeny")}
                </Text>
              </Pressable>
            )) : null}
            <Pressable testID="my-messages-approval-open" accessibilityRole="button" style={buttonStyle} disabled={!open} onPress={open}>
              <Text style={body}>{t("myMessages.unanswered.approvalOpen")}</Text>
            </Pressable>
          </View>
        </View>
      ) : null}
    </View>
  );
}
