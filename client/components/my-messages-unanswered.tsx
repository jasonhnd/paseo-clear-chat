import React from "react";
import { Pressable, Text, View } from "react-native";
import type { UnansweredQuestionRow } from "../../shared/unanswered-questions";
import {
  unansweredTitlePreview,
  visibleUnansweredRows,
  type UnansweredCardKey,
} from "../../shared/unanswered-questions";
import { waitAge, waitIsLong } from "../answer-wait";
import { nowMs } from "../my-messages-clock";
import {
  createMyMessagesUnansweredFeed,
  emptyUnansweredSnapshot,
  type UnansweredSnapshot,
} from "../my-messages-unanswered-feed";
import { listOptionSessions } from "../option-session";
import { getEnhancerPreferences } from "../preferences";
import type { Translate } from "../translation";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * "Unanswered questions": the conversations whose latest agent reply asked lettered
 * questions and has not been answered since.
 *
 * The block sits at the top of "What I said", under the search box, and hides itself when
 * there are no rows. The rules that decide a row are in `shared/unanswered-questions.ts`;
 * this module applies the two states only the client knows - a card dismissed with "Not
 * options" and a card still counting down before its answer leaves - and draws the rows.
 *
 * Default is expanded with at most five rows; "N more" opens the rest. The header folds the
 * whole block. Waiting time uses the answer card's own clock and copy, including its
 * thirty-minute emphasis.
 */

export const UNANSWERED_VISIBLE_ROWS = 5;

/** The send lifecycle states that mean a card's answer is already on its way. */
function cardIsSending(row: UnansweredQuestionRow): boolean {
  return listOptionSessions(row.agentId).some(session => session.at === row.askedAt
    // A live undo countdown holds a deadline; a countdown a reload stopped holds none and
    // nothing will leave, so that card is waiting again. `sending` is the answer leaving or
    // being checked against the timeline.
    && (session.holdUntil !== null || session.sendState === "sending"));
}

function excludedRows(rows: readonly UnansweredQuestionRow[]): UnansweredQuestionRow[] {
  const dismissed = getEnhancerPreferences().dismissedOptionReplies;
  const pending: UnansweredCardKey[] = [];
  for (const row of rows) {
    if (cardIsSending(row)) pending.push({ agentId: row.agentId, at: row.askedAt });
  }
  return visibleUnansweredRows(rows, dismissed, pending);
}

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
  now?: number;
  /** Opens the conversation; the caller supplies the same opener the day rows use. */
  openAgent?: (agentId: string) => void;
  /** Fallback when the host has no navigation: copy the first question's title. */
  onCopyFallback?: (text: string) => void;
}

export function MyMessagesUnanswered({ feed, tokens, t, compact, now, openAgent, onCopyFallback }: MyMessagesUnansweredProps) {
  const [snapshot, setSnapshot] = React.useState<UnansweredSnapshot>(() => emptyUnansweredSnapshot());
  const [open, setOpen] = React.useState(true);
  const [showAll, setShowAll] = React.useState(false);

  React.useEffect(() => {
    const session = feed.mount({ publish: setSnapshot });
    return () => session.stop();
  }, [feed]);

  // A new answer can shrink the list below the "show all" threshold; the extra state must not
  // survive into a different set of rows.
  React.useEffect(() => { setShowAll(false); }, [snapshot.rows.length]);

  if (snapshot.status === "unsupported") return null;
  const rows = excludedRows(snapshot.rows);
  if (rows.length === 0) return null;

  const shown = showAll ? rows : rows.slice(0, UNANSWERED_VISIBLE_ROWS);
  const hiddenCount = rows.length - shown.length;
  const incomplete = snapshot.unchecked.length > 0 || snapshot.directoryPartial;
  const body = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14) };
  const muted = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12) };
  const small = { ...muted, fontSize: tokens.fs(11) };
  const warning = { ...muted, color: tokens.warning };
  const button = { paddingVertical: compact ? 10 : 6, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: tokens.border };
  const clock = now ?? nowMs();
  const title = rows.length === 1
    ? t("myMessages.unanswered.titleOne")
    : t("myMessages.unanswered.title", { count: rows.length });

  return (
    <View testID="my-messages-unanswered" style={{ gap: 6, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 8, backgroundColor: tokens.surface1, borderWidth: 1, borderColor: tokens.borderSubtle }}>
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
            {shown.map(row => {
              const conversation = row.title?.trim() ? row.title : t("myMessages.screenUntitled");
              const firstQuestion = unansweredTitlePreview(row.firstQuestionTitle)
                || t("myMessages.unanswered.untitledQuestion");
              const countText = row.questionCount === 1
                ? t("myMessages.unanswered.questionsOne")
                : t("myMessages.unanswered.questions", { count: row.questionCount });
              const waitText = formatWaitText(t, row.askedAt, clock);
              const waitLong = waitIsLong(row.askedAt, clock);
              const openConversation = openAgent && (() => openAgent(row.agentId));
              return (
                <Pressable
                  key={`${row.agentId}:${row.askedAt}`}
                  testID="my-messages-unanswered-row"
                  accessibilityRole="button"
                  accessibilityLabel={`${conversation}, ${countText}${waitText ? `, ${waitText}` : ""}`}
                  accessibilityHint={openConversation ? t("myMessages.screenOpenHint") : undefined}
                  onPress={() => {
                    if (openConversation) openConversation();
                    else onCopyFallback?.(firstQuestion);
                  }}
                  style={{ paddingVertical: 7, paddingHorizontal: 8, borderRadius: 8, backgroundColor: tokens.surface0, gap: 3 }}
                >
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                    <Text style={{ ...muted, flex: 1 }} numberOfLines={1}>{conversation}</Text>
                    {waitText ? (
                      <Text
                        testID="my-messages-unanswered-wait"
                        style={waitLong ? { ...warning, fontWeight: "600" } : small}
                      >
                        {waitText}
                      </Text>
                    ) : null}
                  </View>
                  <View style={{ flexDirection: "row", alignItems: "baseline", gap: 8 }}>
                    <Text style={{ ...body, flex: 1 }} numberOfLines={1}>{firstQuestion}</Text>
                    <Text style={small}>{countText}</Text>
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
          {showAll && rows.length > UNANSWERED_VISIBLE_ROWS ? (
            <Pressable
              testID="my-messages-unanswered-less"
              accessibilityRole="button"
              onPress={() => setShowAll(false)}
              style={{ ...button, alignSelf: "flex-start" }}
            >
              <Text style={body}>{t("myMessages.unanswered.showLess")}</Text>
            </Pressable>
          ) : null}
          {incomplete ? (
            <Text testID="my-messages-unanswered-incomplete" accessibilityRole="alert" style={warning}>
              {t("myMessages.unanswered.incomplete")}
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}
