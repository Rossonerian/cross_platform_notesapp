import * as Y from 'yjs';
import {
  extractExcerpt,
  extractLinks,
  extractTags,
  extractTitle,
  toggleTaskAt,
} from './markdown';
import type { NoteKind, NoteMeta } from './types';

function isNoteKind(value: unknown): value is NoteKind {
  return value === 'daily' || value === 'card' || value === 'note';
}

/**
 * Create a new Y.Doc representing a Pebble note with initialized metadata and optional body.
 * Daily notes never accept initial body text.
 */
export function createNoteDoc(init: {
  kind: NoteKind;
  createdAt: string;
  dailyDate?: string;
  body?: string;
  seed?: boolean;
  accentColor?: string;
}): Y.Doc {
  if (init.kind === 'daily' && init.body !== undefined) {
    throw new Error('Daily notes cannot be initialized with body text');
  }

  const doc = new Y.Doc();
  doc.transact(() => {
    const meta = doc.getMap('meta');
    meta.set('kind', init.kind);
    if (init.dailyDate !== undefined) {
      meta.set('dailyDate', init.dailyDate);
    }
    meta.set('pinned', false);
    meta.set('archived', false);
    if (init.accentColor !== undefined) {
      meta.set('accentColor', init.accentColor);
    }
    meta.set('createdAt', init.createdAt);
    meta.set('updatedAt', init.createdAt);
    meta.set('deletedAt', null);
    meta.set('seed', init.seed ?? false);
    meta.set('fmTags', []);

    if (init.body !== undefined && init.body.length > 0) {
      doc.getText('body').insert(0, init.body);
    }
  });

  return doc;
}

/** Read the plain Markdown body from a note Y.Doc. */
export function getBody(doc: Y.Doc): string {
  return doc.getText('body').toString();
}

/** Read the CRDT metadata map from a note Y.Doc with safe defaults. */
export function getDocMeta(doc: Y.Doc): {
  kind: NoteKind;
  dailyDate?: string;
  pinned: boolean;
  archived: boolean;
  accentColor?: string;
  createdAt: string;
  updatedAt: string;
  deletedAt: string | null;
  seed: boolean;
  fmTags: string[];
} {
  const meta = doc.getMap('meta');
  const rawKind = meta.get('kind');
  const kind: NoteKind = isNoteKind(rawKind) ? rawKind : 'note';
  const rawDailyDate = meta.get('dailyDate');
  const rawAccentColor = meta.get('accentColor');
  const rawCreatedAt = meta.get('createdAt');
  const rawUpdatedAt = meta.get('updatedAt');
  const rawDeletedAt = meta.get('deletedAt');
  const rawFmTags = meta.get('fmTags');

  const createdAt = typeof rawCreatedAt === 'string' ? rawCreatedAt : '';
  const updatedAt = typeof rawUpdatedAt === 'string' ? rawUpdatedAt : createdAt;

  return {
    kind,
    ...(typeof rawDailyDate === 'string' ? { dailyDate: rawDailyDate } : {}),
    pinned: Boolean(meta.get('pinned')),
    archived: Boolean(meta.get('archived')),
    ...(typeof rawAccentColor === 'string' ? { accentColor: rawAccentColor } : {}),
    createdAt,
    updatedAt,
    deletedAt: typeof rawDeletedAt === 'string' ? rawDeletedAt : null,
    seed: Boolean(meta.get('seed')),
    fmTags: Array.isArray(rawFmTags)
      ? rawFmTags.filter((tag): tag is string => typeof tag === 'string')
      : [],
  };
}

/** Atomically update metadata fields on a note Y.Doc in a single transaction. */
export function setDocMeta(
  doc: Y.Doc,
  patch: Partial<{
    pinned: boolean;
    archived: boolean;
    accentColor: string | null;
    deletedAt: string | null;
    updatedAt: string;
    fmTags: string[];
  }>,
): void {
  doc.transact(() => {
    const meta = doc.getMap('meta');
    if (patch.pinned !== undefined) {
      meta.set('pinned', patch.pinned);
    }
    if (patch.archived !== undefined) {
      meta.set('archived', patch.archived);
    }
    if (patch.accentColor !== undefined) {
      if (patch.accentColor === null) {
        meta.delete('accentColor');
      } else {
        meta.set('accentColor', patch.accentColor);
      }
    }
    if (patch.deletedAt !== undefined) {
      meta.set('deletedAt', patch.deletedAt);
    }
    if (patch.updatedAt !== undefined) {
      meta.set('updatedAt', patch.updatedAt);
    }
    if (patch.fmTags !== undefined) {
      meta.set('fmTags', [...patch.fmTags]);
    }
  });
}

/** Derive the indexed NoteMeta view from a note Y.Doc's body, rollover blocks, and metadata. */
export function deriveNoteMeta(doc: Y.Doc, id: string): NoteMeta {
  const body = getBody(doc);
  const docMeta = getDocMeta(doc);
  const carriedMarkdown = getRollover(doc)
    .map((entry) => entry.markdown)
    .join('\n');
  const tagSource = carriedMarkdown.length > 0 ? `${body}\n${carriedMarkdown}` : body;

  const tagSet = new Set<string>(extractTags(tagSource));
  for (const tag of docMeta.fmTags) {
    tagSet.add(tag.toLowerCase());
  }

  return {
    id,
    kind: docMeta.kind,
    ...(docMeta.dailyDate !== undefined ? { dailyDate: docMeta.dailyDate } : {}),
    title: extractTitle(body),
    excerpt: extractExcerpt(body),
    tags: Array.from(tagSet).sort(),
    links: extractLinks(body),
    pinned: docMeta.pinned,
    archived: docMeta.archived,
    ...(docMeta.accentColor !== undefined ? { accentColor: docMeta.accentColor } : {}),
    createdAt: docMeta.createdAt,
    updatedAt: docMeta.updatedAt,
    deletedAt: docMeta.deletedAt,
  };
}

/** Return all rollover entries from a note Y.Doc sorted by sourceDate ascending. */
export function getRollover(doc: Y.Doc): Array<{ sourceDate: string; markdown: string }> {
  const rolloverMap = doc.getMap('rollover');
  const entries: Array<{ sourceDate: string; markdown: string }> = [];

  for (const [sourceDate, value] of rolloverMap.entries()) {
    if (typeof value === 'string') {
      entries.push({ sourceDate, markdown: value });
    }
  }

  entries.sort((a, b) => (a.sourceDate < b.sourceDate ? -1 : a.sourceDate > b.sourceDate ? 1 : 0));
  return entries;
}

/** Set a rollover entry for a given sourceDate in a single transaction. */
export function setRolloverEntry(doc: Y.Doc, sourceDate: string, markdown: string): void {
  doc.transact(() => {
    doc.getMap('rollover').set(sourceDate, markdown);
  });
}

/** Toggle a checkbox line inside a specific rollover entry in a single transaction. */
export function toggleCarriedTask(doc: Y.Doc, sourceDate: string, line: number): void {
  const rolloverMap = doc.getMap('rollover');
  const existing = rolloverMap.get(sourceDate);
  if (typeof existing !== 'string') {
    return;
  }

  const updated = toggleTaskAt(existing, line);
  if (updated === existing) {
    return;
  }

  doc.transact(() => {
    rolloverMap.set(sourceDate, updated);
  });
}

/** Encode the full state of a note Y.Doc as a Yjs binary update. */
export function encodeDoc(doc: Y.Doc): Uint8Array {
  return Y.encodeStateAsUpdate(doc);
}

/** Apply a Yjs binary update to a note Y.Doc. */
export function applyUpdate(doc: Y.Doc, u: Uint8Array, origin?: unknown): void {
  Y.applyUpdate(doc, u, origin);
}

/** Merge multiple Yjs binary updates into a single compacted update. */
export function mergeUpdates(us: Uint8Array[]): Uint8Array {
  return Y.mergeUpdates(us);
}
