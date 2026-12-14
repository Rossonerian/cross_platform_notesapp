import type { NoteMeta } from '@pebble/core';

export interface BacklinksDrawerProps {
  noteTitle: string;
  noteId: string;
  index: Record<string, NoteMeta>;
  onOpenNote: (id: string) => void;
}

export function BacklinksDrawer({
  noteTitle,
  noteId,
  index,
  onOpenNote,
}: BacklinksDrawerProps) {
  const normalizedTitle = noteTitle.trim().toLowerCase();
  const backlinks =
    normalizedTitle.length === 0
      ? []
      : Object.values(index)
          .filter(
            (meta) =>
              meta.id !== noteId &&
              meta.deletedAt === null &&
              meta.links.some((link) => link.trim().toLowerCase() === normalizedTitle),
          )
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return (
    <details className="card backlinks-drawer">
      <summary className="backlinks-summary">
        <span>Backlinks</span>
        <span className="badge">{backlinks.length}</span>
      </summary>
      {backlinks.length === 0 ? (
        <p className="view-subtitle">No incoming [[links]] yet.</p>
      ) : (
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
                className="btn backlink-item"
                onClick={() => onOpenNote(item.id)}
              >
                <span>{label}</span>
                <span className="badge">{item.kind}</span>
              </button>
            );
          })}
        </div>
      )}
    </details>
  );
}
