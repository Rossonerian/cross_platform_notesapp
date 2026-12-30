import { resolveNoteColor } from '@pebble/themes';
import { useCallback, useEffect, useState } from 'react';
import * as Y from 'yjs';
import { ActionMenu } from '../components/ActionMenu';
import { BacklinksDrawer } from '../components/BacklinksDrawer';
import { NoteEditor } from '../editor/NoteEditor';
import { useUiStore } from '../state/uiStore';
import { useVault, useVaultIndex } from '../vault/context';

export interface CanvasViewProps {
  noteId: string;
  onBack?: () => void;
  onBackToBoard?: () => void;
  onOpenNote: (id: string) => void;
  onSelectTag?: (tag: string) => void;
}

function useMediaQuery(query: string, fallback: boolean): boolean {
  const [matches, setMatches] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return fallback;
    }
    return window.matchMedia(query).matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia(query);
    setMatches(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);

  return matches;
}

export function CanvasView({
  noteId,
  onBack,
  onBackToBoard,
  onOpenNote,
  onSelectTag,
}: CanvasViewProps) {
  const handleBack = onBack ?? onBackToBoard ?? (() => {});
  const vault = useVault();
  const index = useVaultIndex();
  const showToast = useUiStore((s) => s.showToast);
  const showUndoToast = useUiStore((s) => s.showUndoToast);

  const [doc, setDoc] = useState<Y.Doc | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  const isCompact = useMediaQuery('(max-width: 600px)', false);

  const meta = index[noteId];

  useEffect(() => {
    let cancelled = false;
    setDoc(null);
    setLoadError(null);

    void vault
      .openNote(noteId)
      .then((loadedDoc) => {
        if (!cancelled) {
          setDoc(loadedDoc);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [vault, noteId, loadAttempt]);

  const handleOpenLink = useCallback(
    (target: string) => {
      vault
        .openOrCreateByTitle(target)
        .then((id) => {
          onOpenNote(id);
        })
        .catch(() => {
          showToast({ kind: 'error', text: `Could not open ${target}.` });
        });
    },
    [vault, onOpenNote, showToast],
  );

  const saveMeta = useCallback(
    (patch: Parameters<typeof vault.setNoteMeta>[1]) => {
      vault.setNoteMeta(noteId, patch).catch(() => {
        showToast({ kind: 'error', text: 'Could not save the change to this note.' });
      });
    },
    [vault, noteId, showToast],
  );

  const displayTitle =
    meta && meta.title.trim().length > 0
      ? meta.title
      : meta?.dailyDate ?? 'Untitled';

  const handleDelete = useCallback(() => {
    const previousDeletedAt = meta?.deletedAt ?? null;
    void vault
      .setNoteMeta(noteId, { deletedAt: new Date().toISOString() })
      .then(() => {
        showUndoToast({
          text: `Deleted ${displayTitle}`,
          onUndo: async () => {
            await vault.setNoteMeta(noteId, { deletedAt: previousDeletedAt });
          },
        });
        handleBack();
      })
      .catch(() => {
        showToast({ kind: 'error', text: `Could not delete ${displayTitle}.` });
      });
  }, [vault, noteId, meta?.deletedAt, displayTitle, showUndoToast, showToast, handleBack]);

  const topRuleColor = meta?.accentColor
    ? resolveNoteColor(meta.accentColor)
    : 'var(--text-primary)';

  const statusLabels: string[] = [];
  if (meta?.pinned) statusLabels.push('Pinned');
  if (meta?.archived) statusLabels.push('Archived');
  if (meta?.deletedAt !== null && meta?.deletedAt !== undefined) statusLabels.push('Deleted');

  const tags = meta?.tags ?? [];

  return (
    <section
      className="view-container"
      aria-label="Note canvas"
      data-note-kind={meta?.kind}
    >
      <div className="note-view-layout">
        <div className="note-view-back">
          <button
            type="button"
            className="btn btn-back"
            style={{
              border: 'none',
              background: 'transparent',
              boxShadow: 'none',
              padding: '4px 0',
              color: 'var(--text-secondary)',
              fontWeight: 500,
            }}
            onClick={handleBack}
          >
            Back to Board
          </button>
        </div>

        <article
          className="note-sheet"
          style={{
            borderTop: `4px solid ${topRuleColor}`,
          }}
        >
          {meta && (
            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                padding: isCompact ? '12px 12px 0' : '16px 20px 0',
              }}
            >
              <ActionMenu
                title={displayTitle}
                pinned={meta.pinned}
                archived={meta.archived}
                accentColor={meta.accentColor}
                deleted={meta.deletedAt !== null}
                onTogglePin={() => saveMeta({ pinned: !meta.pinned })}
                onToggleArchive={() => saveMeta({ archived: !meta.archived })}
                onSelectColor={(color) => saveMeta({ accentColor: color })}
                onDelete={handleDelete}
                onRestoreDeleted={() => saveMeta({ deletedAt: null })}
              />
            </div>
          )}

          {loadError !== null ? (
            <div
              role="alert"
              style={{ padding: isCompact ? '20px' : '52px', display: 'flex', flexDirection: 'column', gap: '16px' }}
            >
              <p style={{ margin: 0, color: 'var(--text-primary)', fontWeight: 600 }}>
                Could not open this note.
              </p>
              <p className="view-subtitle">{loadError}</p>
              <div className="view-toolbar">
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => setLoadAttempt((n) => n + 1)}
                >
                  Try again
                </button>
                <button type="button" className="btn" onClick={handleBack}>
                  Back
                </button>
              </div>
            </div>
          ) : doc ? (
            <NoteEditor
              doc={doc}
              ariaLabel={`Note editor for ${displayTitle}`}
              variant="note"
              embedded
              focusIfEmpty
              onOpenLink={handleOpenLink}
              onClickTag={onSelectTag}
            />
          ) : (
            <div className="editor-surface" style={{ border: 'none', padding: isCompact ? '20px' : '52px' }}>
              <div className="editor-body">Loading note...</div>
            </div>
          )}
        </article>

        <aside
          className="note-meta-rail"
          aria-label="Note details"
        >
          {statusLabels.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {statusLabels.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
          )}

          {tags.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
              {tags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  className="chip"
                  style={{
                    border: 'none',
                    background: 'transparent',
                    boxShadow: 'none',
                    padding: '2px 0',
                    color: 'var(--text-secondary)',
                  }}
                  onClick={() => onSelectTag?.(tag)}
                >
                  #{tag}
                </button>
              ))}
            </div>
          )}

          <BacklinksDrawer
            noteId={noteId}
            noteTitle={displayTitle}
            index={index}
            onOpenNote={onOpenNote}
          />
        </aside>
      </div>
    </section>
  );
}
