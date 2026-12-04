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

function savedRepliesHeight(lines: number): number {
  return SAVED_REPLIES_LINE_HEIGHT * lines + SAVED_REPLIES_PADDING * 2 + SAVED_REPLIES_BORDER * 2;
}

function SavedRepliesEditor({ value, tokens }: { value: string[]; tokens: ExtendedThemeTokens }) {
  const { t } = useTranslation(messages);
  const joined = value.join("\n");
  const [draft, setDraft] = useState(joined);
  useEffect(() => { setDraft(joined); }, [joined]);
  const save = () => updateEnhancerPreferences({ savedReplies: draft.split(/\r?\n/).map(item => item.trim()).filter(Boolean) });
  return <View style={[styles.row, { borderTopColor: tokens.borderSubtle }]}>
    <Text style={[styles.rowTitle, { color: tokens.foreground, fontFamily: tokens.fontUi }]}>{t("answerStyle.savedRepliesLabel")}</Text>
    <Text style={[styles.rowDescription, { color: tokens.foregroundMuted, fontFamily: tokens.fontUi }]}>{t("answerStyle.savedRepliesDescription")}</Text>
    <TextInput testID="saved-replies-input" accessibilityLabel={t("answerStyle.savedRepliesLabel")} accessibilityHint={t("answerStyle.savedRepliesDescription")} value={draft} onChangeText={setDraft} onBlur={() => { void save(); }} multiline autoCorrect={false} style={[styles.savedRepliesInput, { color: tokens.foreground, borderColor: tokens.border, fontFamily: tokens.fontUi }]} />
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
  return (
    <View style={[styles.row, styles.toggleRow, first ? styles.firstRow : null, { borderTopColor: tokens.borderSubtle }]}>
      <View style={styles.toggleText}>
        <Text style={[styles.rowTitle, { color: tokens.foreground, fontFamily: tokens.fontUi }]}>
          {title}
        </Text>
        <Text
          style={[
            styles.rowDescription,
            { color: tokens.foregroundMuted, fontFamily: tokens.fontUi },
          ]}
        >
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
  const save = () => {
    void updateEnhancerPreferences({
      questionNudgeQuietStart: draftStart.trim(),
      questionNudgeQuietEnd: draftEnd.trim(),
    });
  };
  return (
    <View style={[styles.row, { borderTopColor: tokens.borderSubtle }]}>
      <Text style={[styles.rowTitle, { color: tokens.foreground, fontFamily: tokens.fontUi }]}>
        {t("settings.questionNotifications.quietLabel")}
      </Text>
      <Text style={[styles.rowDescription, { color: tokens.foregroundMuted, fontFamily: tokens.fontUi }]}>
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
          style={[styles.quietInput, { color: tokens.foreground, borderColor: tokens.border, fontFamily: tokens.fontUi }]}
        />
        <Text style={[styles.rowDescription, { color: tokens.foregroundMuted, fontFamily: tokens.fontUi }]}>–</Text>
        <TextInput
          testID="question-quiet-end"
          accessibilityLabel={t("settings.questionNotifications.quietEnd")}
          value={draftEnd}
          onChangeText={setDraftEnd}
          onBlur={save}
          placeholder="08:00"
          maxLength={5}
          autoCorrect={false}
          style={[styles.quietInput, { color: tokens.foreground, borderColor: tokens.border, fontFamily: tokens.fontUi }]}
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

  return (
    <View {...hostFontEscape} style={[styles.container, { backgroundColor: tokens.surface0 }]}>
      <View
        style={[
          styles.intro,
          { borderColor: tokens.borderSubtle, backgroundColor: tokens.surface1 },
        ]}
      >
        <Text style={[styles.title, { color: tokens.foreground, fontFamily: tokens.fontUi }]}>
          {t("settings.title")}
        </Text>
        <Text
          style={[styles.description, { color: tokens.foregroundMuted, fontFamily: tokens.fontUi }]}
        >
          {t("settings.intro")}
        </Text>
        <Text testID="installed-version" style={[styles.version, { color: tokens.foregroundMuted, fontFamily: tokens.fontUi }]}>
          {versionPrefix}<Text style={[styles.versionValue, { color: tokens.foreground, fontFamily: tokens.fontMono }]}>{installedVersion ?? t("hub.unknown").replace(/^./, letter => letter.toUpperCase())}</Text>{versionSuffix}
        </Text>
        <Text testID="installed-version-note" style={[styles.description, styles.versionNote, { color: tokens.foregroundMuted, fontFamily: tokens.fontUi }]}>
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
        <Text style={[styles.rowTitle, { color: tokens.foreground, fontFamily: tokens.fontUi }]}>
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
  title: { fontSize: 16, fontWeight: "700" },
  description: { fontSize: 13, lineHeight: 18 },
  version: { fontSize: 11, lineHeight: 18, marginTop: 8 },
  versionValue: { fontSize: 13, fontWeight: "600" },
  versionNote: { maxWidth: 380, marginTop: 4 },
  card: { borderWidth: 1, borderRadius: radius.card, overflow: "hidden" },
  row: { padding: 14, gap: 8, borderTopWidth: 1 },
  firstRow: { borderTopWidth: 0 },
  rowTitle: { fontSize: 14, fontWeight: "600" },
  rowDescription: { fontSize: 12, lineHeight: 17 },
  quietRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  quietInput: { width: 72, borderWidth: 1, borderRadius: radius.block, paddingHorizontal: 8, paddingVertical: 5, fontSize: 13, textAlign: "center" },
  savedRepliesInput: {
    alignSelf: "stretch", minWidth: 0,
    minHeight: savedRepliesHeight(SAVED_REPLIES_VISIBLE_LINES),
    maxHeight: savedRepliesHeight(SAVED_REPLIES_MAX_LINES),
    borderWidth: SAVED_REPLIES_BORDER, borderRadius: radius.block,
    paddingHorizontal: 10, paddingVertical: SAVED_REPLIES_PADDING,
    fontSize: SAVED_REPLIES_FONT_SIZE, lineHeight: SAVED_REPLIES_LINE_HEIGHT,
  },
});
