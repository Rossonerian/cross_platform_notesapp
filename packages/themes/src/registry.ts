import {
  TOKEN_KEYS,
  type Mode,
  type ThemeId,
  type ThemePack,
  type ThemeTokens,
} from './contract.js';
import { tokensFromSeed } from './m3-palette.js';
import { pack as liquidGlassPack } from './packs/liquid-glass.js';
import { pack as materialYouPack } from './packs/material-you.js';
import { pack as pixelArtPack } from './packs/pixel-art.js';
import { pack as vectorArtPack } from './packs/vector-art.js';

export const THEME_IDS: readonly ThemeId[] = [
  'liquid-glass',
  'material-you',
  'pixel-art',
  'vector-art',
] as const;

export const THEMES: Record<ThemeId, ThemePack> = {
  'liquid-glass': liquidGlassPack,
  'material-you': materialYouPack,
  'pixel-art': pixelArtPack,
  'vector-art': vectorArtPack,
};

export function getTokens(id: ThemeId, mode: Mode, seed?: string): ThemeTokens {
  if (id === 'material-you' && seed !== undefined) {
    return tokensFromSeed(seed, mode);
  }
  return THEMES[id][mode];
}

export function getPack(id: ThemeId): Omit<ThemePack, 'light' | 'dark'> {
  const pack = THEMES[id];
  return {
    id: pack.id,
    label: pack.label,
    iconSet: pack.iconSet,
    nativeMaterial: pack.nativeMaterial,
  };
}

export function applyTheme(
  root: HTMLElement,
  id: ThemeId,
  mode: Mode,
  seed?: string,
): void {
  root.dataset.theme = id;
  root.dataset.mode = mode;
  const tokens = getTokens(id, mode, seed);
  for (const key of TOKEN_KEYS) {
    root.style.setProperty(`--${key}`, tokens[key]);
  }
}
