import type { NoteMeta } from '@pebble/core';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useMemo, useState } from 'react';
import { Icon } from '../components/Icon';
import { useUiStore } from '../state/uiStore';
import { useVault, useVaultIndex } from '../vault/context';

export interface BoardViewProps {
  onOpenNote: (id: string) => void;
}

const ACCENT_CYCLE: ReadonlyArray<string | null> = [
  null,
  '#2f6feb',
  '#2da44e',
  '#bf8700',
  '#cf222e',
  '#8250df',
];

function nextAccentColor(current: string | undefined): string | null {
  const idx = ACCENT_CYCLE.indexOf(current ?? null);
  const next = ACCENT_CYCLE[(idx + 1) % ACCENT_CYCLE.length];
  return next ?? null;
}

function columnsForWidth(width: number): number {
  if (width >= 960) return 3;
  if (width >= 620) return 2;
  return 1;
}

export function BoardView({ onOpenNote }: BoardViewProps) {
  const vault = useVault();
  const index = useVaultIndex();
  const selectedTag = useUiStore((s) => s.selectedTag);
  const setSelectedTag = useUiStore((s) => s.setSelectedTag);

  const [showArchived, setShowArchived] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [columns, setColumns] = useState(3);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!scrollEl) return;
    setColumns(columnsForWidth(scrollEl.clientWidth));

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setColumns(columnsForWidth(entry.contentRect.width));
      }
    });
    observer.observe(scrollEl);
    return () => {
      observer.disconnect();
    };
  }, [scrollEl]);

  const { allTags, filteredNotes } = useMemo(() => {
    const tagSet = new Set<string>();
    const items: NoteMeta[] = [];

    for (const meta of Object.values(index)) {
      if (meta.kind === 'daily') {
        continue;
      }
      if (showDeleted) {
        if (meta.deletedAt === null) continue;
      } else {
        if (meta.deletedAt !== null) continue;
        if (showArchived ? !meta.archived : meta.archived) {
          continue;
        }
      }
      for (const tag of meta.tags) {
        tagSet.add(tag);
      }
      if (selectedTag !== null && !meta.tags.includes(selectedTag)) {
        continue;
      }
      items.push(meta);
    }

    items.sort((a, b) => {
      if (a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    return {
      allTags: [...tagSet].sort((a, b) => a.localeCompare(b)),
      filteredNotes: items,
    };
  }, [index, showArchived, showDeleted, selectedTag]);

  const filterTags = useMemo(() => {
    if (selectedTag === null || allTags.includes(selectedTag)) {
      return allTags;
    }
    return [...allTags, selectedTag].sort((a, b) => a.localeCompare(b));
  }, [allTags, selectedTag]);

  const rows = useMemo(() => {
    const grouped: NoteMeta[][] = [];
    for (let i = 0; i < filteredNotes.length; i += columns) {
      grouped.push(filteredNotes.slice(i, i + columns));
    }
    return grouped;
  }, [filteredNotes, columns]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollEl,
    estimateSize: () => 228,
    overscan: 4,
  });

  const handleCreate = async (kind: 'card' | 'note') => {
    const id = await vault.createNote(kind);
    onOpenNote(id);
  };

  return (
    <section className="view-container" aria-label="Board">
      <header className="view-header">
        <div>
          <h1 className="view-title">Board</h1>
          <p className="view-subtitle">
            {filteredNotes.length} {filteredNotes.length === 1 ? 'item' : 'items'}
            {showDeleted ? ' (deleted)' : showArchived ? ' (archived)' : ''}
          </p>
        </div>
        <div className="view-toolbar">
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleCreate('card')}
          >
            <Icon name="plus" size={16} />
            <span>New Card</span>
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => void handleCreate('note')}
          >
            <Icon name="plus" size={16} />
            <span>New Note</span>
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={showArchived}
            onClick={() => {
              setShowArchived(!showArchived);
              setShowDeleted(false);
            }}
          >
            <Icon name="archive" size={16} />
            <span>{showArchived ? 'Hide Archived' : 'Archived'}</span>
          </button>
          <button
            type="button"
            className="btn"
            aria-pressed={showDeleted}
            onClick={() => {
              setShowDeleted(!showDeleted);
              setShowArchived(false);
            }}
          >
            <Icon name="trash" size={16} />
            <span>{showDeleted ? 'Hide Deleted' : 'Deleted'}</span>
          </button>
        </div>
      </header>

      {(allTags.length > 0 || selectedTag !== null) && (
        <div className="board-filters" role="group" aria-label="Filter by tag">
          <button
            type="button"
            className="chip"
            aria-pressed={selectedTag === null}
            onClick={() => setSelectedTag(null)}
          >
            All
          </button>
          {filterTags.map((tag) => (
            <button
              key={tag}
              type="button"
              className="chip"
              aria-pressed={selectedTag === tag}
              onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
            >
              #{tag}
            </button>
          ))}
        </div>
      )}

      {filteredNotes.length === 0 ? (
        <div className="card">
          <p className="view-subtitle">
            No {showDeleted ? 'deleted ' : showArchived ? 'archived ' : ''}cards or notes match the current filter.
          </p>
        </div>
      ) : (
        <div ref={setScrollEl} className="board-scroll">
          <div
            className="board-virtual-inner"
            style={{ height: `${virtualizer.getTotalSize()}px` }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const rowNotes = rows[virtualRow.index] ?? [];
              return (
                <div
                  key={virtualRow.key}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  className="board-virtual-row"
                  style={{
                    transform: `translateY(${virtualRow.start}px)`,
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                  }}
                >
                  {rowNotes.map((meta) => {
                    const displayTitle =
                      meta.title.trim().length > 0 ? meta.title : 'Untitled';
                    return (
                      <article
                        key={meta.id}
                        className={
                          meta.accentColor !== undefined
                            ? 'card board-card board-card-accent'
                            : 'card board-card'
                        }
                        style={
                          meta.accentColor !== undefined
                            ? { borderTopColor: meta.accentColor }
                            : undefined
                        }
                      >
                        <div>
                          <div className="board-card-header">
                            <h2 className="board-card-title">
                              <button
                                type="button"
                                className="board-card-open"
                                onClick={() => onOpenNote(meta.id)}
                              >
                                {displayTitle}
                              </button>
                            </h2>
                            <div className="board-card-meta">
                              <span className="badge">{meta.kind}</span>
                              {meta.pinned && <span className="badge">Pinned</span>}
                              {meta.archived && <span className="badge">Archived</span>}
                              {meta.deletedAt !== null && <span className="badge">Deleted</span>}
                            </div>
                          </div>
                          {meta.excerpt.trim().length > 0 && (
                            <p className="board-card-excerpt">{meta.excerpt}</p>
                          )}
                        </div>

                        {meta.tags.length > 0 && (
                          <div className="board-card-meta">
                            {meta.tags.slice(0, 4).map((tag) => (
                              <span key={tag} className="chip">
                                #{tag}
                              </span>
                            ))}
                          </div>
                        )}

                        <div className="board-card-actions">
                          {meta.deletedAt !== null ? (
                            <button
                              type="button"
                              className="btn btn-sm"
                              aria-label={`Restore ${displayTitle}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void vault.setNoteMeta(meta.id, { deletedAt: null });
                              }}
                            >
                              <span>Restore</span>
                            </button>
                          ) : (
                            <>
                              <button
                                type="button"
                                className="btn btn-sm"
                                aria-label={meta.pinned ? `Unpin ${displayTitle}` : `Pin ${displayTitle}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void vault.setNoteMeta(meta.id, { pinned: !meta.pinned });
                                }}
                              >
                                <Icon name="pin" size={14} />
                                <span>{meta.pinned ? 'Unpin' : 'Pin'}</span>
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                aria-label={
                                  meta.archived ? `Restore ${displayTitle}` : `Archive ${displayTitle}`
                                }
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void vault.setNoteMeta(meta.id, { archived: !meta.archived });
                                }}
                              >
                                <Icon name="archive" size={14} />
                                <span>{meta.archived ? 'Restore' : 'Archive'}</span>
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm"
                                aria-label={`Accent: cycle for ${displayTitle}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void vault.setNoteMeta(meta.id, {
                                    accentColor: nextAccentColor(meta.accentColor),
                                  });
                                }}
                              >
                                <span>Accent</span>
                              </button>
                              <button
                                type="button"
                                className="btn btn-sm btn-danger"
                                aria-label={`Delete ${displayTitle}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void vault.setNoteMeta(meta.id, {
                                    deletedAt: new Date().toISOString(),
                                  });
                                }}
                              >
                                <Icon name="trash" size={14} />
                                <span>Delete</span>
                              </button>
                            </>
                          )}
                        </div>
                      </article>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
