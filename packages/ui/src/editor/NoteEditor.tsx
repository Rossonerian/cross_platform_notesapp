import { defaultKeymap } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { useEffect, useRef } from 'react';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import * as Y from 'yjs';
import { createLivePreviewExtension } from './livePreview';

export interface NoteEditorProps {
  doc: Y.Doc;
  ariaLabel: string;
  onOpenLink: (target: string) => void;
  onClickTag?: (tag: string) => void;
}

const editorCanvasTheme = EditorView.theme({
  '&': {
    backgroundColor: 'var(--editor-bg)',
    color: 'var(--editor-fg)',
    fontFamily: 'var(--font-body)',
    fontSize: '1rem',
    lineHeight: '1.65',
    minHeight: '320px',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-body)',
    lineHeight: '1.65',
    overflow: 'auto',
  },
  '.cm-content': {
    caretColor: 'var(--editor-fg)',
    padding: '16px 0',
  },
  '.cm-line': {
    padding: '0 4px',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--editor-fg)',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--editor-selection)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--editor-bg)',
    color: 'var(--editor-muted)',
    border: 'none',
  },
  '.cm-activeLine': {
    backgroundColor: 'transparent',
  },
  '.cm-placeholder': {
    color: 'var(--editor-muted)',
  },
});

export function NoteEditor({ doc, ariaLabel, onOpenLink, onClickTag }: NoteEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onOpenLinkRef = useRef(onOpenLink);
  const onClickTagRef = useRef(onClickTag);

  useEffect(() => {
    onOpenLinkRef.current = onOpenLink;
    onClickTagRef.current = onClickTag;
  }, [onOpenLink, onClickTag]);

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;

    const yText = doc.getText('body');
    const undoManager = new Y.UndoManager(yText);

    const state = EditorState.create({
      doc: yText.toString(),
      extensions: [
        editorCanvasTheme,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
        keymap.of([...yUndoManagerKeymap, ...defaultKeymap, ...searchKeymap]),
        yCollab(yText, null, { undoManager }),
        createLivePreviewExtension({
          onOpenLink: (target) => onOpenLinkRef.current(target),
          onClickTag: (tag) => onClickTagRef.current?.(tag),
        }),
      ],
    });

    const view = new EditorView({
      state,
      parent,
    });

    return () => {
      view.destroy();
      undoManager.destroy();
    };
  }, [doc, ariaLabel]);

  return (
    <div className="editor-surface">
      <div className="editor-body" ref={containerRef} />
    </div>
  );
}
