import type { NoteMeta, NoteRegistryEntry } from './types';

export function toRegistryEntry(
  meta: NoteMeta,
  encrypted: boolean,
): NoteRegistryEntry {
  const entry: NoteRegistryEntry = {
    id: meta.id,
    kind: meta.kind,
    deletedAt: meta.deletedAt,
  };
  if (meta.dailyDate !== undefined) {
    entry.dailyDate = meta.dailyDate;
  }
  if (!encrypted) {
    entry.plainIndex = {
      title: meta.title,
      tags: meta.tags,
      pinned: meta.pinned,
      archived: meta.archived,
    };
  }
  return entry;
}
