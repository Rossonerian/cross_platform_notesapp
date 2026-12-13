import type { ThemePack } from '../contract.js';
import { icons as ink } from './ink.js';
import { icons as pixel } from './pixel.js';
import { icons as rounded } from './rounded.js';
import { icons as soft } from './soft.js';

export const ICON_NAMES = [
  'today', 'board', 'canvas', 'search', 'plus', 'pin', 'archive', 'trash', 'settings', 'sun', 'moon',
  'check', 'sync', 'sync-off', 'capture', 'export', 'import', 'close', 'chevron',
] as const;
export type IconName = (typeof ICON_NAMES)[number];

/**
 * One icon set: inner SVG markup per icon for a 24×24 viewBox, drawn with `currentColor`
 * (no <svg> wrapper, no fixed colours, no scripts or event attributes).
 */
export type IconSet = Record<IconName, string>;

const SETS: Record<ThemePack['iconSet'], IconSet> = { soft, rounded, pixel, ink };

/** Full SVG element markup for an icon in the given set. */
export function iconSvg(set: ThemePack['iconSet'], name: IconName, size = 20): string {
  const attrs = set === 'pixel' ? 'shape-rendering="crispEdges"' : 'stroke-linecap="round" stroke-linejoin="round"';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true" focusable="false" ${attrs}>${SETS[set][name]}</svg>`;
}

export { ink, pixel, rounded, soft };
