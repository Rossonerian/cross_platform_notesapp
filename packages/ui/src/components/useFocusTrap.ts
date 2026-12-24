import { useCallback, useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const nodes = container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR);
  const result: HTMLElement[] = [];
  for (const el of nodes) {
    if (el.getAttribute('aria-hidden') === 'true') {
      continue;
    }
    if (el.offsetParent !== null || el.getClientRects().length > 0) {
      result.push(el);
    }
  }
  return result;
}

export interface UseFocusTrapOptions {
  open: boolean;
  containerRef: RefObject<HTMLElement | null>;
  onEscape?: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  restoreFocus?: boolean;
}

/**
 * Traps Tab focus within a modal container, handles Escape, and restores focus on close.
 */
export function useFocusTrap({
  open,
  containerRef,
  onEscape,
  initialFocusRef,
  restoreFocus = true,
}: UseFocusTrapOptions): () => void {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onEscapeRef = useRef(onEscape);
  onEscapeRef.current = onEscape;

  useEffect(() => {
    if (!open) {
      if (restoreFocus && previousFocusRef.current) {
        const target = previousFocusRef.current;
        previousFocusRef.current = null;
        if (target.isConnected) {
          target.focus();
        }
      }
      return;
    }

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    const rafId = requestAnimationFrame(() => {
      const target = initialFocusRef?.current;
      if (target && target.isConnected) {
        target.focus();
        return;
      }
      const container = containerRef.current;
      if (!container) return;
      const focusables = getFocusableElements(container);
      if (focusables.length > 0) {
        focusables[0]?.focus();
      } else {
        container.focus();
      }
    });

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (onEscapeRef.current) {
          e.preventDefault();
          e.stopPropagation();
          onEscapeRef.current();
        }
        return;
      }

      if (e.key !== 'Tab') return;
      const container = containerRef.current;
      if (!container) return;

      const focusables = getFocusableElements(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;

      if (e.shiftKey) {
        if (active === first || !(active instanceof Node) || !container.contains(active)) {
          e.preventDefault();
          last?.focus();
        }
      } else if (active === last || !(active instanceof Node) || !container.contains(active)) {
        e.preventDefault();
        first?.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, containerRef, initialFocusRef, restoreFocus]);

  useEffect(() => {
    return () => {
      if (restoreFocus && previousFocusRef.current) {
        const target = previousFocusRef.current;
        previousFocusRef.current = null;
        if (target.isConnected) {
          target.focus();
        }
      }
    };
  }, [restoreFocus]);

  /** Call when closing leads somewhere else, so focus does not jump back to the opener. */
  return useCallback(() => {
    previousFocusRef.current = null;
  }, []);
}
