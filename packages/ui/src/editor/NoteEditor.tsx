import 'katex/dist/katex.min.css';
import { defaultKeymap } from '@codemirror/commands';
import { searchKeymap } from '@codemirror/search';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import { yCollab, yUndoManagerKeymap } from 'y-codemirror.next';
import * as Y from 'yjs';
import { createLivePreviewExtension } from './livePreview';

export interface NoteEditorProps {
  doc: Y.Doc;
  ariaLabel: string;
  variant?: 'today' | 'note';
  embedded?: boolean;
  onOpenLink: (target: string) => void;
  onClickTag?: (tag: string) => void;
}

const editorCanvasTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    color: 'var(--editor-fg)',
    fontFamily: 'var(--font-body)',
    fontSize: '17px',
    lineHeight: '1.62',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-body)',
    lineHeight: '1.62',
    overflow: 'auto',
  },
  '.cm-content': {
    caretColor: 'var(--editor-fg)',
    minHeight: '320px',
    maxWidth: '576px',
    margin: '0 auto',
    padding: '0',
  },
  '.cm-line': {
    padding: '0',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--editor-fg)',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--editor-selection)',
  },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--editor-muted)',
    border: 'none',
  },
  '.cm-activeLine': {
    backgroundColor: 'transparent',
  },
  '.cm-placeholder': {
    color: 'var(--editor-muted)',
  },
  '.cm-pebble-heading-mark': {
    color: 'var(--editor-muted)',
    opacity: '0.72',
    fontWeight: '400',
  },
  '@media (max-width: 600px)': {
    '&': {
      lineHeight: '1.52',
    },
    '.cm-scroller': {
      lineHeight: '1.52',
    },
  },
});

function useCompactViewport(): boolean {
  const [compact, setCompact] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(max-width: 600px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(max-width: 600px)');
    setCompact(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return compact;
}

export function NoteEditor({
  doc,
  ariaLabel,
  variant = 'today',
  embedded = false,
  onOpenLink,
  onClickTag,
}: NoteEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const pressBeganInText = useRef(false);
  const ariaCompartmentRef = useRef(new Compartment());
  const ariaLabelRef = useRef(ariaLabel);
  const onOpenLinkRef = useRef(onOpenLink);
  const onClickTagRef = useRef(onClickTag);
  const isCompact = useCompactViewport();
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    onOpenLinkRef.current = onOpenLink;
    onClickTagRef.current = onClickTag;
    ariaLabelRef.current = ariaLabel;
  }, [onOpenLink, onClickTag, ariaLabel]);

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
        ariaCompartmentRef.current.of(
          EditorView.contentAttributes.of({ 'aria-label': ariaLabelRef.current }),
        ),
        keymap.of([...yUndoManagerKeymap, ...defaultKeymap, ...searchKeymap]),
        yCollab(yText, null, { undoManager }),
        EditorView.updateListener.of((update) => {
          if (update.focusChanged) {
            setFocused(update.view.hasFocus);
          }
        }),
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
    viewRef.current = view;

    return () => {
      viewRef.current = null;
      setFocused(false);
      view.destroy();
      undoManager.destroy();
    };
  }, [doc]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: ariaCompartmentRef.current.reconfigure(
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel }),
      ),
    });
  }, [ariaLabel]);

  const handleSurfaceMouseDown = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target;
    pressBeganInText.current =
      target instanceof Node && viewRef.current?.contentDOM.contains(target) === true;
  }, []);

  const handleSurfaceClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const view = viewRef.current;
    if (!view) return;
    // A text selection dragged out onto the padding ends in a click here: keep the selection.
    if (pressBeganInText.current) return;
    const target = event.target;
    if (target instanceof Node && view.contentDOM.contains(target)) {
      return;
    }
    view.focus();
    view.dispatch({
      selection: { anchor: view.state.doc.length },
    });
  }, []);

  const surfaceClassName =
    variant === 'note' ? 'editor-surface editor-surface-note' : 'editor-surface';

  return (
    <div
      className={surfaceClassName}
      data-embedded={embedded ? 'true' : undefined}
      onMouseDown={handleSurfaceMouseDown}
      onClick={handleSurfaceClick}
      style={{
        padding: isCompact ? '20px' : '52px',
        border: embedded ? 'none' : undefined,
        outline: focused ? '1px solid var(--focus-ring)' : undefined,
        outlineOffset: focused ? '-1px' : undefined,
        cursor: 'text',
      }}
    >
      <div className="editor-body" ref={containerRef} />
    </div>
  );
}
