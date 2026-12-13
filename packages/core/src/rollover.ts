import type * as Y from 'yjs';
import { getBody, getRollover, setRolloverEntry } from './crdt';
import { addDays, isIsoDate } from './ids';
import { extractTasks } from './markdown';
import type { Task } from './types';

export const ROLLOVER_LOOKBACK_DAYS = 60;

/**
 * Extract all unchecked tasks from a source daily note's carried blocks (by date asc)
 * followed by its body, preserving relative indentation normalised to min indent 0.
 */
export function buildCarriedMarkdown(source: Y.Doc): string {
  const unchecked: Task[] = [];

  for (const entry of getRollover(source)) {
    for (const task of extractTasks(entry.markdown)) {
      if (!task.checked) {
        unchecked.push(task);
      }
    }
  }

  for (const task of extractTasks(getBody(source))) {
    if (!task.checked) {
      unchecked.push(task);
    }
  }

  if (unchecked.length === 0) {
    return '';
  }

  const minIndent = Math.min(...unchecked.map((task) => task.indent));
  return unchecked
    .map((task) => {
      if (minIndent === 0) {
        return task.raw;
      }
      const normalizedIndent = Math.max(0, task.indent - minIndent);
      return ' '.repeat(normalizedIndent) + task.raw.replace(/^\s+/, '');
    })
    .join('\n');
}

/**
 * Roll over unchecked tasks from the most recent prior daily note within the lookback window
 * into today's Y.Map('rollover') if today does not already have any rollover entry.
 */
export async function rollover(
  today: Y.Doc,
  todayDate: string,
  getDaily: (date: string) => Promise<Y.Doc | null>,
  lookback = ROLLOVER_LOOKBACK_DAYS,
): Promise<{ status: 'rolled' | 'already' | 'no-source'; sourceDate?: string }> {
  if (!isIsoDate(todayDate)) {
    throw new Error(`Invalid todayDate: ${todayDate}`);
  }

  if (today.getMap('rollover').size > 0) {
    return { status: 'already' };
  }

  for (let offset = 1; offset <= lookback; offset++) {
    const candidateDate = addDays(todayDate, -offset);
    const candidateDoc = await getDaily(candidateDate);
    if (!candidateDoc) {
      continue;
    }

    const carriedMarkdown = buildCarriedMarkdown(candidateDoc);
    if (carriedMarkdown.length > 0) {
      setRolloverEntry(today, candidateDate, carriedMarkdown);
      return { status: 'rolled', sourceDate: candidateDate };
    }
  }

  return { status: 'no-source' };
}
