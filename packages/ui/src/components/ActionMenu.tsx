import { NOTE_COLOR_PRESETS, resolveNoteColor } from '@pebble/themes';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useUiStore } from '../state/uiStore';

export interface ActionMenuProps {
  title: string;
  pinned: boolean;
  archived: boolean;
  accentColor?: string;
  deleted?: boolean;
  onTogglePin: () => void;
  onToggleArchive: () => void;
  onSelectColor: (color: string | null) => void;
  onDelete: () => void;
  onRestoreDeleted?: () => void;
}

interface ActionMenuPopoverProps extends ActionMenuProps {
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: (restoreFocus: boolean) => void;
}

function getMenuItems(menu: HTMLElement): HTMLElement[] {
  return Array.from(
    menu.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemradio"]'),
  );
}

function ActionMenuPopover({
  title,
  pinned,
  archived,
  accentColor,
  deleted,
  onTogglePin,
  onToggleArchive,
  onSelectColor,
  onDelete,
  onRestoreDeleted,
  triggerRef,
  onClose,
}: ActionMenuPopoverProps) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ top: number; left: number }>({ top: -9999, left: -9999 });

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu) return;

    const tr = trigger.getBoundingClientRect();
    const mr = menu.getBoundingClientRect();
    const pad = 8;

    let left = tr.right - mr.width;
    left = Math.max(pad, Math.min(left, window.innerWidth - mr.width - pad));

    let top = tr.bottom + 4;
    if (top + mr.height > window.innerHeight - pad && tr.top - 4 - mr.height >= pad) {
      top = tr.top - 4 - mr.height;
    } else {
      top = Math.max(pad, Math.min(top, window.innerHeight - mr.height - pad));
    }

    setCoords({ top, left });
  }, [triggerRef]);

  useLayoutEffect(() => {
    updatePosition();
  }, [updatePosition]);

  // Focus before paint: a key pressed one frame after opening must reach the menu, not the page.
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (menu) getMenuItems(menu)[0]?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    // A scroll event can arrive just after opening, for scrolling that ended before the tap.
    // Close only when the button has really moved away from the menu.
    const openedAt = triggerRef.current?.getBoundingClientRect().top;
    const handleScroll = () => {
      const top = triggerRef.current?.getBoundingClientRect().top;
      if (openedAt === undefined || top === undefined || Math.abs(top - openedAt) > 2) {
        onClose(false);
      }
    };

    const handleResize = () => {
      onClose(false);
    };

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) {
        return;
      }
      onClose(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose(true);
      }
    };

    window.addEventListener('scroll', handleScroll, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('scroll', handleScroll);
      window.removeEventListener('resize', handleResize);
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose, triggerRef]);

  const handleMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const menu = menuRef.current;
    if (!menu) return;
    const items = getMenuItems(menu);
    if (items.length === 0) return;

    const currentIdx = items.indexOf(document.activeElement as HTMLElement);

    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
      e.preventDefault();
      const nextIdx = currentIdx < 0 ? 0 : (currentIdx + 1) % items.length;
      items[nextIdx]?.focus();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const prevIdx = currentIdx < 0 ? items.length - 1 : (currentIdx - 1 + items.length) % items.length;
      items[prevIdx]?.focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0]?.focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      // The menu lives at the end of the document: let Tab continue from its button instead.
      triggerRef.current?.focus({ preventScroll: true });
      onClose(false);
    }
  };

  const resolvedCurrent = accentColor ? resolveNoteColor(accentColor) : undefined;

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Actions for ${title}`}
      className="action-menu-popover"
      style={{ top: `${coords.top}px`, left: `${coords.left}px` }}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={handleMenuKeyDown}
    >
      {deleted ? (
        <button
          type="button"
          role="menuitem"
          className="action-menu-item"
          onClick={() => {
            onRestoreDeleted?.();
            onClose(true);
          }}
        >
          Restore
        </button>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            className="action-menu-item"
            onClick={() => {
              onTogglePin();
              onClose(true);
            }}
          >
            {pinned ? 'Unpin' : 'Pin'}
          </button>
          <button
            type="button"
            role="menuitem"
            className="action-menu-item"
            onClick={() => {
              onToggleArchive();
              onClose(true);
            }}
          >
            {archived ? 'Restore' : 'Archive'}
          </button>
          <div className="action-menu-swatches" role="group" aria-label="Colour">
            {NOTE_COLOR_PRESETS.map((preset) => {
              const colorVar = resolveNoteColor(preset.hex);
              const isSelected = resolvedCurrent === colorVar;
              return (
                <button
                  key={preset.id}
                  type="button"
                  role="menuitemradio"
                  aria-label={preset.label}
                  aria-checked={isSelected}
                  className="action-menu-swatch"
                  style={{ backgroundColor: colorVar }}
                  onClick={() => {
                    onSelectColor(preset.hex);
                    onClose(true);
                  }}
                />
              );
            })}
            <button
              type="button"
              role="menuitemradio"
              aria-label="No colour"
              aria-checked={!accentColor}
              className="action-menu-swatch action-menu-swatch-none"
              onClick={() => {
                onSelectColor(null);
                onClose(true);
              }}
            >
              None
            </button>
          </div>
          <hr className="action-menu-separator" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="action-menu-item action-menu-item-danger"
            onClick={() => {
              onDelete();
              onClose(true);
            }}
          >
            Delete
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}

/**
 * Shared overflow menu for note cards and note sheets.
 */
export function ActionMenu(props: ActionMenuProps) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  const handleClose = useCallback((restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) {
      requestAnimationFrame(() => {
        triggerRef.current?.focus();
      });
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const close = () => handleClose(false);
    useUiStore.getState().setActiveActionMenuClose(close);
    return () => {
      if (useUiStore.getState().activeActionMenuClose === close) {
        useUiStore.getState().setActiveActionMenuClose(null);
      }
    };
  }, [open, handleClose]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="action-menu-trigger"
        aria-label={`Actions for ${props.title}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((prev) => !prev);
        }}
      >
        <svg width="18" height="4" viewBox="0 0 18 4" fill="currentColor" aria-hidden="true">
          <circle cx="2" cy="2" r="1.75" />
          <circle cx="9" cy="2" r="1.75" />
          <circle cx="16" cy="2" r="1.75" />
        </svg>
      </button>
      {open && (
        <ActionMenuPopover
          {...props}
          triggerRef={triggerRef}
          onClose={handleClose}
        />
      )}
    </>
  );
}
