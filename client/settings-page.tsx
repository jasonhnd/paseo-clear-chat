import { useTranslation } from "@getpaseo/plugin/client";
import { messages } from "./messages";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { Animated, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { hostFontEscape } from "./components/host-font-escape";
import { SettingsFailureNotice } from "./components/settings-failure-notice";
import { openLink } from "./components/open-link";
import { radius, buildThemeTokens, type ExtendedThemeTokens } from "./components/theme-tokens";
import {
  TEXT_SIZE_OPTIONS,
  getEnhancerPreferences,
  retryEnhancerPreferences,
  updateEnhancerPreferences,
  useEnhancerPreferences,
  useEnhancerPreferencesError,
  rememberNotificationLanguage,
} from "./preferences";

// Paseo bundles SVG imports as text, so malformed JSON can be handled here.
let installedVersion: string | undefined;
try {
  const raw: unknown = require("./package-version.svg");
  const metadata: unknown = JSON.parse(typeof raw === "string" ? raw : "");
  const version = metadata && typeof metadata === "object" && "version" in metadata ? metadata.version : undefined;
  if (typeof version === "string" && /^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){3}$/.test(version)) installedVersion = version;
} catch {
  // Directory installs do not run the build hook and have no generated metadata.
}

const TRACK_WIDTH = 38;
const TRACK_HEIGHT = 22;
const KNOB = 16;

// The saved replies box states its own line height so four lines are a known
// height on every platform, instead of following whatever metrics the host
// font happens to have. The default list is three lines; a fourth line of room
// keeps the third one from being cut, and past the cap the box scrolls rather
// than pushing the rest of the page away.
const SAVED_REPLIES_FONT_SIZE = 16;
const SAVED_REPLIES_LINE_HEIGHT = 20;
const SAVED_REPLIES_PADDING = 8;
const SAVED_REPLIES_BORDER = 1;
const SAVED_REPLIES_VISIBLE_LINES = 4;
const SAVED_REPLIES_MAX_LINES = 8;

function savedRepliesHeight(lines: number, lineHeight: number): number {
  return lineHeight * lines + SAVED_REPLIES_PADDING * 2 + SAVED_REPLIES_BORDER * 2;
}

function rowTypography(tokens: ExtendedThemeTokens) {
  return {
    title: { color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(14), fontWeight: "600" as const },
    description: { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(12), lineHeight: tokens.fs(17) },
  };
}

const textSizeLabels = {
  "0.9": "settings.textSize.small",
  "1": "settings.textSize.default",
  "1.15": "settings.textSize.large",
  "1.3": "settings.textSize.extraLarge",
} as const;

function TextSizeRow({ value, tokens }: { value: number; tokens: ExtendedThemeTokens }) {
  const { t } = useTranslation(messages);
  const { title } = rowTypography(tokens);
  return <View style={[styles.row, { borderTopColor: tokens.borderSubtle }]}>
    <Text style={title}>{t("settings.textSize.label")}</Text>
    <View testID="settings-text-size" role="group" accessibilityLabel={t("settings.textSize.label")} style={styles.textSizeOptions}>
      {TEXT_SIZE_OPTIONS.map(option => {
        const size = Number(option.value);
        const selected = value === size;
        return <Pressable key={option.value} testID={`settings-text-size-${option.value}`} accessibilityRole="button"
          {...(Platform.OS === "web" ? { "aria-pressed": selected } : {})}
          accessibilityState={{ selected }}
          onPress={() => { if (!selected) void updateEnhancerPreferences({ textScale: size }); }}
          style={[styles.textSizeOption, { borderColor: selected ? tokens.accent : tokens.border,
            backgroundColor: selected ? tokens.accent : tokens.surface1 }]}>
          <Text style={{ ...title, color: selected ? tokens.accentForeground : tokens.foreground }}>{t(textSizeLabels[option.value])}</Text>
        </Pressable>;
      })}
    </View>
  </View>;
}

function SavedRepliesEditor({ value, tokens }: { value: string[]; tokens: ExtendedThemeTokens }) {
  const { t } = useTranslation(messages);
  const joined = value.join("\n");
  const [draft, setDraft] = useState(joined);
  useEffect(() => { setDraft(joined); }, [joined]);
  const save = () => updateEnhancerPreferences({ savedReplies: draft.split(/\r?\n/).map(item => item.trim()).filter(Boolean) });
  const { title, description } = rowTypography(tokens);
  const lineHeight = tokens.fs(SAVED_REPLIES_LINE_HEIGHT);
  const input = {
    ...styles.savedRepliesInput,
    fontSize: tokens.fs(SAVED_REPLIES_FONT_SIZE), lineHeight,
    minHeight: savedRepliesHeight(SAVED_REPLIES_VISIBLE_LINES, lineHeight),
    maxHeight: savedRepliesHeight(SAVED_REPLIES_MAX_LINES, lineHeight),
  };
  return <View style={[styles.row, { borderTopColor: tokens.borderSubtle }]}>
    <Text style={title}>{t("answerStyle.savedRepliesLabel")}</Text>
    <Text style={description}>{t("answerStyle.savedRepliesDescription")}</Text>
    <TextInput testID="saved-replies-input" accessibilityLabel={t("answerStyle.savedRepliesLabel")} accessibilityHint={t("answerStyle.savedRepliesDescription")} value={draft} onChangeText={setDraft} onBlur={() => { void save(); }} multiline autoCorrect={false} style={[input, { color: tokens.foreground, borderColor: tokens.border, fontFamily: tokens.fontUi }]} />
  </View>;
}

/**
 * An on/off control that reads as one. A pair of buttons states the value
 * twice — the label and the selection — and a reader has to compare them to
 * learn which way it is set.
 */
function Toggle({
  value,
  onChange,
  label,
  tokens,
  pending,
}: {
  value: boolean;
  onChange(next: boolean): void;
  label: string;
  tokens: ExtendedThemeTokens;
  pending?: boolean;
}) {
  const position = useRef(new Animated.Value(value ? 1 : 0)).current;

  useEffect(() => {
    const animation = Animated.timing(position, {
      toValue: value ? 1 : 0,
      duration: 140,
      useNativeDriver: Platform.OS !== "web",
    });
    animation.start();
    return () => animation.stop();
  }, [value, position]);

  return (
    <Pressable
      accessibilityRole="switch"
      // React Native Web does not map `accessibilityState.checked` onto a
      // Pressable, so the ARIA attribute is set directly as well.
      aria-checked={value}
      accessibilityState={{ checked: value, ...(pending ? { busy: true, disabled: true } : {}) }}
      accessibilityLabel={label}
      disabled={pending}
      onPress={() => onChange(!value)}
      style={[
        styles.track,
        {
          backgroundColor: value ? tokens.accent : tokens.surface2,
          borderColor: value ? tokens.accent : tokens.border,
        },
        pending ? { opacity: 0.5 } : null,
      ]}
    >
      <Animated.View
        style={[
          styles.knob,
          {
            backgroundColor: value ? tokens.accentForeground : tokens.foregroundMuted,
            transform: [
              {
                translateX: position.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0, TRACK_WIDTH - KNOB - 6],
                }),
              },
            ],
          },
        ]}
      />
    </Pressable>
  );
}

/** A row whose control is a toggle: text on the left, switch on the right. */
function ToggleRow({
  title,
  description,
  value,
  onChange,
  tokens,
  first = true,
  pending,
}: {
  title: string;
  description: string;
  value: boolean;
  onChange(next: boolean): void;
  tokens: ExtendedThemeTokens;
  first?: boolean;
  pending?: boolean;
}) {
  const typography = rowTypography(tokens);
  return (
    <View style={[styles.row, styles.toggleRow, first ? styles.firstRow : null, { borderTopColor: tokens.borderSubtle }]}>
      <View style={styles.toggleText}>
        <Text style={typography.title}>
          {title}
        </Text>
        <Text style={typography.description}>
          {description}
        </Text>
      </View>
      <Toggle value={value} onChange={onChange} label={title} tokens={tokens} pending={pending} />
    </View>
  );
}

/** A row with two local `HH:MM` fields; an empty pair leaves quiet hours off. */
function QuietHoursEditor({
  start,
  end,
  tokens,
}: {
  start: string;
  end: string;
  tokens: ExtendedThemeTokens;
}) {
  const { t } = useTranslation(messages);
  const [draftStart, setDraftStart] = useState(start);
  const [draftEnd, setDraftEnd] = useState(end);
  useEffect(() => { setDraftStart(start); }, [start]);
  useEffect(() => { setDraftEnd(end); }, [end]);
  const { title, description } = rowTypography(tokens);
  const inputStyle = [styles.quietInput, { color: tokens.foreground, borderColor: tokens.border,
    fontFamily: tokens.fontUi, fontSize: tokens.fs(13), width: 18 + Math.max(54, tokens.fs(54)) }];
  const save = () => {
    void updateEnhancerPreferences({
      questionNudgeQuietStart: draftStart.trim(),
      questionNudgeQuietEnd: draftEnd.trim(),
    });
  };
  return (
    <View style={[styles.row, { borderTopColor: tokens.borderSubtle }]}>
      <Text style={title}>
        {t("settings.questionNotifications.quietLabel")}
      </Text>
      <Text style={description}>
        {t("settings.questionNotifications.quietDescription")}
      </Text>
      <View style={styles.quietRow}>
        <TextInput
          testID="question-quiet-start"
          accessibilityLabel={t("settings.questionNotifications.quietStart")}
          value={draftStart}
          onChangeText={setDraftStart}
          onBlur={save}
          placeholder="22:00"
          maxLength={5}
          autoCorrect={false}
          style={inputStyle}
        />
        <Text style={description}>–</Text>
        <TextInput
          testID="question-quiet-end"
          accessibilityLabel={t("settings.questionNotifications.quietEnd")}
          value={draftEnd}
          onChangeText={setDraftEnd}
          onBlur={save}
          placeholder="08:00"
          maxLength={5}
          autoCorrect={false}
          style={inputStyle}
        />
      </View>
    </View>
  );
}

/** Settings content mounted by Paseo under the selected host's Plugin settings. */
export function ClearChatSettingsPage({ theme }: PluginSurfaceProps) {
  const { t, locale } = useTranslation(messages);
  const preferences = useEnhancerPreferences();
  const storageError = useEnhancerPreferencesError();
  const [lookupPending, setLookupPending] = useState(false);
  // Opening the settings page is an explicit visit by a person whose language is known;
  // this is the one place a connect-time language write is acceptable. A language switch
  // while the page is open also lands here through `locale`.
  useEffect(() => { void rememberNotificationLanguage(locale, { explicit: true }); }, [locale]);
  const tokens = useMemo(
    () => buildThemeTokens(theme.colors, preferences),
    [preferences, theme.colors],
  );
  const [versionPrefix, versionSuffix] = t("settings.version", { version: "__VERSION__" }).split("__VERSION__");
  const notificationSentenceSpace = /^(?:zh|ja)(?:-|$)/i.test(locale ?? "") ? "" : " ";
  const introDescription = { color: tokens.foregroundMuted, fontFamily: tokens.fontUi, fontSize: tokens.fs(13), lineHeight: tokens.fs(18) };

  return (
    <View {...hostFontEscape} style={[styles.container, { backgroundColor: tokens.surface0 }]}>
      <View
        style={[
          styles.intro,
          { borderColor: tokens.borderSubtle, backgroundColor: tokens.surface1 },
        ]}
      >
        <Text style={{ color: tokens.foreground, fontFamily: tokens.fontUi, fontSize: tokens.fs(16), fontWeight: "700" }}>
          {t("settings.title")}
        </Text>
        <Text style={introDescription}>
          {t("settings.intro")}
        </Text>
        <Text testID="installed-version" style={{ ...introDescription, fontSize: tokens.fs(11), marginTop: 8 }}>
          {versionPrefix}<Text style={[styles.versionValue, { color: tokens.foreground, fontFamily: tokens.fontMono, fontSize: tokens.fs(13) }]}>{installedVersion ?? t("hub.unknown").replace(/^./, letter => letter.toUpperCase())}</Text>{versionSuffix}
        </Text>
        <Text testID="installed-version-note" style={[introDescription, styles.versionNote]}>
          {t("settings.versionNote")}
        </Text>
      </View>

      {storageError ? (
        <SettingsFailureNotice message={storageError} onRetry={retryEnhancerPreferences} tokens={tokens} />
      ) : null}

      <View
        style={[
          styles.card,
          { borderColor: tokens.borderSubtle, backgroundColor: tokens.surfaceGlass },
        ]}
      >
        <ToggleRow
          title={t("settings.answerCard.label")}
          description={t("settings.answerCard.description")}
          value={preferences.showAnswerCard}
          onChange={(showAnswerCard) => updateEnhancerPreferences({ showAnswerCard })}
          tokens={tokens}
        />
        <TextSizeRow value={preferences.textScale} tokens={tokens} />
        <ToggleRow
          title={t("settings.sendHold.label")}
          description={t("settings.sendHold.description")}
          value={preferences.sendHold !== false}
          onChange={(sendHold) => updateEnhancerPreferences({ sendHold })}
          tokens={tokens}
          first={false}
        />
        <ToggleRow
          title={t("settings.answerContext.label")}
          description={t("settings.answerContext.description")}
          value={preferences.showAnswerContext !== false}
          onChange={(showAnswerContext) => updateEnhancerPreferences({ showAnswerContext })}
          tokens={tokens}
          first={false}
        />
        <ToggleRow
          title={t("settings.lastDecision.label")}
          description={t("settings.lastDecision.description")}
          value={preferences.showLastDecision !== false}
          onChange={(showLastDecision) => updateEnhancerPreferences({ showLastDecision })}
          tokens={tokens}
          first={false}
        />
        {preferences.pinnedOptionText ? <View style={[styles.row, { borderTopColor: tokens.borderSubtle }]}>
          <Text selectable style={rowTypography(tokens).description}>
            {t("answerCard.pinnedOptionHint", { text: preferences.pinnedOptionText })}
          </Text>
          <Pressable testID="settings-unpin-option" accessibilityRole="button" onPress={() => {
            if (getEnhancerPreferences().pinnedOptionText === preferences.pinnedOptionText) {
              void updateEnhancerPreferences({ pinnedOptionText: null });
            }
          }} style={[styles.textSizeOption, { alignSelf: "flex-start", borderColor: tokens.border, backgroundColor: tokens.surface1 }]}>
            <Text style={rowTypography(tokens).title}>{t("answerCard.unpinOption")}</Text>
          </Pressable>
        </View> : null}
        <ToggleRow
          title={t("settings.projectDecisions.label")}
          description={t("settings.projectDecisions.description")}
          value={preferences.allowProjectDecisionLookup !== false}
          pending={lookupPending}
          onChange={(allowProjectDecisionLookup) => {
            setLookupPending(true);
            void updateEnhancerPreferences({ allowProjectDecisionLookup }).finally(() => setLookupPending(false));
          }}
          tokens={tokens}
          first={false}
        />
        <ToggleRow
          title={t("settings.answerReceipt.label")}
          description={t("settings.answerReceipt.description")}
          value={preferences.showAnswerReceipt !== false}
          onChange={(showAnswerReceipt) => updateEnhancerPreferences({ showAnswerReceipt })}
          tokens={tokens}
          first={false}
        />
        <ToggleRow
          title={t("settings.questionNotifications.label")}
          description={`${t("settings.questionNotifications.description")}${notificationSentenceSpace}${t("settings.questionNotifications.optionPreview")}`}
          value={preferences.showQuestionNotifications !== false}
          onChange={(showQuestionNotifications) => updateEnhancerPreferences({ showQuestionNotifications })}
          tokens={tokens}
          first={false}
        />
        <ToggleRow
          title={t("settings.questionNotifications.withoutUserMessageLabel")}
          description={t("settings.questionNotifications.withoutUserMessageDescription")}
          value={preferences.questionNotifyWithoutUserMessage !== false}
          onChange={(questionNotifyWithoutUserMessage) => updateEnhancerPreferences({ questionNotifyWithoutUserMessage })}
          tokens={tokens}
          first={false}
        />
        <ToggleRow
          title={t("settings.questionNotifications.remind30Label")}
          description={t("settings.questionNotifications.remind30Description")}
          value={preferences.questionNudgeAfter30Minutes !== false}
          onChange={(questionNudgeAfter30Minutes) => updateEnhancerPreferences({ questionNudgeAfter30Minutes })}
          tokens={tokens}
          first={false}
        />
        <ToggleRow
          title={t("settings.questionNotifications.remind2hLabel")}
          description={t("settings.questionNotifications.remind2hDescription")}
          value={preferences.questionNudgeAfter2Hours === true}
          onChange={(questionNudgeAfter2Hours) => updateEnhancerPreferences({ questionNudgeAfter2Hours })}
          tokens={tokens}
          first={false}
        />
        <QuietHoursEditor
          start={preferences.questionNudgeQuietStart}
          end={preferences.questionNudgeQuietEnd}
          tokens={tokens}
        />
        <ToggleRow
          title={t("settings.approvalNotifications.label")}
          description={t("settings.approvalNotifications.description")}
          value={preferences.showApprovalNotifications === true}
          onChange={(showApprovalNotifications) => updateEnhancerPreferences({ showApprovalNotifications })}
          tokens={tokens}
          first={false}
        />
        <ToggleRow
          title={t("settings.unansweredCounts.waitingLabel")}
          description={t("settings.unansweredCounts.waitingDescription")}
          value={preferences.showUnansweredCounts !== false}
          onChange={(showUnansweredCounts) => updateEnhancerPreferences({ showUnansweredCounts })}
          tokens={tokens}
          first={false}
        />
        <SavedRepliesEditor value={preferences.savedReplies} tokens={tokens} />
      </View>

      <Pressable
        accessibilityRole="link"
        onPress={() => openLink("https://github.com/jasonhnd/paseo-clear-chat/issues/new?template=bug_report.yml")}
        style={[
          styles.card,
          styles.row,
          styles.firstRow,
          { borderColor: tokens.borderSubtle, backgroundColor: tokens.surfaceGlass },
        ]}
      >
        <Text style={rowTypography(tokens).title}>
          {t("settings.report")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignSelf: "stretch", padding: 16, gap: 12 },
  toggleRow: { flexDirection: "row", alignItems: "center", gap: 16 },
  toggleText: { flex: 1, minWidth: 0, gap: 8 },
  track: {
    width: TRACK_WIDTH,
    height: TRACK_HEIGHT,
    borderRadius: TRACK_HEIGHT / 2,
    borderWidth: 1,
    padding: 2,
    justifyContent: "center",
  },
  knob: { width: KNOB, height: KNOB, borderRadius: KNOB / 2 },
  intro: { padding: 14, borderWidth: 1, borderRadius: radius.card, gap: 4 },
  versionValue: { fontWeight: "600" },
  versionNote: { maxWidth: 380, marginTop: 4 },
  card: { borderWidth: 1, borderRadius: radius.card, overflow: "hidden" },
  row: { padding: 14, gap: 8, borderTopWidth: 1 },
  firstRow: { borderTopWidth: 0 },
  textSizeOptions: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  textSizeOption: { minHeight: 44, minWidth: 44, maxWidth: "100%", justifyContent: "center", paddingHorizontal: 10, borderWidth: 1, borderRadius: radius.block },
  quietRow: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  quietInput: { borderWidth: 1, borderRadius: radius.block, paddingHorizontal: 8, paddingVertical: 5, textAlign: "center" },
  savedRepliesInput: {
    alignSelf: "stretch", minWidth: 0,
    borderWidth: SAVED_REPLIES_BORDER, borderRadius: radius.block,
    paddingHorizontal: 10, paddingVertical: SAVED_REPLIES_PADDING,
  },
});
