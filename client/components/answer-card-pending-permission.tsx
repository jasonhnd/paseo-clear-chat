import React from "react";
import { Pressable, Text, View } from "react-native";
import { usePaseo } from "@getpaseo/plugin/client";
import type { PaseoAgent } from "@getpaseo/client";
import type { Translate } from "../translation";
import type { ExtendedThemeTokens } from "./theme-tokens";

export type PendingCardPermission = "plan" | "question";

export function pendingCardPermission(agentId: string, agent?: PaseoAgent | null): PendingCardPermission | null {
  if (agent?.id !== agentId || agent.archivedAt || agent.status === "closed") return null;
  const request = agent.pendingPermissions?.find(({ kind }) => kind === "plan" || kind === "question");
  return request?.kind === "plan" || request?.kind === "question" ? request.kind : null;
}

interface NoticeProps {
  openAgent?: () => void;
  tokens: ExtendedThemeTokens;
  t: Translate;
}

export function LiveAnswerCardPendingPermission({ agentId, serverId, ...props }: NoticeProps & {
  agentId: string;
  serverId?: string;
}) {
  const { agents } = usePaseo();
  const [pending, setPending] = React.useState<{ agentId: string; serverId?: string; kind: PendingCardPermission } | null>(null);
  React.useEffect(() => {
    let active = true;
    let receivedUpdate = false;
    let unsubscribe: (() => void) | undefined;
    const publish = (agent?: PaseoAgent | null) => {
      if (!active) return;
      const kind = pendingCardPermission(agentId, agent);
      setPending(previous => kind === null ? null
        : previous?.agentId === agentId && previous.serverId === serverId && previous.kind === kind
          ? previous : { agentId, serverId, kind });
    };
    try {
      const handle = agents.ref(serverId ? { kind: "agent", key: agentId, hostId: serverId, id: agentId } : agentId);
      unsubscribe = handle.subscribe?.(update => {
        if (update.kind === "remove" && update.agentId === agentId) {
          receivedUpdate = true;
          publish();
        } else if (update.kind === "upsert" && update.agent.id === agentId) {
          receivedUpdate = true;
          publish(update.agent);
        }
      });
      void handle.refresh?.().then(result => {
        if (!receivedUpdate) publish(result?.agent);
      }).catch(() => {});
    } catch {
      // The card still works if the host cannot read pending permissions.
    }
    return () => { active = false; unsubscribe?.(); };
  }, [agents, agentId, serverId]);

  if (!pending || pending.agentId !== agentId || pending.serverId !== serverId) return null;
  return <AnswerCardPendingPermission kind={pending.kind} {...props} />;
}

export function AnswerCardPendingPermission({ kind, openAgent, tokens, t }: NoticeProps & { kind: PendingCardPermission | null }) {
  if (!kind) return null;
  const text = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12), lineHeight: tokens.fs(16) };
  const label = t(kind === "plan" ? "answerCard.pendingPlan" : "answerCard.pendingQuestion");
  return <View testID="option-pending-permission" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>
    <Text style={{ ...text, flexShrink: 1 }}>{t("answerCard.pendingPermission", { kind: label })}</Text>
    {openAgent ? <Pressable testID="option-pending-permission-open" accessibilityRole="button" onPress={openAgent}
      style={{ minHeight: 44, justifyContent: "center" }}>
      <Text style={{ ...text, color: tokens.accent, textDecorationLine: "underline" }}>{t("myMessages.unanswered.approvalOpen")}</Text>
    </Pressable> : null}
  </View>;
}
