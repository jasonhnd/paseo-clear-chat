import React from "react";
import { Pressable, Text, View } from "react-native";
import { unansweredTitlePreview, type UnansweredQuestionRow } from "../../shared/unanswered-questions";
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
 * "Unanswered questions": the conversations whose latest agent reply asked lettered
 * questions and has not been answered since.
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

interface DisplayRow {
  agentId: string;
  title: string | null;
  row?: UnansweredQuestionRow;
  depth: number;
}

/** A parent with no visible question supplies a heading, never a counted or pressable row. */
function nestedUnansweredRows(rows: readonly UnansweredQuestionRow[]): DisplayRow[] {
  const byId = new Map<string, DisplayRow>();
  const children = new Map<string, DisplayRow[]>();
  for (const row of rows) {
    if (row.parent && !byId.has(row.parent.agentId)) {
      byId.set(row.parent.agentId, { ...row.parent, depth: 0 });
    }
    byId.set(row.agentId, { agentId: row.agentId, title: row.title, row, depth: 0 });
  }
  for (const entry of byId.values()) {
    const parentId = entry.row?.parent?.agentId;
    if (!parentId) continue;
    const siblings = children.get(parentId) ?? [];
    if (siblings.length === 0) children.set(parentId, siblings);
    siblings.push(entry);
  }
  const display: DisplayRow[] = [];
  const append = (entry: DisplayRow, depth: number) => {
    display.push({ ...entry, depth });
    for (const child of children.get(entry.agentId) ?? []) append(child, depth + 1);
  };
  for (const entry of byId.values()) {
    if (!entry.row?.parent) append(entry, 0);
  }
  return display;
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
  const uncheckedCount = snapshot.unchecked.length;
  const partial = snapshot.directoryPartial;
  const failed = snapshot.status === "error";
  const unfinished = uncheckedCount > 0 || partial || failed;
  const stale = snapshot.stale;
  const visible = snapshot.status !== "unsupported" && (rows.length > 0 || unfinished || stale);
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
  React.useEffect(() => { setShowAll(false); }, [snapshot.rows.length]);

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

  if (rows.length === 0) {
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

  // Build the nested view from every row first: a parent that has its own question must not
  // become a heading just because its row is below the preview limit. The preview then cuts
  // the display list, headings included, so expanding never draws the parent twice.
  const display = nestedUnansweredRows(rows);
  const shown = showAll ? display : display.slice(0, UNANSWERED_VISIBLE_ROWS);
  const hiddenCount = display.length - shown.length;
  const today = localDateKey(displayNow);
  const snoozes = getEnhancerPreferences().questionNudgeSnoozes ?? [];
  const title = rows.length === 1
    ? t("myMessages.unanswered.titleOne")
    : t("myMessages.unanswered.title", { count: rows.length });

  return (
    <View testID="my-messages-unanswered" style={blockStyle}>
      <Pressable
        testID="my-messages-unanswered-toggle"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={title}
        accessibilityHint={open ? t("myMessages.unanswered.collapse") : t("myMessages.unanswered.expand")}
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
            {shown.map(({ agentId, title, row, depth }) => {
              const name = title?.trim() ? title : t("myMessages.screenUntitled");
              if (!row) return (
                <Text key={agentId} testID="my-messages-unanswered-parent" accessibilityRole="header"
                  style={{ ...muted, fontWeight: "600", paddingHorizontal: 8 }} numberOfLines={1}>
                  {name}
                </Text>
              );
              const conversation = row.parent ? t("myMessages.unanswered.subAgent", { title: name }) : name;
              const firstQuestionFull = row.firstQuestionTitle.trim() || t("myMessages.unanswered.untitledQuestion");
              const firstQuestion = unansweredTitlePreview(firstQuestionFull);
              const countText = row.questionCount === 1
                ? t("myMessages.unanswered.questionsOne")
                : t("myMessages.unanswered.questions", { count: row.questionCount });
              const waitText = formatWaitText(t, row.askedAt, displayNow);
              const waitLong = waitIsLong(row.askedAt, displayNow);
              const openConversation = openAgent && (() => openAgent(row.agentId));
              // Rule 13: the snooze is per workspace and per local day; a row without a
              // workspace id cannot be muted, so no control is drawn.
              const snoozed = Boolean(row.workspaceId)
                && snoozes.some(entry => entry.workspaceId === row.workspaceId && entry.day === today);
              return (
                <Pressable
                  key={`${row.agentId}:${row.askedAt}`}
                  testID="my-messages-unanswered-row"
                  accessibilityRole="button"
                  accessibilityLabel={`${conversation}, ${countText}${waitText ? `, ${waitText}` : ""}`}
                  accessibilityHint={openConversation ? t("myMessages.screenOpenHint") : undefined}
                  onPress={() => {
                    if (openConversation) openConversation();
                    else onCopyFallback?.(firstQuestionFull);
                  }}
                  style={{ paddingVertical: 7, paddingHorizontal: 8, borderRadius: 8, backgroundColor: tokens.surface0, gap: 3,
                    ...(depth > 0 ? { marginStart: Math.min(depth, 3) * 12 } : {}) }}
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
                    {row.workspaceId ? (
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
                          if (!row.workspaceId) return;
                          void snoozeQuestionNudges(row.workspaceId, localDateKey(nowMs()));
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
          {showAll && display.length > UNANSWERED_VISIBLE_ROWS ? (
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
