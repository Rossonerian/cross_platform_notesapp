import type { NoteMeta } from '@pebble/core';
import { THEME_IDS, THEMES, type Mode, type ThemeId } from '@pebble/themes';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useUiStore } from '../state/uiStore';
import { useVaultIndex } from '../vault/context';
import { Icon } from './Icon';

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onJumpToToday: () => void;
  onOpenNote: (id: string) => void;
  onCreateNote: (kind: 'card' | 'note') => void;
  onFilterTag: (tag: string) => void;
  onSelectTheme: (themeId: ThemeId) => void;
  onToggleMode: (mode: Mode) => void;
  onExportBackup: () => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onClearDemoNotes: () => void;
}

interface PaletteAction {
  id: string;
  label: string;
  category: string;
  keywords: string;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  onJumpToToday,
  onOpenNote,
  onCreateNote,
  onFilterTag,
  onSelectTheme,
  onToggleMode,
  onExportBackup,
  onImportFiles,
  onImportFolder,
  onClearDemoNotes,
}: CommandPaletteProps) {
  const index = useVaultIndex();
  const mode = useUiStore((s) => s.mode);
  const themeId = useUiStore((s) => s.themeId);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const listboxId = useId();
  const optionPrefix = useId();

  useEffect(() => {
    if (open) {
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setQuery('');
      setActiveIndex(0);
      requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
    } else if (previousFocusRef.current) {
      const target = previousFocusRef.current;
      previousFocusRef.current = null;
      target.focus();
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    if (!open) {
      return [];
    }
    const list: PaletteAction[] = [
      {
        id: 'nav:today',
        label: 'Jump to Today',
        category: 'Navigate',
        keywords: 'today daily stream home',
        run: onJumpToToday,
      },
      {
        id: 'create:card',
        label: 'New Card',
        category: 'Create',
        keywords: 'create add card note',
        run: () => onCreateNote('card'),
      },
      {
        id: 'create:note',
        label: 'New Note',
        category: 'Create',
        keywords: 'create add note document',
        run: () => onCreateNote('note'),
      },
      {
        id: 'vault:export',
        label: 'Export Backup (.zip)',
        category: 'Vault',
        keywords: 'export backup zip download',
        run: onExportBackup,
      },
      {
        id: 'vault:import-files',
        label: 'Import Files (.md / .zip)',
        category: 'Vault',
        keywords: 'import markdown zip obsidian files',
        run: onImportFiles,
      },
      {
        id: 'vault:import-folder',
        label: 'Import Folder',
        category: 'Vault',
        keywords: 'import folder directory obsidian vault',
        run: onImportFolder,
      },
      {
        id: 'vault:clear-demo',
        label: 'Clear Demo Notes',
        category: 'Vault',
        keywords: 'clear remove seed demo notes',
        run: onClearDemoNotes,
      },
      {
        id: 'theme:mode-toggle',
        label: mode === 'light' ? 'Switch to Dark Mode' : 'Switch to Light Mode',
        category: 'Appearance',
        keywords: 'theme mode light dark toggle',
        run: () => onToggleMode(mode === 'light' ? 'dark' : 'light'),
      },
    ];

    for (const id of THEME_IDS) {
      const pack = THEMES[id];
      list.push({
        id: `theme:${id}`,
        label: `Theme: ${pack.label}${themeId === id ? ' (Active)' : ''}`,
        category: 'Appearance',
        keywords: `theme ${pack.id} ${pack.label.toLowerCase()}`,
        run: () => onSelectTheme(id),
      });
    }

    const notes: NoteMeta[] = [];
    const tagSet = new Set<string>();
    for (const meta of Object.values(index)) {
      if (meta.deletedAt !== null) continue;
      notes.push(meta);
      for (const tag of meta.tags) {
        tagSet.add(tag);
      }
    }

    notes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const meta of notes) {
      const title =
        meta.title.trim().length > 0
          ? meta.title
          : meta.dailyDate
            ? `Daily: ${meta.dailyDate}`
            : 'Untitled';
      list.push({
        id: `note:${meta.id}`,
        label: title,
        category: meta.kind === 'daily' ? 'Daily' : meta.kind === 'card' ? 'Card' : 'Note',
        keywords: `${title} ${meta.tags.join(' ')} ${meta.excerpt}`.toLowerCase(),
        run: () => onOpenNote(meta.id),
      });
    }

    const sortedTags = [...tagSet].sort((a, b) => a.localeCompare(b));
    for (const tag of sortedTags) {
      list.push({
        id: `tag:${tag}`,
        label: `Filter #${tag}`,
        category: 'Tag',
        keywords: `tag #${tag} filter`,
        run: () => onFilterTag(tag),
      });
    }

    return list;
  }, [
    open,
    index,
    mode,
    themeId,
    onJumpToToday,
    onCreateNote,
    onExportBackup,
    onImportFiles,
    onImportFolder,
    onClearDemoNotes,
    onToggleMode,
    onSelectTheme,
    onOpenNote,
    onFilterTag,
  ]);

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (trimmed.length === 0) {
      return actions;
    }
    const terms = trimmed.split(/\s+/);
    return actions.filter((action) => {
      const haystack = `${action.label.toLowerCase()} ${action.category.toLowerCase()} ${action.keywords}`;
      return terms.every((term) => haystack.includes(term));
    });
  }, [actions, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  const clampedIndex =
    filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);
  const activeAction = clampedIndex >= 0 ? filtered[clampedIndex] : undefined;
  const activeOptionId =
    activeAction !== undefined ? `${optionPrefix}-${clampedIndex}` : undefined;

  useEffect(() => {
    if (!open || activeOptionId === undefined) return;
    const el = document.getElementById(activeOptionId);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [open, activeOptionId]);

  if (!open) {
    return null;
  }

  const executeAction = (action: PaletteAction): void => {
    onClose();
    action.run();
  };

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div className="view-header">
          <h2 className="board-card-title">Command Palette</h2>
          <button
            type="button"
            className="btn btn-sm"
            aria-label="Close command palette"
            onClick={onClose}
          >
            <Icon name="close" size={16} />
            <span>Close</span>
          </button>
        </div>

        <input
          ref={inputRef}
          type="text"
          className="palette-input"
          role="combobox"
          aria-label="Search commands, notes, and tags"
          aria-expanded="true"
          aria-controls={listboxId}
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          placeholder="Type a command, note title, or #tag..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              if (filtered.length > 0) {
                setActiveIndex((prev) => (prev + 1) % filtered.length);
              }
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              if (filtered.length > 0) {
                setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
              }
            } else if (e.key === 'Enter') {
              if (activeAction !== undefined) {
                e.preventDefault();
                executeAction(activeAction);
              }
            }
          }}
        />

        <ul id={listboxId} role="listbox" aria-label="Palette results" className="palette-list">
          {filtered.length === 0 ? (
            <li className="palette-item" aria-disabled="true">
              <span>No matching commands or notes</span>
            </li>
          ) : (
            filtered.map((action, idx) => {
              const selected = idx === clampedIndex;
              return (
                <li
                  key={action.id}
                  id={`${optionPrefix}-${idx}`}
                  role="option"
                  aria-selected={selected}
                  className="palette-item"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => executeAction(action)}
                >
                  <span>{action.label}</span>
                  <span className="badge">{action.category}</span>
                </li>
              );
            })
          )}
        </ul>
      </div>
    </div>
  );
}
