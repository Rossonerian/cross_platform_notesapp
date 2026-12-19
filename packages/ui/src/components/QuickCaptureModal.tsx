import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon';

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
  const [text, setText] = useState(initialText);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (open) {
      setText(initialText);
      setError(null);
      requestAnimationFrame(() => {
        textareaRef.current?.focus();
      });
    }
  }, [open, initialText]);

  if (!open) {
    return null;
  }

  const handleSubmit = async (): Promise<void> => {
    const trimmed = text.trim();
    if (trimmed.length === 0 || submitting) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(trimmed);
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
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Quick Capture"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !submitting) {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div className="view-header">
          <h2 className="view-title">Quick Capture</h2>
          <button
            type="button"
            className="btn"
            aria-label="Close quick capture"
            disabled={submitting}
            onClick={onClose}
          >
            <Icon name="close" size={16} />
            <span>Cancel</span>
          </button>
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
            onClick={onClose}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
