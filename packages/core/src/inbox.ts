import type * as Y from 'yjs';
import type { CaptureItem } from './types';

/**
 * Idempotently drain queued capture items into today's note Y.Doc in a single transaction.
 * Items are ordered by capturedAt ascending, then id ascending.
 */
export function drainCapturesInto(
  today: Y.Doc,
  items: CaptureItem[],
): { applied: string[]; skipped: string[] } {
  const sorted = [...items].sort((a, b) => {
    if (a.capturedAt < b.capturedAt) return -1;
    if (a.capturedAt > b.capturedAt) return 1;
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });

  const captures = today.getMap('captures');
  const seen = new Set<string>();
  const toApply: CaptureItem[] = [];
  const applied: string[] = [];
  const skipped: string[] = [];

  for (const item of sorted) {
    if (captures.has(item.id) || seen.has(item.id)) {
      skipped.push(item.id);
      continue;
    }
    seen.add(item.id);
    toApply.push(item);
    applied.push(item.id);
  }

  if (toApply.length > 0) {
    today.transact(() => {
      const bodyText = today.getText('body');
      for (const item of toApply) {
        const currentLen = bodyText.length;
        const insertion = currentLen > 0 ? `\n\n${item.text}` : item.text;
        bodyText.insert(currentLen, insertion);
        captures.set(item.id, item.capturedAt);
      }
    });
  }

  return { applied, skipped };
}
