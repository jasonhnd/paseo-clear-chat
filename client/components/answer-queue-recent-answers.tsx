import React from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useAgent, usePaseo } from "@getpaseo/plugin/client";
import { answerOutcomeCopy } from "../answer-outcome-copy";
import {
  forgetQueueAnswerReceipts, formatReceiptTime, lastActivityTime, observeQueueAnswerReceipt,
  retainQueueAnswerReceipts, useAnswerQueueReceipt, type AnswerQueueReceipt,
} from "../answer-receipt";
import { useEnhancerPreferences } from "../preferences";
import { agentTimelineGeneration } from "../answer-feed";
import { confirmRecentAnswerCurrent, retainRecentAnswerWatch, useRecentAnswerWatchLatest } from "../recent-answer-freshness";
import { latestAssistantReplyAt, openAnswerFollowup, useLatestAssistantReplyAt, useOptionSession, canFollowUpOnAnswer } from "../option-session";
import type { Translate } from "../translation";
import type { ExtendedThemeTokens } from "./theme-tokens";
import { OptionCard } from "./option-card";

/** One answer the queue sent during this visit; it lives only in the queue's memory. */
export interface RecentAnswer {
  agentId: string;
  at: number;
  title: string;
  /** Local time the send started, taken from the card's own sent record. */
  sentAt: number;
}

const touch = { minHeight: 44, minWidth: 44, paddingHorizontal: 8, justifyContent: "center" as const };

/**
 * One press intent for the whole queue block. A press on any row (Change answer or Open
 * conversation) retires every earlier pending press, so a late read cannot navigate away,
 * open an editor, or rewrite freshness on behalf of an operation the user has left behind.
 */
interface PressIntent { alive: boolean }
interface PressIntents { current: PressIntent | null }

function claimPressIntent(intents: PressIntents): PressIntent {
  const token: PressIntent = { alive: true };
  if (intents.current) intents.current.alive = false;
  intents.current = token;
  return token;
}

function pressIntentIsCurrent(intents: PressIntents, token: PressIntent): boolean {
  return token.alive && intents.current === token;
}

/** The receipt sentence in the queue's row; the phase names are the composer receipt's. */
function receiptLabel(receipt: AnswerQueueReceipt, t: Translate, at: number): string {
  if (receipt.outcome) {
    const copy = answerOutcomeCopy(receipt.outcome);
    return t(copy[0], copy[1]);
  }
  if (receipt.phase === "picked-up") {
    return t("answerCard.receiptPickedUp", { time: formatReceiptTime(receipt.pickedUpAt ?? at) });
  }
  if (receipt.phase === "quiet") return t("answerCard.receiptQuiet");
  if (receipt.phase === "error") return t("answerCard.receiptError");
  if (receipt.phase === "closed") return t("answerCard.receiptClosed");
  return t("answerCard.receiptSent");
}

/**
 * The status sentences that already name a clock time: the pickup sentence and a
 * completed turn's summary. The row draws its own send time only when the sentence
 * beside it does not, so one row never shows two times.
 */
function labelNamesTime(receipt: AnswerQueueReceipt): boolean {
  if (receipt.phase === "picked-up") return true;
  return receipt.phase === "outcome" && receipt.outcome?.kind === "completed";
}

function RecentAnswerRow({ entry, tokens, t, openAgent, serverId, intents }: {
  entry: RecentAnswer;
  tokens: ExtendedThemeTokens;
  t: Translate;
  openAgent?(agentId: string): void;
  serverId?: string;
  intents: PressIntents;
}) {
  const { agentId, at, title, sentAt } = entry;
  const api = usePaseo();
  // A press belongs to the whole queue visit: a later press anywhere retires it, and
  // unmounting the row (or the block) retires its own pending press.
  const alive = React.useRef(true);
  const pressToken = React.useRef<PressIntent | null>(null);
  React.useEffect(() => () => {
    alive.current = false;
    if (pressToken.current) pressToken.current.alive = false;
  }, []);
  React.useEffect(() => retainRecentAnswerWatch(agentId, api), [agentId, api]);
  const watchedLatest = useRecentAnswerWatchLatest(agentId);
  const session = useOptionSession(agentId, at);
  const latestReply = useLatestAssistantReplyAt(agentId);
  // One primitive selector: status and activity together, so an unchanged agent does not
  // re-run the observation on every redraw.
  const activity = useAgent(agentId, agent => `${agent.status ?? ""}\u0000${agent.lastActivityAt ?? ""}`);
  const [status, activityAt] = activity === null ? ["", ""] : activity.split("\u0000");
  const lastActivityAt = lastActivityTime(activityAt || null);
  const outcome = session?.sentOutcome;
  React.useEffect(() => {
    observeQueueAnswerReceipt({
      agentId, at, sendState: "sent", sentAt: session?.sentAt ?? sentAt,
      status: status || null, lastActivityAt, outcome,
    });
  }, [agentId, at, sentAt, session?.sentAt, status, lastActivityAt, outcome]);
  const receipt = useAnswerQueueReceipt(agentId, at);
  // Change answer needs a completed tail read that still names this card. Unknown and
  // replaced both mean the row keeps one way back to the conversation instead.
  // Current needs the live page itself to name this card; replaced needs a newer reply the
  // cache or the page saw. A cached card alone is never proof.
  const freshness: "unknown" | "current" | "replaced" = latestReply !== null && latestReply > at
    ? "replaced" : watchedLatest === at ? "current" : "unknown";
  const replaced = freshness === "replaced";
  const canChange = freshness === "current" && !session?.postSend && canFollowUpOnAnswer(agentId, at, status || null);
  // A reply that arrived after the send is the proof the answer landed; the composer's
  // receipt withdraws "Sent" in the same case, so the row must not keep saying it.
  const staleSent = replaced && receipt?.phase === "sent";
  const label = receipt && receipt.statusVisible && !staleSent ? receiptLabel(receipt, t, at) : null;
  // A sentence that already carries the time replaces the row's own send time; a bare
  // Sent or quiet line keeps it. After a pickup sentence leaves, the send time returns.
  const showSentTime = !(receipt !== null && label !== null && labelNamesTime(receipt));
  const muted = { color: tokens.foregroundMuted, fontSize: tokens.fs(13), fontFamily: tokens.fontUi };
  const action = { ...muted, color: tokens.accent };
  return <View testID="answer-queue-recent-row" style={{ gap: 2, paddingVertical: 4 }}>
    <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
      <Text testID="answer-queue-recent-name" numberOfLines={1} style={{ flexShrink: 1, color: tokens.foreground, fontSize: tokens.fs(15), fontFamily: tokens.fontUi }}>{title}</Text>
      {label !== null ? <Text testID="answer-queue-recent-status" accessibilityLiveRegion="polite" style={muted}>{label}</Text> : null}
      {showSentTime ? <Text testID="answer-queue-recent-time" style={muted}>{formatReceiptTime(sentAt)}</Text> : null}
      <View style={{ flexDirection: "row", alignItems: "center", gap: 2, marginLeft: "auto" }}>
        {canChange ? <Pressable testID="answer-queue-recent-change" accessibilityRole="button"
          onPress={() => { void (async () => {
            const token = claimPressIntent(intents);
            pressToken.current = token;
            const mine = () => alive.current && pressIntentIsCurrent(intents, token);
            const pressGeneration = agentTimelineGeneration(agentId);
            const state = await confirmRecentAnswerCurrent(agentId, at, api, mine);
            // The row left, or a newer press anywhere took over while this read was in flight.
            if (!mine()) return;
            // A reply published after the press snapshot withdraws the edit even when the
            // tail page still names the card.
            const stillLatest = latestAssistantReplyAt(agentId) === at;
            // The same generation this press started under must still be current here: an
            // invalidation delivered after the helper's check cannot open the retired editor.
            const sameGeneration = agentTimelineGeneration(agentId) === pressGeneration;
            if (state === "current" && sameGeneration && stillLatest && openAnswerFollowup(agentId, at, "change")) return;
            openAgent?.(agentId);
          })(); }} style={touch}>
          <Text style={action}>{t("answerCard.followupChange")}</Text>
        </Pressable> : null}
        {openAgent ? <Pressable testID="answer-queue-recent-open" accessibilityRole="button" onPress={() => {
          // Opening a conversation is also an operation: it retires any pending Change press.
          claimPressIntent(intents);
          openAgent(agentId);
        }} style={touch}>
          <Text style={action}>{t("answerCard.receiptOpen")}</Text>
        </Pressable> : null}
      </View>
    </View>
    {session?.postSend?.kind === "change" && freshness === "current" ? <View testID="answer-queue-recent-card">
      <OptionCard agentId={agentId} serverId={serverId} at={at} tokens={tokens} surface="timeline" />
    </View> : null}
  </View>;
}

/**
 * The "Just answered" block under the queue list.
 *
 * It holds up to five cards this visit sent, oldest first, and only in memory: leaving the
 * queue drops them and `forgetQueueAnswerReceipts` stops their observation. The status
 * sentences are the composer receipt's, so the two surfaces never say different things;
 * only a picked-up sentence is withdrawn after its ten seconds while the row stays.
 */
export function RecentAnswers({ entries, tokens, t, openAgent, serverId, maxHeight }: {
  entries: readonly RecentAnswer[];
  tokens: ExtendedThemeTokens;
  t: Translate;
  openAgent?(agentId: string): void;
  serverId?: string;
  /** The queue caps the block so it cannot take the card area's height away. */
  maxHeight?: number;
}) {
  const preferences = useEnhancerPreferences();
  const showReceipt = preferences.showAnswerReceipt !== false;
  // One intent slot for the block: every row's press competes for the same ownership.
  const intents = React.useRef<PressIntents>({ current: null });
  // The observation follows the block: a card pushed out of the five is not watched, and
  // with the receipt setting off nothing is watched or drawn at all.
  const trackedKeys = entries.map(entry => `${entry.agentId}\u0000${entry.at}`).join("\u0001");
  React.useEffect(() => {
    if (!showReceipt) { forgetQueueAnswerReceipts(); return; }
    retainQueueAnswerReceipts(entries);
  }, [showReceipt, trackedKeys]);
  React.useEffect(() => () => { forgetQueueAnswerReceipts(); }, []);
  if (!showReceipt || entries.length === 0) return null;
  return <ScrollView testID="answer-queue-recent" nestedScrollEnabled
    style={{ flexGrow: 0, flexShrink: 0, ...(maxHeight ? { maxHeight } : {}) }} contentContainerStyle={{ gap: 2 }}>
    <Text testID="answer-queue-recent-title" accessibilityRole="header" style={{ color: tokens.foregroundMuted, fontSize: tokens.fs(13), fontFamily: tokens.fontUi }}>
      {t("answerQueue.recentAnswers")}
    </Text>
    {entries.map(entry => <RecentAnswerRow key={`${entry.agentId}\u0000${entry.at}`}
      entry={entry} tokens={tokens} t={t} openAgent={openAgent} serverId={serverId} intents={intents.current} />)}
  </ScrollView>;
}
