import { useCallback, useEffect, useState } from 'react';
import * as Y from 'yjs';
import { BacklinksDrawer } from '../components/BacklinksDrawer';
import { Icon } from '../components/Icon';
import { NoteEditor } from '../editor/NoteEditor';
import { useVault, useVaultIndex } from '../vault/context';

export interface CanvasViewProps {
  noteId: string;
  onBackToBoard: () => void;
  onOpenNote: (id: string) => void;
  onSelectTag?: (tag: string) => void;
}

const ACCENT_PRESETS: ReadonlyArray<{ label: string; value: string | null }> = [
  { label: 'None', value: null },
  { label: 'Blue', value: '#2f6feb' },
  { label: 'Green', value: '#2da44e' },
  { label: 'Amber', value: '#bf8700' },
  { label: 'Red', value: '#cf222e' },
  { label: 'Purple', value: '#8250df' },
];

export function CanvasView({
  noteId,
  onBackToBoard,
  onOpenNote,
  onSelectTag,
}: CanvasViewProps) {
  const vault = useVault();
  const index = useVaultIndex();
  const [doc, setDoc] = useState<Y.Doc | null>(null);

  const meta = index[noteId];

  useEffect(() => {
    let cancelled = false;
    setDoc(null);

    void vault.openNote(noteId).then((loadedDoc) => {
      if (!cancelled) {
        setDoc(loadedDoc);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [vault, noteId]);

  const handleOpenLink = useCallback(
    (target: string) => {
      void vault.openOrCreateByTitle(target).then((id) => {
        onOpenNote(id);
      });
    },
    [vault, onOpenNote],
  );

  const displayTitle =
    meta && meta.title.trim().length > 0
      ? meta.title
      : meta?.dailyDate ?? 'Untitled';

  return (
    <section className="view-container" aria-label="Note canvas">
      <header className="view-header">
        <div className="view-toolbar">
          <button type="button" className="btn" onClick={onBackToBoard}>
            <Icon name="board" size={16} />
            <span>Back to Board</span>
          </button>
          {meta && <span className="badge">{meta.kind}</span>}
          {meta?.pinned && <span className="badge">Pinned</span>}
          {meta?.archived && <span className="badge">Archived</span>}
        </div>

        {meta && (
          <div className="view-toolbar">
            <button
              type="button"
              className="btn"
              aria-pressed={meta.pinned}
              onClick={() => void vault.setNoteMeta(noteId, { pinned: !meta.pinned })}
            >
              <Icon name="pin" size={16} />
              <span>{meta.pinned ? 'Unpin' : 'Pin'}</span>
            </button>
            <button
              type="button"
              className="btn"
              aria-pressed={meta.archived}
              onClick={() => void vault.setNoteMeta(noteId, { archived: !meta.archived })}
            >
              <Icon name="archive" size={16} />
              <span>{meta.archived ? 'Restore' : 'Archive'}</span>
            </button>
            <div className="accent-swatch-row" role="group" aria-label="Accent color">
              {ACCENT_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  className="btn btn-sm"
                  aria-pressed={(meta.accentColor ?? null) === preset.value}
                  onClick={() => void vault.setNoteMeta(noteId, { accentColor: preset.value })}
                >
                  {preset.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                void vault
                  .setNoteMeta(noteId, { deletedAt: new Date().toISOString() })
                  .then(() => {
                    onBackToBoard();
                  });
              }}
            >
              <Icon name="trash" size={16} />
              <span>Delete</span>
            </button>
          </div>
        )}
      </header>

      {doc ? (
        <NoteEditor
          doc={doc}
          ariaLabel={`Note editor for ${displayTitle}`}
          onOpenLink={handleOpenLink}
          onClickTag={onSelectTag}
        />
      ) : (
        <div className="editor-surface">
          <div className="editor-body">Loading note...</div>
        </div>
      )}

      <BacklinksDrawer
        noteId={noteId}
        noteTitle={displayTitle}
        index={index}
        onOpenNote={onOpenNote}
      />
    </section>
  );
}
