import type { ThemePack } from '../contract.js';
import { DEFAULT_SEED, tokensFromSeed } from '../m3-palette.js';

export const pack: ThemePack = {
  id: 'material-you',
  label: 'Material You',
  iconSet: 'rounded',
  nativeMaterial: 'none',
  light: tokensFromSeed(DEFAULT_SEED, 'light'),
  dark: tokensFromSeed(DEFAULT_SEED, 'dark'),
};
