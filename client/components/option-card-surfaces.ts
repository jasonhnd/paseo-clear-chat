import type { OptionSession } from "../option-session";
import type { ExtendedThemeTokens } from "./theme-tokens";

type SurfaceTokens = Pick<ExtendedThemeTokens, "isDark" | "surface0" | "surface1" | "surface2" | "accentBg">;
type CardState = "normal" | NonNullable<OptionSession["followupStatus"]>;
type SurfaceStack = readonly [base: string, ...layers: string[]];

/** Fills used by OptionCard and the stacks against which its muted ink must read. */
export function optionCardSurfaces({ isDark, surface0, surface1, surface2, accentBg }: SurfaceTokens) {
  const card = {
    normal: surface1,
    waiting: isDark ? surface0 : "#ffffff",
    ended: isDark ? surface1 : "#f0f0f0",
    unsafe: surface1,
  } satisfies Record<CardState, string>;
  const readOnlyWebBody = surface1;
  const row = { editable: surface1, selected: accentBg, readOnly: surface2 };
  const raisedFooter = surface2;
  const questionPicker = accentBg;

  // Bottom to top. Native and web share the shell, and only the web read-only
  // question body adds a wrapper. Follow-ups are read-only until resumed.
  const mutedStacks = (): SurfaceStack[] => [
    [surface0], // Neutral host surface for portaled text outside the card.
    ...Object.entries(card).flatMap<SurfaceStack>(([state, background]) => {
      const shell = [surface0, background] as const;
      const webBody = [...shell, readOnlyWebBody] as const;
      return [
        shell,
        [...shell, questionPicker], // The long question picker's chevron.
        [...shell, row.readOnly],
        webBody,
        [...webBody, row.readOnly],
        ...(state === "normal" ? [
          [...shell, row.editable],
          [...shell, row.selected], // A selected option's continuation still uses muted ink.
          [...shell, raisedFooter], // Queue and unpinned editable footers.
        ] as const : []),
      ];
    }),
  ];
  return { card, readOnlyWebBody, row, raisedFooter, questionPicker, mutedStacks };
}
