import type { NoteMeta } from '@pebble/core';

export interface BacklinksDrawerProps {
  noteTitle: string;
  /** Set for daily notes, which can also be linked by date: [[2026-12-24]]. */
  dailyDate?: string;
  noteId: string;
  index: Record<string, NoteMeta>;
  onOpenNote: (id: string) => void;
}

export function BacklinksDrawer({
  noteTitle,
  dailyDate,
  noteId,
  index,
  onOpenNote,
}: BacklinksDrawerProps) {
  const normalizedTitle = noteTitle.trim().toLowerCase();
  const names = [normalizedTitle, dailyDate ?? ''].filter((name) => name.length > 0);
  const backlinks =
    names.length === 0
      ? []
      : Object.values(index)
          .filter(
            (meta) =>
              meta.id !== noteId &&
              meta.deletedAt === null &&
              meta.links.some((link) => names.includes(link.trim().toLowerCase())),
          )
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  if (backlinks.length === 0) {
    return null;
  }

  return (
    <details className="backlinks-drawer">
      <summary className="backlinks-summary">
        <span>
          {backlinks.length === 1 ? '1 note links here' : `${backlinks.length} notes link here`}
        </span>
      </summary>
      <div className="backlinks-list">
        {backlinks.map((item) => {
          const label =
            item.title.trim().length > 0
              ? item.title
              : item.dailyDate ?? 'Untitled';
          return (
            <button
              key={item.id}
              type="button"
              className="backlink-item"
              onClick={() => onOpenNote(item.id)}
            >
              {label}
            </button>
          );
        })}
      </div>
    </details>
  );
}
