import React from "react";
import { Pressable, Text } from "react-native";
import { copyText } from "@getpaseo/plugin/client/ui";
import { localDateKey } from "../../shared/local-day";
import type { UnansweredQuestionRow } from "../../shared/unanswered-questions";
import { nowMs } from "../my-messages-clock";
import { formatTodayHandoff } from "../my-messages-day-handoff";
import type { DecisionWeekDay } from "../my-messages-decision-week";
import type { UnansweredSnapshot } from "../my-messages-unanswered-feed";
import type { Translate } from "../translation";
import type { ExtendedThemeTokens } from "./theme-tokens";

interface Props {
  day: DecisionWeekDay;
  questions: readonly UnansweredQuestionRow[];
  waiting: UnansweredSnapshot;
  compact: boolean;
  tokens: ExtendedThemeTokens;
  t: Translate;
}

export function MyMessagesHandoffCopy({ day, questions, waiting, compact, tokens, t }: Props) {
  const [failed, setFailed] = React.useState(false);
  const attempt = React.useRef(0);
  const disabled = waiting.status === "reading";
  const label = t(failed ? "myMessages.handoff.notCopied" : "myMessages.handoff.copy");

  async function copy() {
    if (disabled) return;
    const current = ++attempt.current;
    setFailed(false);
    try {
      // A page left open over midnight can still show yesterday's loaded week data.
      if (day.day !== localDateKey(nowMs())) {
        setFailed(true);
        return;
      }
      await copyText(formatTodayHandoff(day, questions, waiting, t));
    } catch {
      if (current === attempt.current) setFailed(true);
    }
  }

  return (
    <Pressable
      testID="my-messages-copy-handoff"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={copy}
      onBlur={() => setFailed(false)}
      onHoverOut={() => setFailed(false)}
      style={{
        alignSelf: "flex-start", maxWidth: "100%", minHeight: compact ? 44 : 32,
        paddingVertical: 6, paddingHorizontal: 10, justifyContent: "center",
        borderRadius: 8, borderWidth: 1, borderColor: tokens.border,
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Text accessibilityLiveRegion="polite" style={{
        color: failed ? tokens.danger : tokens.foreground,
        fontFamily: tokens.fontUi, fontSize: tokens.fs(14),
      }}>{label}</Text>
    </Pressable>
  );
}
