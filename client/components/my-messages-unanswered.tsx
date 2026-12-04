import React from "react";
import { Pressable, Text, View } from "react-native";
import { unansweredTitlePreview } from "../../shared/unanswered-questions";
import { countableUnansweredRows } from "../unanswered-badges";
import { waitAge, waitIsLong } from "../answer-wait";
import { currentTimers, nowMs } from "../my-messages-clock";
import {
  createMyMessagesUnansweredFeed,
  emptyUnansweredSnapshot,
  type UnansweredSnapshot,
} from "../my-messages-unanswered-feed";
import {
  optionSessionVersion,
  subscribeOptionSession,
} from "../option-session";
import {
  getEnhancerPreferences,
  snoozeQuestionNudges,
  subscribeEnhancerPreferences,
} from "../preferences";
import { localDateKey } from "../../shared/local-day";
import type { Translate } from "../translation";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * Waiting conversations: unanswered lettered questions and pending host approvals.
 *
 * The block sits at the top of "What I said", under the search box. The rules that decide a
 * row are in `shared/unanswered-questions.ts`; this module applies the two states only the
 * client knows - a card dismissed with "Not options" and a card still counting down before
 * its answer leaves - and draws the rows. It subscribes to the answer-card sessions so a
 * countdown or dismissal is reflected at once, and runs its own one-minute clock so the
 * wait label and its thirty-minute emphasis move while the page stays open.
 *
 * Visibility follows rule 5: rows, an unchecked conversation, a partial directory, a failed
 * read or a stale refresh draw the block. With no rows and nothing unfinished it is absent;
 * with no rows but something unfinished it is one sentence. Default is expanded with at most
 * five rows; "N more" opens the rest. The header folds the whole block.
 */

export const UNANSWERED_VISIBLE_ROWS = 5;
const WAIT_TICK_MS = 60_000;

export function formatWaitText(t: Translate, at: number, now: number = nowMs()): string | null {
  const age = waitAge(at, now);
  if (!age) return null;
  if (age.unit === "lessThanMinute") return t("answerCard.waitedLessThanMinute");
  if (age.unit === "minutes") return t("answerCard.waitedMinutes", { minutes: age.value });
  if (age.unit === "hours") return t("answerCard.waitedHours", { hours: age.value });
  return t("answerCard.waitedDays", { days: age.value });
}

export interface MyMessagesUnansweredProps {
  feed: ReturnType<typeof createMyMessagesUnansweredFeed>;
  tokens: ExtendedThemeTokens;
  t: Translate;
  compact: boolean;
  /** Opens the conversation; the caller supplies the same opener the day rows use. */
  openAgent?: (agentId: string) => void;
  /** Fallback when the host has no navigation: copy the first question's full title. */
  onCopyFallback?: (text: string) => void;
}

export function MyMessagesUnanswered({ feed, tokens, t, compact, openAgent, onCopyFallback }: MyMessagesUnansweredProps) {
  const [snapshot, setSnapshot] = React.useState<UnansweredSnapshot>(() => emptyUnansweredSnapshot());
  const [open, setOpen] = React.useState(true);
  const [showAll, setShowAll] = React.useState(false);
  const [now, setNow] = React.useState(() => nowMs());
  const wasVisible = React.useRef(false);
  // Any answer-card change (draft, dismissal, countdown, send) re-renders the block at once;
  // the version is the cached snapshot `useSyncExternalStore` compares. A snooze is also a
  // preference change, so the row label follows it without waiting for the next poll.
  React.useSyncExternalStore(subscribeOptionSession, optionSessionVersion, optionSessionVersion);
  React.useSyncExternalStore(subscribeEnhancerPreferences, getEnhancerPreferences, getEnhancerPreferences);

  React.useEffect(() => {
    const session = feed.mount({ publish: setSnapshot });
    return () => session.stop();
  }, [feed]);

  const rows = snapshot.status === "unsupported" ? [] : countableUnansweredRows(snapshot.rows);
  const approvals = snapshot.permissions ?? [];
  const entries = [
    ...rows.map(row => ({ kind: "question" as const, row, at: row.askedAt })),
    ...approvals.map(row => ({ kind: "approval" as const, row, at: row.since ?? Infinity })),
  ];
  if (approvals.length > 0) entries.sort((left, right) => {
    if (left.at !== right.at) return left.at - right.at;
    if (left.kind !== "approval" || right.kind !== "approval") return 0;
    return left.row.agentId < right.row.agentId ? -1 : left.row.agentId > right.row.agentId ? 1 : 0;
  });
  const uncheckedCount = snapshot.unchecked.length;
  const partial = snapshot.directoryPartial;
  const failed = snapshot.status === "error";
  const unfinished = uncheckedCount > 0 || partial || failed;
  const stale = snapshot.stale;
  const visible = snapshot.status !== "unsupported" && (entries.length > 0 || unfinished || stale);
  // A block that was hidden while the clock moved must show the real age on the first frame
  // it is visible again, not the mount-time value; later frames use the one-minute state.
  const displayNow = visible && !wasVisible.current ? nowMs() : now;
  wasVisible.current = visible;

  // One slow tick keeps the waited time and its thirty-minute emphasis moving. It runs only
  // while the block is visible, so a hidden block schedules nothing.
  React.useEffect(() => {
    if (!visible) return;
    setNow(nowMs());
    const timers = currentTimers();
    let handle: unknown = null;
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      setNow(nowMs());
      handle = timers.set(tick, WAIT_TICK_MS);
    };
    handle = timers.set(tick, WAIT_TICK_MS);
    return () => {
      stopped = true;
      if (handle !== null) timers.clear(handle);
    };
  }, [visible]);

  // A new answer can shrink the list below the "show all" threshold; the extra state must not
  // survive into a different set of rows.
  React.useEffect(() => { setShowAll(false); }, [snapshot.rows.length, approvals.length]);

  if (!visible) return null;

  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const small = { ...muted, fontSize: tokens.fs(11) };
  const warning = { ...muted, color: tokens.warning };
  const danger = { ...muted, color: tokens.danger };
  const button = { paddingVertical: compact ? 10 : 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: tokens.border };
  const blockStyle = {
    gap: 6, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8,
    backgroundColor: tokens.surface1, borderWidth: 1, borderColor: tokens.borderSubtle,
  };

  if (entries.length === 0) {
    // No rows and something unfinished: one sentence, no header and no list. A failed read
    // comes first, then a stale refresh, then the count of unchecked conversations when it
    // is known; a partial directory is the generic fallback.
    const notice = failed
      ? t("myMessages.unanswered.failed")
      : stale
        ? t("myMessages.unanswered.stale")
        : uncheckedCount > 0
          ? uncheckedCount === 1
            ? t("myMessages.unanswered.incompleteOne")
            : t("myMessages.unanswered.incomplete", { count: uncheckedCount })
          : t("myMessages.unanswered.partial");
    return (
      <View testID="my-messages-unanswered" style={blockStyle}>
        <Text
          testID={stale && !failed ? "my-messages-unanswered-stale" : "my-messages-unanswered-incomplete"}
          accessibilityRole="alert"
          style={stale ? danger : warning}
        >
          {notice}
        </Text>
      </View>
    );
  }

  const shown = showAll ? entries : entries.slice(0, UNANSWERED_VISIBLE_ROWS);
  const hiddenCount = entries.length - shown.length;
  const today = localDateKey(displayNow);
  const snoozes = getEnhancerPreferences().questionNudgeSnoozes ?? [];
  const title = approvals.length > 0
    ? t("myMessages.unanswered.waiting", { count: new Set(entries.map(entry => entry.row.agentId)).size })
    : rows.length === 1
    ? t("myMessages.unanswered.titleOne")
    : t("myMessages.unanswered.title", { count: rows.length });

  return (
    <View testID="my-messages-unanswered" style={blockStyle}>
      <Pressable
        testID="my-messages-unanswered-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={title}
        accessibilityHint={approvals.length > 0
          ? open ? t("myMessages.unanswered.collapseWaiting") : t("myMessages.unanswered.expandWaiting")
          : open ? t("myMessages.unanswered.collapse") : t("myMessages.unanswered.expand")}
        onPress={() => setOpen(value => !value)}
        style={{ flexDirection: "row", alignItems: "center", gap: 6, minHeight: compact ? 44 : undefined }}
      >
        <Text style={{ ...body, fontWeight: "600", flex: 1 }} numberOfLines={1}>
          {open ? "▾ " : "▸ "}{title}
        </Text>
      </Pressable>
      {open ? (
        <>
          <View style={{ gap: 6 }}>
            {shown.map(entry => {
              const { row } = entry;
              const conversation = row.title?.trim() ? row.title : t("myMessages.screenUntitled");
              if (entry.kind === "approval") {
                const { toolName, since, agentId } = entry.row;
                const label = toolName
                  ? t("myMessages.unanswered.approvalTool", { tool: toolName })
                  : t("myMessages.unanswered.approval");
                const waitText = (since === null ? null : formatWaitText(t, since, displayNow))
                  ?? t("myMessages.unanswered.approvalWaitUnknown");
                const waitLong = since !== null && waitIsLong(since, displayNow);
                return (
                  <Pressable
                    key={`approval:${agentId}`}
                    testID="my-messages-unanswered-approval"
                    accessibilityRole="button"
                    accessibilityLabel={`${conversation}, ${label}, ${waitText}`}
                    accessibilityHint={openAgent ? t("myMessages.screenOpenHint") : undefined}
                    disabled={!openAgent}
                    onPress={openAgent ? () => openAgent(agentId) : undefined}
                    style={{ paddingVertical: 7, paddingHorizontal: 8, borderRadius: 8, backgroundColor: tokens.surface0, gap: 3 }}
                  >
                    <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                      <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>{conversation}</Text>
                      <Text style={waitLong ? { ...danger, fontWeight: "600" } : small}>{waitText}</Text>
                    </View>
                    <Text style={body} numberOfLines={1}>{label}</Text>
                  </Pressable>
                );
              }
              const { row: question } = entry;
              const firstQuestionFull = question.firstQuestionTitle.trim() || t("myMessages.unanswered.untitledQuestion");
              const firstQuestion = unansweredTitlePreview(firstQuestionFull);
              const countText = question.questionCount === 1
                ? t("myMessages.unanswered.questionsOne")
                : t("myMessages.unanswered.questions", { count: question.questionCount });
              const waitText = formatWaitText(t, question.askedAt, displayNow);
              const waitLong = waitIsLong(question.askedAt, displayNow);
              const openConversation = openAgent && (() => openAgent(question.agentId));
              // Rule 13: the snooze is per workspace and per local day; a row without a
              // workspace id cannot be muted, so no control is drawn.
              const snoozed = Boolean(question.workspaceId)
                && snoozes.some(entry => entry.workspaceId === question.workspaceId && entry.day === today);
              return (
                <Pressable
                  key={`${question.agentId}:${question.askedAt}`}
                  testID="my-messages-unanswered-row"
                  accessibilityRole="button"
                  accessibilityLabel={`${conversation}, ${countText}${waitText ? `, ${waitText}` : ""}`}
                  accessibilityHint={openConversation ? t("myMessages.screenOpenHint") : undefined}
                  onPress={() => {
                    if (openConversation) openConversation();
                    else onCopyFallback?.(firstQuestionFull);
                  }}
                  style={{ paddingVertical: 7, paddingHorizontal: 8, borderRadius: 8, backgroundColor: tokens.surface0, gap: 3 }}
                >
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                    <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>{conversation}</Text>
                    {waitText ? (
                      <Text
                        testID="my-messages-unanswered-wait"
                        style={waitLong ? { ...danger, fontWeight: "600" } : small}
                      >
                        {waitText}
                      </Text>
                    ) : null}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                    <Text style={{ ...body, flex: 1 }} numberOfLines={1}>{firstQuestion}</Text>
                    <Text style={small}>{countText}</Text>
                    {question.workspaceId ? (
                      <Pressable
                        testID="my-messages-unanswered-snooze"
                        accessibilityRole="button"
                        accessibilityLabel={snoozed
                          ? t("myMessages.unanswered.snoozed")
                          : t("myMessages.unanswered.snooze")}
                        accessibilityState={{ disabled: snoozed }}
                        disabled={snoozed}
                        onPress={(event) => {
                          // The row itself opens the conversation; the snooze must not.
                          event?.stopPropagation?.();
                          if (!question.workspaceId) return;
                          void snoozeQuestionNudges(question.workspaceId, localDateKey(nowMs()));
                        }}
                        style={{ ...button, paddingVertical: compact ? 8 : 3, paddingHorizontal: 8 }}
                      >
                        <Text style={small}>
                          {snoozed
                            ? t("myMessages.unanswered.snoozed")
                            : t("myMessages.unanswered.snooze")}
                        </Text>
                      </Pressable>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
          {hiddenCount > 0 ? (
            <Pressable
              testID="my-messages-unanswered-more"
              accessibilityRole="button"
              onPress={() => setShowAll(true)}
              style={{ ...button, alignSelf: "flex-start" }}
            >
              <Text style={body}>{t("myMessages.unanswered.more", { count: hiddenCount })}</Text>
            </Pressable>
          ) : null}
          {showAll && entries.length > UNANSWERED_VISIBLE_ROWS ? (
            <Pressable
              testID="my-messages-unanswered-less"
              accessibilityRole="button"
              onPress={() => setShowAll(false)}
              style={{ ...button, alignSelf: "flex-start" }}
            >
              <Text style={body}>{t("myMessages.unanswered.showLess")}</Text>
            </Pressable>
          ) : null}
          {stale ? (
            <Text testID="my-messages-unanswered-stale" accessibilityRole="alert" style={warning}>
              {t("myMessages.unanswered.stale")}
            </Text>
          ) : null}
          {uncheckedCount > 0 ? (
            <Text testID="my-messages-unanswered-incomplete" accessibilityRole="alert" style={warning}>
              {uncheckedCount === 1
                ? t("myMessages.unanswered.incompleteOne")
                : t("myMessages.unanswered.incomplete", { count: uncheckedCount })}
            </Text>
          ) : null}
          {uncheckedCount === 0 && partial ? (
            <Text testID="my-messages-unanswered-incomplete" accessibilityRole="alert" style={warning}>
              {t("myMessages.unanswered.partial")}
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
