import type { NoteMeta } from '@pebble/core';
import type { Mode, ThemeId } from '@pebble/themes';
import { create } from 'zustand';

export type UiView = 'today' | 'board' | 'canvas';

export interface ToastMessage {
  kind: 'info' | 'error';
  text: string;
}

export interface UndoToast {
  text: string;
  onUndo: () => Promise<void>;
}

export interface NavHistoryEntry {
  view: UiView;
  activeNoteId: string | null;
}

const MAX_NAV_HISTORY = 30;

export interface UiState {
  view: UiView;
  activeNoteId: string | null;
  navHistory: NavHistoryEntry[];
  selectedTag: string | null;
  paletteOpen: boolean;
  settingsOpen: boolean;
  quickCaptureDraft: string;
  activeActionMenuClose: (() => void) | null;
  themeId: ThemeId;
  mode: Mode;
  seedColor: string;
  lastBackupAt: string | null;
  syncStatus: import('@pebble/core').SyncStatus;
  lastSyncAt: string | null;
  syncError: string | null;
  bannerDismissedSession: boolean;
  toast: ToastMessage | null;
  undoToast: UndoToast | null;
  setView: (view: UiView) => void;
  setActiveNoteId: (id: string | null) => void;
  openNoteView: (id: string) => void;
  goBack: (index: Record<string, NoteMeta>) => void;
  setSelectedTag: (tag: string | null) => void;
  setPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setQuickCaptureDraft: (draft: string) => void;
  setActiveActionMenuClose: (close: (() => void) | null) => void;
  setThemeId: (themeId: ThemeId) => void;
  setMode: (mode: Mode) => void;
  setSeedColor: (seedColor: string) => void;
  setLastBackupAt: (lastBackupAt: string | null) => void;
  setSyncStatus: (syncStatus: import('@pebble/core').SyncStatus) => void;
  setLastSyncAt: (lastSyncAt: string | null) => void;
  setSyncError: (syncError: string | null) => void;
  dismissBannerSession: () => void;
  showToast: (toast: ToastMessage) => void;
  clearToast: () => void;
  showUndoToast: (toast: UndoToast) => void;
  clearUndoToast: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  view: 'today',
  activeNoteId: null,
  navHistory: [],
  selectedTag: null,
  paletteOpen: false,
  settingsOpen: false,
  quickCaptureDraft: '',
  activeActionMenuClose: null,
  themeId: 'loose-sheets',
  mode: 'light',
  seedColor: '#6750a4',
  lastBackupAt: null,
  syncStatus: 'disabled',
  lastSyncAt: null,
  syncError: null,
  bannerDismissedSession: false,
  toast: null,
  undoToast: null,
  setView: (view) => set({ view }),
  setActiveNoteId: (activeNoteId) => set({ activeNoteId }),
  openNoteView: (id) =>
    set((state) => {
      if (state.view === 'canvas' && state.activeNoteId === id) {
        return state;
      }
      const nextHistory = [
        ...state.navHistory,
        { view: state.view, activeNoteId: state.activeNoteId },
      ].slice(-MAX_NAV_HISTORY);
      return {
        navHistory: nextHistory,
        activeNoteId: id,
        view: 'canvas',
      };
    }),
  goBack: (index) =>
    set((state) => {
      const remaining = [...state.navHistory];
      while (remaining.length > 0) {
        const prev = remaining.pop()!;
        if (prev.view === 'canvas') {
          const meta = prev.activeNoteId !== null ? index[prev.activeNoteId] : undefined;
          if (!meta || meta.deletedAt !== null) {
            continue;
          }
        }
        return {
          view: prev.view,
          activeNoteId: prev.activeNoteId,
          navHistory: remaining,
        };
      }
      return {
        view: 'board',
        activeNoteId: null,
        navHistory: [],
      };
    }),
  setSelectedTag: (selectedTag) => set({ selectedTag }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setQuickCaptureDraft: (quickCaptureDraft) => set({ quickCaptureDraft }),
  setActiveActionMenuClose: (activeActionMenuClose) => set({ activeActionMenuClose }),
  setThemeId: (themeId) => set({ themeId }),
  setMode: (mode) => set({ mode }),
  setSeedColor: (seedColor) => set({ seedColor }),
  setLastBackupAt: (lastBackupAt) => set({ lastBackupAt }),
  setSyncStatus: (syncStatus) => set({ syncStatus }),
  setLastSyncAt: (lastSyncAt) => set({ lastSyncAt }),
  setSyncError: (syncError) => set({ syncError }),
  dismissBannerSession: () => set({ bannerDismissedSession: true }),
  showToast: (toast) => set({ toast }),
  clearToast: () => set({ toast: null }),
  showUndoToast: (undoToast) => set({ undoToast }),
  clearUndoToast: () => set({ undoToast: null }),
}));
