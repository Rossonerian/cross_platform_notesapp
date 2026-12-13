import {
  argbFromHex,
  Hct,
  hexFromArgb,
  MaterialDynamicColors,
  SchemeTonalSpot,
  type DynamicColor,
} from '@material/material-color-utilities';
import type { Mode, ThemeTokens } from './contract.js';
import { contrastRatio, parseHex, relativeLuminance } from './contrast.js';

export const DEFAULT_SEED = '#6750A4';

const mdc = new MaterialDynamicColors();

/**
 * Adjusts `fgHex` tone in HCT toward black (0) or white (100) until
 * `contrastRatio(candidate, bgHex) >= minRatio`.
 */
function ensureContrast(fgHex: string, bgHex: string, minRatio: number): string {
  if (contrastRatio(fgHex, bgHex) >= minRatio) {
    return fgHex;
  }

  const bgLuminance = relativeLuminance(bgHex);
  const targetTone = bgLuminance > 0.179 ? 0 : 100;
  const hct = Hct.fromInt(argbFromHex(fgHex));
  const startTone = Math.round(hct.tone);
  const direction = targetTone === 0 ? -1 : 1;

  for (let tone = startTone + direction; direction < 0 ? tone >= 0 : tone <= 100; tone += direction) {
    const candidate = hexFromArgb(Hct.from(hct.hue, hct.chroma, tone).toInt());
    if (contrastRatio(candidate, bgHex) >= minRatio) {
      return candidate;
    }
  }

  return targetTone === 0 ? '#000000' : '#ffffff';
}

function toRgba(hex: string, alpha: number): string {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * Generates Material You (M3 Tonal Spot) theme tokens from a hex seed and mode.
 */
export function tokensFromSeed(seed: string, mode: Mode): ThemeTokens {
  const isDark = mode === 'dark';
  const scheme = new SchemeTonalSpot(Hct.fromInt(argbFromHex(seed)), isDark, 0);
  const hex = (dc: DynamicColor): string => hexFromArgb(dc.getArgb(scheme));

  const surfaceCanvas = hex(mdc.surface());
  const surfaceCard = hex(mdc.surfaceContainerLow());
  const surfaceRaised = hex(mdc.surfaceContainerHigh());
  const surfaceOverlay = hex(mdc.surfaceContainerHighest());
  const borderSubtle = hex(mdc.outlineVariant());
  const borderStrong = hex(mdc.outline());

  const accent = hex(mdc.primary());
  const accentHct = Hct.fromInt(argbFromHex(accent));
  const accentStrongTone = isDark
    ? Math.min(100, accentHct.tone + 10)
    : Math.max(0, accentHct.tone - 10);
  const accentStrong = hexFromArgb(
    Hct.from(accentHct.hue, accentHct.chroma, accentStrongTone).toInt(),
  );
  const accentContainer = hex(mdc.primaryContainer());
  const onAccentContainer = ensureContrast(
    hex(mdc.onPrimaryContainer()),
    accentContainer,
    4.5,
  );

  const textPrimary = ensureContrast(hex(mdc.onSurface()), surfaceCard, 4.5);
  const textSecondary = hex(mdc.onSurfaceVariant());
  const textOnAccent = ensureContrast(hex(mdc.onPrimary()), accent, 4.5);
  const focusRing = ensureContrast(accent, surfaceCanvas, 3.0);

  const editorBg = hex(mdc.surfaceContainerLowest());
  const editorFg = ensureContrast(hex(mdc.onSurface()), editorBg, 4.5);
  const editorMuted = ensureContrast(hex(mdc.onSurfaceVariant()), editorBg, 4.5);
  const editorLink = ensureContrast(accent, editorBg, 4.5);
  const editorCodeBg = hex(mdc.surfaceContainer());
  const editorSelection = toRgba(accent, 0.25);

  const danger = hex(mdc.error());
  const success = isDark ? '#6DD58C' : '#1B6E2D';
  const warning = isDark ? '#FFB74D' : '#8A5300';
  const tagBg = hex(mdc.tertiaryContainer());
  const tagFg = hex(mdc.tertiary());

  return {
    'surface-canvas': surfaceCanvas,
    'surface-card': surfaceCard,
    'surface-raised': surfaceRaised,
    'surface-overlay': surfaceOverlay,
    'border-subtle': borderSubtle,
    'border-strong': borderStrong,
    'material-blur': '0px',
    'material-saturate': '100%',
    'elevation-1': 'none',
    'elevation-2': 'none',
    'pattern-overlay': 'none',
    'text-primary': textPrimary,
    'text-secondary': textSecondary,
    'text-on-accent': textOnAccent,
    'editor-bg': editorBg,
    'editor-fg': editorFg,
    'editor-muted': editorMuted,
    'editor-link': editorLink,
    'editor-code-bg': editorCodeBg,
    'editor-selection': editorSelection,
    'accent': accent,
    'accent-strong': accentStrong,
    'accent-container': accentContainer,
    'on-accent-container': onAccentContainer,
    'focus-ring': focusRing,
    'danger': danger,
    'success': success,
    'warning': warning,
    'tag-bg': tagBg,
    'tag-fg': tagFg,
    'font-display': '"Plus Jakarta Sans Variable", system-ui, -apple-system, sans-serif',
    'font-ui': '"Plus Jakarta Sans Variable", system-ui, -apple-system, sans-serif',
    'font-body': '"Plus Jakarta Sans Variable", system-ui, -apple-system, sans-serif',
    'font-mono': '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
    'radius-sm': '12px',
    'radius-md': '20px',
    'radius-lg': '28px',
    'radius-pill': '999px',
    'space-unit': '4px',
    'dur-fast': '150ms',
    'dur-base': '300ms',
    'dur-slow': '500ms',
    'ease-standard': 'cubic-bezier(0.2, 0, 0, 1)',
    'ease-emphasized': 'cubic-bezier(0.2, 0, 0, 1)',
    'ease-enter': 'cubic-bezier(0.05, 0.7, 0.1, 1)',
  };
}
