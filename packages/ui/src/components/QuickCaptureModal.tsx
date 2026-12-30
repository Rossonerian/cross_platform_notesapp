import { useEffect, useRef, useState } from 'react';
import { useUiStore } from '../state/uiStore';
import { useFocusTrap } from './useFocusTrap';

export interface QuickCaptureModalProps {
  open: boolean;
  initialText?: string;
  onSubmit: (text: string) => Promise<void>;
  onClose: () => void;
}

export function QuickCaptureModal({
  open,
  initialText = '',
  onSubmit,
  onClose,
}: QuickCaptureModalProps) {
  const text = useUiStore((s) => s.quickCaptureDraft);
  const setText = useUiStore((s) => s.setQuickCaptureDraft);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useFocusTrap({
    open,
    containerRef,
    onEscape: submitting ? undefined : onClose,
    initialFocusRef: textareaRef,
  });

  useEffect(() => {
    if (open) {
      if (initialText.length > 0) {
        // Text shared into the app joins an unsaved draft; it never replaces it.
        const draft = useUiStore.getState().quickCaptureDraft;
        if (!draft.includes(initialText)) {
          setText(draft.trim().length > 0 ? `${draft}\n${initialText}` : initialText);
        }
      }
      setError(null);
    }
  }, [open, initialText, setText]);

  if (!open) {
    return null;
  }

  const handleCancel = () => {
    setText('');
    onClose();
  };

  const handleSubmit = async (): Promise<void> => {
    const trimmed = text.trim();
    if (trimmed.length === 0 || submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(trimmed);
      setText('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save quick capture');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) {
          onClose();
        }
      }}
    >
      <div
        ref={containerRef}
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Quick Capture"
        tabIndex={-1}
      >
        <div className="view-header">
          <h2 className="view-title">Quick Capture</h2>
        </div>

        <label className="view-subtitle" htmlFor="quick-capture-input">
          Append to Today&apos;s note
        </label>
        <textarea
          ref={textareaRef}
          id="quick-capture-input"
          className="palette-input"
          rows={5}
          placeholder="Capture a thought or - [ ] task..."
          value={text}
          disabled={submitting}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmit();
            }
          }}
        />

        {error !== null && (
          <p className="view-subtitle" role="alert">
            {error}
          </p>
        )}

        <div className="view-toolbar">
          <button
            type="button"
            className="btn-primary"
            disabled={submitting || text.trim().length === 0}
            onClick={() => void handleSubmit()}
          >
            Capture to Today
          </button>
          <button
            type="button"
            className="btn"
            disabled={submitting}
            onClick={handleCancel}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
