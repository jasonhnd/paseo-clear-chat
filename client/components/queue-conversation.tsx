import React from "react";
import { Pressable, Text, View } from "react-native";
import * as HostUi from "@getpaseo/plugin/client/ui";
import { useTranslation } from "@getpaseo/plugin/client";
import { messages } from "../messages";
import type { ExtendedThemeTokens } from "./theme-tokens";

const touch = { minHeight: 44, minWidth: 44, paddingHorizontal: 10, justifyContent: "center" as const };

/** Below this width the queue keeps one column and the card opens the conversation as a sheet. */
export const QUEUE_CONVERSATION_MIN_WIDTH = 1100;

type HostAgentChatProps = {
  agentId: string;
  hostId?: string;
  composer?: false | { controls?: "all" | "none"; placeholder?: string };
  testID?: string;
};

/** The host exports AgentChat from 0.20.0 on; older hosts leave the export undefined. */
export function hostAgentChat(): React.ComponentType<HostAgentChatProps> | null {
  const exported = (HostUi as { AgentChat?: unknown }).AgentChat;
  return typeof exported === "function" ? exported as React.ComponentType<HostAgentChatProps> : null;
}

/** True when this host can draw a conversation at all; the queue hides every entry point otherwise. */
export function queueConversationAvailable(): boolean {
  return hostAgentChat() !== null;
}

/**
 * The current card's conversation, read only. The host's own AgentChat draws it; the
 * component is looked up on the module object so a host without it never fails to load.
 * `conversationKey` is the card's identity, so a new reply remounts the panel instead of
 * leaving the previous conversation under the card.
 */
export function QueueConversation({ hostId, agentId, conversationKey, tokens, onHide, testID = "answer-queue-conversation" }: {
  hostId: string;
  agentId: string;
  conversationKey: string;
  tokens: ExtendedThemeTokens;
  onHide?(): void;
  testID?: string;
}) {
  const { t } = useTranslation(messages);
  const AgentChat = hostAgentChat();
  if (!AgentChat) return null;
  const muted = { color: tokens.foregroundMuted, fontSize: tokens.fs(13), fontFamily: tokens.fontUi };
  return <View testID={testID} style={{ flex: 1, minHeight: 0, minWidth: 0, gap: 8,
    borderLeftWidth: onHide ? 0 : 1, borderLeftColor: tokens.surface2, paddingLeft: onHide ? 0 : 12 }}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
      <Text style={muted} numberOfLines={1}>{t("answerQueue.conversation")}</Text>
      {onHide ? <Pressable testID="answer-queue-conversation-hide" accessibilityRole="button" onPress={onHide} style={touch}>
        <Text style={muted}>{t("answerQueue.hideConversation")}</Text>
      </Pressable> : null}
    </View>
    <View style={{ flex: 1, minHeight: 0 }}>
      <AgentChat key={conversationKey} agentId={agentId} hostId={hostId} composer={false} testID="answer-queue-agent-chat" />
    </View>
  </View>;
}
