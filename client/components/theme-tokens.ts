import type { PluginTheme } from "@getpaseo/plugin";
import { Platform } from "react-native";
import { DEFAULT_PREFERENCES, type EnhancerPreferences, ACCENT_PRESETS } from "../preferences";
import { resolveCodeFonts } from "./code-fonts";
import { optionCardSurfaces } from "./option-card-surfaces";

export type PluginSurfaceColors = PluginTheme["colors"];

/**
 * Corner rounding, in three tiers: outer card, inner block, small chip. Each
 * tier steps down so a block nested in a card reads as inside it rather than
 * as a second card. Components reference these rather than literals, so the
 * tier a surface belongs to is stated once and stays consistent.
 */
export const radius = { card: 12, block: 8, chip: 5 } as const;

/**
 * The host app's own UI stack. The plugin root opts out of the host's global
 * font rule, so plugin text has to name the same system faces itself — naming
 * an unregistered face instead falls back to the browser's default serif and
 * reads as a different app. The unquoted `system-ui` at the front is the CSS
 * keyword that selects the platform's UI face. The quoted "system-ui" later in
 * the list is not a second copy of that selection and not a copy of any host
 * declaration: a quoted name is not the keyword, so it matches no installed
 * family and does nothing.
 */
export const UI_FONT_WEB =
  'system-ui, -apple-system, "system-ui", "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

/**
 * One family per React Native style. A comma-separated list is CSS only, and
 * native `fontFamily` names one installed face, so native gets `undefined`:
 * the platform's own UI font stays in place instead of an unknown family that
 * warns and falls back anyway.
 */
export function resolveUiFont(platform: string): string | undefined {
  return platform === "web" ? UI_FONT_WEB : undefined;
}

export interface ExtendedThemeTokens {
  isDark: boolean;
  /** Undefined where no face is named: native keeps the platform's own monospace. */
  fontMono: string | undefined;
  fontCode: string | undefined;
  /** Undefined on native: there the platform's default UI font is the answer. */
  fontUi: string | undefined;

  /** The user's text size multiplier; 1 renders the authored sizes. */
  textScale: number;
  /**
   * Scales a font size or text line height by `textScale`, snapped to half
   * points so derived line-height math stays tidy. Layout dimensions (chip
   * heights, gutters) do not go through this: only what a reader reads.
   */
  fs(base: number): number;

  // Surfaces
  surface0: string;
  surface1: string;
  surface2: string;
  surfaceCode: string;
  // Translucent variants, for surfaces that blur what sits behind them.
  surfaceGlass: string;
  surfaceCodeGlass: string;

  // Foreground
  foreground: string;
  foregroundMuted: string;
  foregroundSubtle: string;

  // Accent: primary action, selection, and running state only
  accent: string;
  accentForeground: string;
  accentBg: string;
  // The authored turn sits on a raised theme surface, exactly as the native
  // stream draws it. It carries no accent: colour belongs to the agent's work.
  userSurface: string;
  userBorder: string;
  userText: string;
  userTextMuted: string;

  // Semantic status: failure, risk, and diff markers only
  success: string;
  successBg: string;
  successBorder: string;

  warning: string;
  warningBg: string;
  warningBorder: string;

  danger: string;
  dangerBg: string;
  dangerBorder: string;

  // Borders
  border: string;
  borderSubtle: string;
  /**
   * Floating cards (calendar bubbles). Opaque by contract: a bubble covers the
   * cells behind it, so it cannot be a translucent wash. Dark themes step below
   * the page; light themes use plain white with dark ink.
   */
  bubbleSurface: string;
  bubbleBorder: string;
  bubbleText: string;
  bubbleShadow: {
    shadowColor?: string;
    shadowOffset?: { width: number; height: number };
    shadowOpacity?: number;
    shadowRadius?: number;
    elevation?: number;
    /** Web has one property for all of it; native keeps the four-part form. */
    boxShadow?: string;
  };
  boxShadow: {
    shadowColor: string;
    shadowOffset: { width: number; height: number };
    shadowOpacity: number;
    shadowRadius: number;
    elevation: number;
  };

  // Syntax
  syntax: {
    keyword: string;
    string: string;
    number: string;
    comment: string;
    property: string;
    function: string;
    diffAddBg: string;
    diffAddMarker: string;
    diffRemoveBg: string;
    diffRemoveMarker: string;
    hunk: string;
  };
}

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(color: string): Rgba | null {
  const value = color.trim();
  if (value.startsWith("#")) {
    let hex = value.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      hex = [...hex].map((c) => c + c).join("");
    }
    if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(hex)) return null;
    const channel = (i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
    return {
      r: channel(0),
      g: channel(2),
      b: channel(4),
      a: hex.length === 8 ? channel(6) / 255 : 1,
    };
  }
  const body = /^rgba?\(([^)]+)\)$/i.exec(value)?.[1];
  if (!body) return null;
  const [r, g, b, a = 1] = body
    .split(/[\s,/]+/)
    .filter(Boolean)
    .map(Number);
  if (r === undefined || g === undefined || b === undefined) return null;
  if ([r, g, b, a].some(Number.isNaN)) return null;
  return { r, g, b, a };
}

/** `color` at `alpha` opacity, multiplied with any alpha it already has. Unparseable colours pass through. */
export function withAlpha(color: string, alpha: number): string {
  const rgba = parseColor(color);
  if (!rgba) return color;
  const a = Number((rgba.a * alpha).toFixed(3));
  return `rgba(${rgba.r}, ${rgba.g}, ${rgba.b}, ${a})`;
}

/** Linear blend from `from` towards `to`; `t = 0` returns `from`. */
export function mix(from: string, to: string, t: number): string {
  const a = parseColor(from);
  const b = parseColor(to);
  if (!a || !b) return from;
  const channel = (x: number, y: number) =>
    Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(a.r, b.r)}${channel(a.g, b.g)}${channel(a.b, b.b)}`;
}

function isDarkSurface(color: string): boolean {
  const rgba = parseColor(color);
  if (!rgba) return true;
  return (0.299 * rgba.r + 0.587 * rgba.g + 0.114 * rgba.b) / 255 < 0.5;
}

function composite(foreground: string, background: string, roundChannels = false): string {
  const color = parseColor(foreground);
  const base = parseColor(background);
  if (!color || !base) return background;
  const channel = (value: number, under: number) => {
    const blended = value * color.a + under * (1 - color.a);
    return roundChannels ? Math.round(blended) : blended;
  };
  return `rgb(${channel(color.r, base.r)}, ${channel(color.g, base.g)}, ${channel(color.b, base.b)})`;
}

/** Resolve a theme colour over an opaque base for surfaces that must hide content behind them. */
export function opaqueColor(color: string, surface: string, isDark: boolean): string {
  const base = composite(surface, isDark ? "#000000" : "#ffffff");
  return composite(color, base);
}

function luminance(color: string): number {
  const rgba = parseColor(color);
  if (!rgba) return 0;
  const linear = (value: number) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(rgba.r) + 0.7152 * linear(rgba.g) + 0.0722 * linear(rgba.b);
}

function contrast(first: string, second: string): number {
  const a = luminance(first), b = luminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** Find the first discrete passing blend when the target already passes. */
function firstReadableMix(requested: string, target: string, readable: (color: string) => boolean): string {
  let low = 1, high = 255;
  while (low < high) {
    const step = Math.floor((low + high) / 2);
    if (readable(mix(requested, target, step / 255))) high = step;
    else low = step + 1;
  }
  return mix(requested, target, low / 255);
}

function accessibleMutedText(colors: PluginSurfaceColors, fills: ReturnType<typeof optionCardSurfaces>, isDark: boolean): string {
  const { foregroundMuted, foreground, surface0 } = colors;
  if (!parseColor(surface0) || !parseColor(foregroundMuted)) return foregroundMuted;
  // A renderer can also round each composited layer to 8-bit channels.
  const surfaces = fills.mutedStacks().flatMap(([base, ...layers]) => [false, true].map(round => ({
    surface: layers.reduce((under, layer) => composite(layer, under, round), base),
    round,
  })));
  const contrastOn = (color: string, { surface, round }: (typeof surfaces)[number]) =>
    contrast(composite(color, surface, round), surface);
  const readable = (color: string) => surfaces.every(surface => contrastOn(color, surface) >= 4.5);
  if (readable(foregroundMuted)) return foregroundMuted;

  const cardSurface = composite(fills.card.normal, surface0);
  const start = composite(foregroundMuted, cardSurface);
  const paintedForeground = composite(foreground, cardSurface);
  const [first, second] = isDark ? ["#ffffff", "#000000"] as const : ["#000000", "#ffffff"] as const;
  // Search an opaque, quantized endpoint, just like the candidates from mix().
  const target = [mix(paintedForeground, paintedForeground, 1), first, second].find(readable);
  if (target) return firstReadableMix(start, target, readable);
  // Some palettes can require opposite ink on different surfaces. When neither
  // extreme passes, keep the one with the better minimum rather than changing a fill.
  const minContrast = (color: string) => Math.min(...surfaces.map(surface => contrastOn(color, surface)));
  return minContrast(first) >= minContrast(second) ? first : second;
}

/** Preserve the requested colour when readable; otherwise mix towards black or white. */
function accessibleAccent(requested: string, colors: PluginSurfaceColors, isDark: boolean): { accent: string; solidSurfaces: boolean } {
  const base = colors.surface0;
  // Check text on neutral surfaces and on tinted labels. Include two raised
  // layers so a label nested inside a card has the same contrast guarantee.
  const raised = [0, isDark ? 0.03 : 0.025, isDark ? 0.06 : 0.045, 0.1]
    .map((alpha) => composite(withAlpha(colors.foreground, alpha), base));
  const surfaces = [...raised, ...raised.map((surface) => composite(withAlpha(colors.foreground, isDark ? 0.06 : 0.045), surface)),
    composite(isDark ? "rgba(0, 0, 0, 0.34)" : withAlpha(colors.foreground, 0.05), base)];
  const readable = (color: string) => surfaces.every((surface) =>
    contrast(color, surface) >= 4.5 &&
    contrast(color, composite(withAlpha(color, isDark ? 0.14 : 0.1), surface)) >= 4.5);
  if (readable(requested)) return { accent: requested, solidSurfaces: false };
  const targets = isDark ? ["#ffffff", "#000000"] : ["#000000", "#ffffff"];
  for (const target of targets) {
    if (!readable(target)) continue;
    return { accent: firstReadableMix(requested, target, readable), solidSurfaces: false };
  }
  // On midtone themes, dark code surfaces and light raised surfaces can need
  // opposite text colours. Use one solid host surface instead of returning
  // a colour that failed the contrast check. Black or white always passes
  // 4.5:1 against a single opaque sRGB background.
  const accent = contrast(base, "#ffffff") >= contrast(base, "#000000") ? "#ffffff" : "#000000";
  return { accent, solidSurfaces: true };
}

// PluginTheme only carries six colours, so every other surface is derived from
// the host foreground/accent with alpha. That keeps the plugin on-theme for any
// Paseo theme instead of hard-coding a palette that matches only one of them.
const themeCache = new Map<string, ExtendedThemeTokens>();
const THEME_CACHE_LIMIT = 8;

export function buildThemeTokens(
  colors: PluginSurfaceColors,
  preferences: EnhancerPreferences = DEFAULT_PREFERENCES,
): ExtendedThemeTokens {
  const codeFonts = resolveCodeFonts(preferences, Platform.OS);
  // History virtualization remounts rows. Share immutable derived tokens across
  // those mounts, even when the host supplies equivalent new input objects.
  const key = JSON.stringify([
    colors.surface0, colors.foreground, colors.foregroundMuted,
    colors.accent, colors.accentForeground, colors.statusDanger,
    preferences.accent, preferences.customAccent, preferences.customAccentEnabled,
    codeFonts.mono, codeFonts.code,
    preferences.textScale, preferences.frostedGlass,
  ]);
  const cached = themeCache.get(key);
  if (cached) {
    themeCache.delete(key);
    themeCache.set(key, cached);
    return cached;
  }
  const isDark = isDarkSurface(colors.surface0);
  const fg = colors.foreground;
  const customAccent = preferences.customAccentEnabled
    ? preferences.customAccent ?? DEFAULT_PREFERENCES.customAccent
    : undefined;
  const custom = customAccent
    ? accessibleAccent(customAccent, colors, isDark)
    : undefined;
  const accent = custom?.accent ?? ACCENT_PRESETS[preferences.accent] ?? colors.accent;
  const solidSurface = custom?.solidSurfaces ? colors.surface0 : undefined;
  const surface1 = solidSurface ?? withAlpha(fg, isDark ? 0.03 : 0.025);
  const surface2 = solidSurface ?? withAlpha(fg, isDark ? 0.06 : 0.045);
  const accentBg = solidSurface ?? withAlpha(accent, isDark ? 0.14 : 0.1);
  const cardSurfaces = optionCardSurfaces({ isDark, surface0: colors.surface0, surface1, surface2, accentBg });
  const success = isDark ? "#4cb782" : "#1f8a5b";
  const warning = isDark ? "#d9a53f" : "#a36a00";
  const danger = colors.statusDanger;
  const tint = isDark ? 0.1 : 0.08;
  const edge = isDark ? 0.22 : 0.18;
  const textScale = preferences.textScale;
  // A bubble sits over the calendar, so its fill must be opaque: a step below the
  // page in dark themes (the card reads as cut into the grid), plain white in
  // light ones. The page is the theme surface flattened over white, which is what
  // the calendar itself paints, so the step is measured from the same colour the
  // reader sees behind the card. The border and shadow do the separating when the
  // page is already at the darkest end of the scale. Ink falls back to black or
  // white only when the theme foreground cannot reach 4.5:1 on that fill.
  const bubblePage = opaqueColor(colors.surface0, "#ffffff", isDark);
  const bubbleSurface = isDark ? mix(bubblePage, "#000000", 0.32) : "#ffffff";
  const bubbleInk = contrast(colors.foreground, bubbleSurface) >= 4.5
    ? colors.foreground
    : contrast("#000000", bubbleSurface) >= contrast("#ffffff", bubbleSurface) ? "#000000" : "#ffffff";

  const tokens: ExtendedThemeTokens = {
    isDark,
    fontMono: codeFonts.mono,
    fontCode: codeFonts.code,
    fontUi: resolveUiFont(Platform.OS),

    textScale,
    fs: (base) => Math.round(base * textScale * 2) / 2,

    surface0: colors.surface0,
    surface1,
    surface2,
    surfaceCode: solidSurface ?? (isDark ? "rgba(0, 0, 0, 0.22)" : withAlpha(fg, 0.03)),
    // Translucent so the blur behind them reads, but still dense enough to
    // keep text legible over whatever scrolls past.
    surfaceGlass: solidSurface ?? (preferences.frostedGlass
      ? withAlpha(colors.surface0, isDark ? 0.52 : 0.64)
      : colors.surface0),
    surfaceCodeGlass: solidSurface ?? (preferences.frostedGlass
      ? isDark
        ? "rgba(0, 0, 0, 0.34)"
        : withAlpha(fg, 0.05)
      : isDark
        ? "rgba(0, 0, 0, 0.22)"
        : withAlpha(fg, 0.03)),

    foreground: fg,
    foregroundMuted: accessibleMutedText(colors, cardSurfaces, isDark),
    foregroundSubtle: withAlpha(colors.foregroundMuted, 0.7),

    accent,
    accentForeground: customAccent
      ? contrast(accent, "#ffffff") >= contrast(accent, "#000000") ? "#ffffff" : "#000000"
      : colors.accentForeground,
    accentBg,
    userSurface: withAlpha(fg, isDark ? 0.1 : 0.06),
    userBorder: withAlpha(fg, isDark ? 0.14 : 0.12),
    userText: fg,
    userTextMuted: colors.foregroundMuted,

    success,
    successBg: withAlpha(success, tint),
    successBorder: withAlpha(success, edge),

    warning,
    warningBg: withAlpha(warning, tint),
    warningBorder: withAlpha(warning, edge),

    danger,
    dangerBg: withAlpha(danger, tint),
    dangerBorder: withAlpha(danger, edge),

    border: withAlpha(fg, isDark ? 0.09 : 0.1),
    borderSubtle: withAlpha(fg, 0.06),
    bubbleSurface,
    bubbleBorder: withAlpha(fg, isDark ? 0.2 : 0.14),
    bubbleText: bubbleInk,
    bubbleShadow: Platform.OS === "web"
      // React Native Web reads `boxShadow`; the four shadow props are the native form.
      ? { boxShadow: isDark ? "0 6px 16px rgba(0, 0, 0, 0.55)" : "0 6px 16px rgba(0, 0, 0, 0.16)" }
      : {
        shadowColor: "#000000",
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: isDark ? 0.55 : 0.16,
        shadowRadius: 14,
        elevation: 8,
      },
    boxShadow: {
      shadowColor: "#000000",
      shadowOffset: { width: 0, height: 2 },
      shadowOpacity: isDark ? 0.12 : 0.08,
      shadowRadius: 5,
      elevation: 1,
    },

    // GitHub Dark Dimmed / GitHub Light
    syntax: {
      keyword: isDark ? "#f47067" : "#cf222e",
      string: isDark ? "#96d0ff" : "#0a3069",
      number: isDark ? "#6cb6ff" : "#0550ae",
      comment: isDark ? "#768390" : "#6e7781",
      property: isDark ? "#6cb6ff" : "#0550ae",
      function: isDark ? "#dcbdfb" : "#8250df",
      diffAddBg: withAlpha(success, tint),
      diffAddMarker: success,
      diffRemoveBg: withAlpha(danger, tint),
      diffRemoveMarker: danger,
      hunk: withAlpha(colors.foregroundMuted, 0.7),
    },
  };
  themeCache.set(key, tokens);
  if (themeCache.size > THEME_CACHE_LIMIT) themeCache.delete(themeCache.keys().next().value!);
  return tokens;
}
