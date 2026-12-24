import React, { useState } from "react";
import { Platform, Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Modal, copyText } from "@getpaseo/plugin/client/ui";
import { TURN_COMMAND_PREVIEW, TURN_FILE_PREVIEW, previewAsked, type CardTurnContext } from "../answer-context";
import { messages } from "../messages";
import { turnDetailsSummary, turnFileCounts } from "../turn-details";
import { formatTokenCount, type TurnTps } from "../turn-tps";
import type { ExtendedThemeTokens } from "./theme-tokens";

/**
 * The read-only turn summary panel opened from the answer card's "This turn" line and
 * from the last-turn speed line above the composer.
 *
 * The panel keeps no diff body and no command output: files list only a path, with
 * `+n −m` when the diff proves both counts; commands keep their first non-blank line,
 * masked and shortened, with the host's exit code. The panel and Copy summary read the
 * same masked result. The optional asked line is the last human message, previewed the
 * same way the card's collapsed "Your last message" line previews it. Nothing here calls
 * a model or writes to the conversation.
 */
export function TurnDetailsPanel({ open, onOpenChange, context, tps, asked, tokens }: {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The stored context for the same reply instant as the reading; null for a turn with no context block. */
  context: CardTurnContext | null;
  /** Per-turn token count and speed for the same reply instant. */
  tps: TurnTps | null;
  /** When the opening surface has one, the last human message is shown at the top. */
  asked?: string | null;
  tokens: ExtendedThemeTokens;
}) {
  const { t } = useTranslation(messages);
  const { width, height } = useWindowDimensions();
  const [filesExpanded, setFilesExpanded] = useState(false);
  const [commandsExpanded, setCommandsExpanded] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const label = { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(13) };
  const muted = { ...label, color: tokens.foregroundMuted, fontSize: tokens.fs(12) };
  const replyMaxWidth = Platform.OS === "web" && width >= 720 ? 720 : undefined;
  const exitLabel = (code: number | null) => code === null
    ? t("answerCard.turnDetails.exitUnknown")
    : t("answerCard.turnDetails.exit", { code });
  const readFilesLine = context === null || context.readFiles === 0 ? null
    : context.readFiles === 1 ? t("answerCard.turnDetails.readFilesOne")
    : t("answerCard.turnDetails.readFiles", { count: context.readFiles });
  const hiddenFiles = context === null ? 0 : Math.max(0, context.fileDetails.length - TURN_FILE_PREVIEW);
  const hiddenCommands = context === null ? 0 : Math.max(0, context.commands.length - TURN_COMMAND_PREVIEW);
  const moreFilesLine = context === null || hiddenFiles === 0 ? null
    : t("answerCard.turnDetails.moreFiles", { count: hiddenFiles });
  const moreCommandsLine = context === null || hiddenCommands === 0 ? null
    : t("answerCard.turnDetails.moreCommands", { count: hiddenCommands });
  const truncatedFilesLine = context === null || context.moreFiles === 0 ? null
    : t("answerCard.turnDetails.truncatedFiles", { count: context.moreFiles });
  const truncatedCommandsLine = context === null || context.moreCommands === 0 ? null
    : t("answerCard.turnDetails.truncatedCommands", { count: context.moreCommands });
  const tpsLine = tps
    ? t("answerCard.turnDetails.tps", { tokens: formatTokenCount(tps.tokens), tps: tps.tokensPerSecond })
    : null;
  const askedLine = asked ? previewAsked(asked).line : null;
  const copySummary = () => {
    if (!context && !tps) return;
    const summary = turnDetailsSummary(context, {
      title: t("answerCard.turnDetails.title"),
      filesHeading: t("answerCard.turnDetails.filesHeading"),
      readFiles: readFilesLine ?? "",
      moreFiles: truncatedFilesLine ?? "",
      commandsHeading: t("answerCard.turnDetails.commandsHeading"),
      moreCommands: truncatedCommandsLine ?? "",
      exit: exitLabel,
      plan: text => t("answerCard.context.plan", { text }),
      tps: reading => t("answerCard.turnDetails.tps", { tokens: formatTokenCount(reading.tokens), tps: reading.tokensPerSecond }),
    }, tps);
    void copyText(summary).then(() => setCopyFailed(false)).catch(() => setCopyFailed(true));
  };
  return <Modal title={t("answerCard.turnDetails.title")} open={open} onOpenChange={onOpenChange}>
    <Modal.Content>
      <View testID="option-turn-details" style={{ gap: 8, width: "100%", alignSelf: "center", ...(replyMaxWidth ? { maxWidth: replyMaxWidth } : {}) }}>
        <ScrollView testID="option-turn-scroll" nestedScrollEnabled style={{ maxHeight: Math.max(160, Math.round(height * 0.5)) }}>
          <View style={{ gap: 4 }}>
            {askedLine ? <Text testID="option-turn-asked" style={{ ...muted, lineHeight: tokens.fs(16) }} numberOfLines={2} ellipsizeMode="tail">
              {t("answerCard.context.asked", { text: askedLine })}
            </Text> : null}
            {tpsLine ? <Text testID="option-turn-tps" style={label}>{tpsLine}</Text> : null}
            {context && context.fileDetails.length > 0 ? <Text testID="option-turn-files-heading" style={{ ...label, fontWeight: "700" }}>{t("answerCard.turnDetails.filesHeading")}</Text> : null}
            {context ? context.fileDetails.slice(0, filesExpanded ? context.fileDetails.length : TURN_FILE_PREVIEW).map((file, index) => {
              const counts = turnFileCounts(file);
              return <Text key={`${index}:${file.path}`} testID={`option-turn-file-${index}`} style={label} numberOfLines={1} ellipsizeMode="tail">
                {counts ? `${file.path} ${counts}` : file.path}
              </Text>;
            }) : null}
            {moreFilesLine && !filesExpanded ? <Pressable
              testID="option-turn-more-files"
              accessibilityRole="button"
              onPress={() => setFilesExpanded(true)}
              style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }}
            >
              <Text style={{ ...muted, color: tokens.accent, textDecorationLine: "underline" }}>{moreFilesLine}</Text>
            </Pressable> : null}
            {truncatedFilesLine ? <Text testID="option-turn-truncated-files" style={muted}>{truncatedFilesLine}</Text> : null}
            {readFilesLine ? <Text testID="option-turn-read-files" style={muted}>{readFilesLine}</Text> : null}
            {context && context.commands.length > 0 ? <Text testID="option-turn-commands-heading" style={{ ...label, fontWeight: "700" }}>{t("answerCard.turnDetails.commandsHeading")}</Text> : null}
            {context ? context.commands.slice(0, commandsExpanded ? context.commands.length : TURN_COMMAND_PREVIEW).map((command, index) => <Text key={`${index}:${command.command}`} testID={`option-turn-command-${index}`}
              style={{ ...label, color: command.exitCode !== null && command.exitCode !== 0 ? tokens.danger : tokens.foreground }}
              numberOfLines={2} ellipsizeMode="tail">
              {`${command.command} · ${exitLabel(command.exitCode)}`}
            </Text>) : null}
            {moreCommandsLine && !commandsExpanded ? <Pressable
              testID="option-turn-more-commands"
              accessibilityRole="button"
              onPress={() => setCommandsExpanded(true)}
              style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center" }}
            >
              <Text style={{ ...muted, color: tokens.accent, textDecorationLine: "underline" }}>{moreCommandsLine}</Text>
            </Pressable> : null}
            {truncatedCommandsLine ? <Text testID="option-turn-truncated-commands" style={muted}>{truncatedCommandsLine}</Text> : null}
            {context?.plan ? <Text testID="option-turn-plan" style={label}>{t("answerCard.context.plan", { text: context.plan })}</Text> : null}
            {!context || (context.fileDetails.length === 0 && context.readFiles === 0 && context.commands.length === 0 && !context.plan)
              ? <Text testID="option-turn-empty" style={muted}>{t("answerCard.turnDetails.noDetails")}</Text> : null}
          </View>
        </ScrollView>
        <Pressable
          testID="option-turn-copy"
          accessibilityRole="button"
          accessibilityLabel={t(copyFailed ? "answerCard.turnDetails.notCopied" : "answerCard.turnDetails.copy")}
          onPress={copySummary}
          onBlur={() => setCopyFailed(false)}
          onHoverOut={() => setCopyFailed(false)}
          style={{ alignSelf: "flex-start", minHeight: 44, justifyContent: "center", paddingHorizontal: 12, borderRadius: 8, borderWidth: 1, borderColor: tokens.border }}
        >
          <Text accessibilityLiveRegion="polite" style={{ ...label, color: copyFailed ? tokens.danger : tokens.accent }}>
            {t(copyFailed ? "answerCard.turnDetails.notCopied" : "answerCard.turnDetails.copy")}
          </Text>
        </Pressable>
      </View>
    </Modal.Content>
  </Modal>;
}
