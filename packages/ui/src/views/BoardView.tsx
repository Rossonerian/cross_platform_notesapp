import type { NoteMeta } from '@pebble/core';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import { Icon } from '../components/Icon';
import { useUiStore } from '../state/uiStore';
import { useVault, useVaultIndex } from '../vault/context';
import { BoardCard } from './BoardCard';

export interface BoardViewProps {
  onOpenNote: (id: string) => void;
  onCreateNote?: (kind: 'card' | 'note') => void;
}

function columnsForWidth(width: number): number {
  if (width >= 960) return 3;
  if (width >= 620) return 2;
  return 1;
}

function filterButtonStyle(active: boolean): CSSProperties {
  return {
    background: 'transparent',
    border: 0,
    borderBottom: active ? '2px solid var(--accent)' : '2px solid transparent',
    borderRadius: 0,
    padding: '6px 4px',
    fontFamily: 'var(--font-ui)',
    fontSize: '0.875rem',
    fontWeight: active ? 600 : 500,
    color: active ? 'var(--text-primary)' : 'var(--text-secondary)',
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
}

export function BoardView({ onOpenNote, onCreateNote }: BoardViewProps) {
  const vault = useVault();
  const index = useVaultIndex();
  const selectedTag = useUiStore((s) => s.selectedTag);
  const setSelectedTag = useUiStore((s) => s.setSelectedTag);
  const showToast = useUiStore((s) => s.showToast);
  const showUndoToast = useUiStore((s) => s.showUndoToast);

  const [showArchived, setShowArchived] = useState(false);
  const [showDeleted, setShowDeleted] = useState(false);
  const [columns, setColumns] = useState(() =>
    typeof window !== 'undefined' ? columnsForWidth(window.innerWidth) : 3,
  );
  const [scrollMargin, setScrollMargin] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const isPhone = columns === 1;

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
      if (b.updatedAt > a.updatedAt) return 1;
      if (b.updatedAt < a.updatedAt) return -1;
      return 0;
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

  const hasLead =
    !showDeleted && !showArchived && filteredNotes[0]?.pinned === true;

  const rows = useMemo(() => {
    const grouped: NoteMeta[][] = [];
    if (filteredNotes.length === 0) {
      return grouped;
    }
    if (hasLead && columns === 3) {
      grouped.push(filteredNotes.slice(0, 2));
      for (let i = 2; i < filteredNotes.length; i += 3) {
        grouped.push(filteredNotes.slice(i, i + 3));
      }
      return grouped;
    }
    if (hasLead && columns === 2) {
      grouped.push(filteredNotes.slice(0, 1));
      for (let i = 1; i < filteredNotes.length; i += 2) {
        grouped.push(filteredNotes.slice(i, i + 2));
      }
      return grouped;
    }
    for (let i = 0; i < filteredNotes.length; i += columns) {
      grouped.push(filteredNotes.slice(i, i + columns));
    }
    return grouped;
  }, [filteredNotes, columns, hasLead]);

  const measureLayout = useCallback(() => {
    const el = listRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setScrollMargin(Math.round(rect.top + window.scrollY));
    setColumns(columnsForWidth(el.clientWidth));
  }, []);

  useLayoutEffect(() => {
    if (filteredNotes.length === 0) return;
    measureLayout();

    const el = listRef.current;
    if (!el) return;
    const shell = el.closest('.app-shell');

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measureLayout);
      return () => {
        window.removeEventListener('resize', measureLayout);
      };
    }

    const observer = new ResizeObserver(() => {
      measureLayout();
    });
    observer.observe(el);
    if (shell instanceof Element && shell !== el) {
      observer.observe(shell);
    }

    return () => {
      observer.disconnect();
    };
  }, [filteredNotes.length, measureLayout]);

  const virtualizer = useWindowVirtualizer({
    count: rows.length,
    estimateSize: (i) => {
      if (i === 0 && hasLead) {
        return columns === 1 ? 260 : 300;
      }
      return columns === 1 ? 180 : 228;
    },
    overscan: columns === 1 ? 2 : 3,
    scrollMargin,
    getItemKey: (i) => rows[i]?.map((n) => n.id).join(':') ?? i,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, columns, hasLead, scrollMargin]);

  const saveMeta = useCallback(
    (id: string, patch: Parameters<typeof vault.setNoteMeta>[1]) => {
      vault.setNoteMeta(id, patch).catch(() => {
        showToast({ kind: 'error', text: 'Could not save the change to this note.' });
      });
    },
    [vault, showToast],
  );

  const handleTogglePin = useCallback(
    (id: string, pinned: boolean) => {
      saveMeta(id, { pinned });
    },
    [saveMeta],
  );

  const handleToggleArchive = useCallback(
    (id: string, archived: boolean) => {
      saveMeta(id, { archived });
    },
    [saveMeta],
  );

  const handleSelectColor = useCallback(
    (id: string, color: string | null) => {
      saveMeta(id, { accentColor: color });
    },
    [saveMeta],
  );

  const handleRestoreDeleted = useCallback(
    (id: string) => {
      saveMeta(id, { deletedAt: null });
    },
    [saveMeta],
  );

  const handleDelete = useCallback(
    (meta: NoteMeta) => {
      const displayTitle = meta.title.trim().length > 0 ? meta.title : 'Untitled';
      const previousDeletedAt = meta.deletedAt;
      void vault
        .setNoteMeta(meta.id, { deletedAt: new Date().toISOString() })
        .then(() => {
          showUndoToast({
            text: `Deleted ${displayTitle}`,
            onUndo: async () => {
              await vault.setNoteMeta(meta.id, { deletedAt: previousDeletedAt });
            },
          });
        })
        .catch(() => {
          showToast({ kind: 'error', text: `Could not delete ${displayTitle}.` });
        });
    },
    [vault, showUndoToast, showToast],
  );

  return (
    <section className="view-container" aria-label="Board">
      <h1
        style={{
          position: 'absolute',
          width: '1px',
          height: '1px',
          overflow: 'hidden',
          clipPath: 'inset(50%)',
          margin: 0,
        }}
      >
        Board
      </h1>

      <div className="board-filter-bar">
        <div
          className="board-filter-scroll"
          role="group"
          aria-label="Filter by tag"
        >
          <button
            type="button"
            style={filterButtonStyle(selectedTag === null)}
            aria-pressed={selectedTag === null}
            onClick={() => setSelectedTag(null)}
          >
            All
          </button>
          {filterTags.map((tag) => (
            <button
              key={tag}
              type="button"
              style={filterButtonStyle(selectedTag === tag)}
              aria-pressed={selectedTag === tag}
              onClick={() => setSelectedTag(selectedTag === tag ? null : tag)}
            >
              #{tag}
            </button>
          ))}
          {isPhone && (
            <>
              <button
                type="button"
                style={filterButtonStyle(showArchived)}
                aria-pressed={showArchived}
                onClick={() => {
                  setShowArchived((prev) => !prev);
                  setShowDeleted(false);
                }}
              >
                Archived
              </button>
              <button
                type="button"
                style={filterButtonStyle(showDeleted)}
                aria-pressed={showDeleted}
                onClick={() => {
                  setShowDeleted((prev) => !prev);
                  setShowArchived(false);
                }}
              >
                Deleted
              </button>
            </>
          )}
        </div>

        <div className="board-filter-actions">
          {!isPhone && (
            <>
              <button
                type="button"
                style={filterButtonStyle(showArchived)}
                aria-pressed={showArchived}
                onClick={() => {
                  setShowArchived((prev) => !prev);
                  setShowDeleted(false);
                }}
              >
                Archived
              </button>
              <button
                type="button"
                style={filterButtonStyle(showDeleted)}
                aria-pressed={showDeleted}
                onClick={() => {
                  setShowDeleted((prev) => !prev);
                  setShowArchived(false);
                }}
              >
                Deleted
              </button>
            </>
          )}
          <button
            type="button"
            className="btn-primary"
            aria-label="New note"
            onClick={() => onCreateNote?.('note')}
          >
            {isPhone ? <Icon name="plus" size={18} /> : <span>New note</span>}
          </button>
        </div>
      </div>

      {filteredNotes.length === 0 ? (
        <div className="card" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '12px' }}>
          {showDeleted ? (
            <p className="view-subtitle">
              {selectedTag === null ? 'No deleted notes.' : `No deleted notes tagged #${selectedTag}.`}
            </p>
          ) : showArchived ? (
            <p className="view-subtitle">
              {selectedTag === null ? 'No archived notes.' : `No archived notes tagged #${selectedTag}.`}
            </p>
          ) : selectedTag === null ? (
            <>
              <p className="view-subtitle">No notes yet.</p>
              <button
                type="button"
                className="btn-primary"
                onClick={() => onCreateNote?.('note')}
              >
                New note
              </button>
            </>
          ) : (
            <p className="view-subtitle">No notes tagged #{selectedTag}.</p>
          )}
          {selectedTag !== null && (
            <button type="button" className="btn" onClick={() => setSelectedTag(null)}>
              Show all
            </button>
          )}
        </div>
      ) : (
        <div ref={listRef} className="board-scroll">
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
                    transform: `translateY(${virtualRow.start - virtualizer.options.scrollMargin}px)`,
                    gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
                    gap: '16px',
                    paddingBottom: '16px',
                    contain: 'layout style',
                  }}
                >
                  {rowNotes.map((meta, colIndex) => {
                    const isLead =
                      hasLead && virtualRow.index === 0 && colIndex === 0;
                    return (
                      <BoardCard
                        key={meta.id}
                        meta={meta}
                        isLead={isLead}
                        isPhone={isPhone}
                        columns={columns}
                        onOpenNote={onOpenNote}
                        onTogglePin={handleTogglePin}
                        onToggleArchive={handleToggleArchive}
                        onSelectColor={handleSelectColor}
                        onDelete={handleDelete}
                        onRestoreDeleted={handleRestoreDeleted}
                      />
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
