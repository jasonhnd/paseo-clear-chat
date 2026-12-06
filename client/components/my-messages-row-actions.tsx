import React from "react";
import { Pressable, Text, View, type TextStyle, type ViewStyle } from "react-native";

interface RowActionsProps {
  copyLabel: string;
  quoteLabel?: string;
  onCopy: () => void;
  onQuote?: () => void;
  labelStyle: TextStyle;
  visible: boolean;
}

/** Reveal a wide web row's actions while the pointer or keyboard focus is anywhere in it. */
export function MyMessagesRowSurface({ revealOnInteraction, testID, style, children }: {
  revealOnInteraction: boolean;
  testID?: string;
  style: ViewStyle;
  children(visible: boolean): React.ReactNode;
}) {
  const [hovered, setHovered] = React.useState(false);
  const [focused, setFocused] = React.useState(false);
  const webEvents = revealOnInteraction ? {
    onPointerEnter: () => setHovered(true),
    onPointerLeave: () => setHovered(false),
    onFocus: () => setFocused(true),
    onBlur: (event: React.FocusEvent<HTMLElement>) => {
      if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) setFocused(false);
    },
  } : {};
  return <View testID={testID} style={style} {...(webEvents as Record<string, unknown>)}>
    {children(!revealOnInteraction || hovered || focused)}
  </View>;
}

// Keep these controls outside the row's Pressable so neither can activate it.
export function MyMessagesRowActions({ copyLabel, quoteLabel, onCopy, onQuote, labelStyle, visible }: RowActionsProps) {
  const button = { minHeight: 44, minWidth: 44, justifyContent: "center" as const, alignItems: "center" as const, paddingHorizontal: 3 };
  return (
    // Opacity preserves the layout and the actions' keyboard tab stops.
    <View testID="my-message-actions" pointerEvents={visible ? "auto" : "none"}
      style={{ flexDirection: "row", alignItems: "center", flexShrink: 0, opacity: visible ? 1 : 0 }}>
      <Pressable testID="my-message-copy" accessibilityRole="button" accessibilityLabel={copyLabel} style={button} onPress={onCopy}>
        <Text style={labelStyle} numberOfLines={1}>{copyLabel}</Text>
      </Pressable>
      {onQuote && quoteLabel ? <>
        <Text style={labelStyle} accessible={false} accessibilityElementsHidden aria-hidden>·</Text>
        <Pressable testID="my-message-quote" accessibilityRole="button" accessibilityLabel={quoteLabel} style={button} onPress={onQuote}>
          <Text style={labelStyle} numberOfLines={1}>{quoteLabel}</Text>
        </Pressable>
      </> : null}
    </View>
  );
}
