import type { SyncStatus } from '@pebble/core';
import type { Mode, ThemeId } from '@pebble/themes';
import { create } from 'zustand';

export type UiView = 'today' | 'board' | 'canvas';

export interface ToastMessage {
  kind: 'info' | 'error';
  text: string;
}

export interface UiState {
  view: UiView;
  activeNoteId: string | null;
  selectedTag: string | null;
  paletteOpen: boolean;
  settingsOpen: boolean;
  themeId: ThemeId;
  mode: Mode;
  seedColor: string;
  lastBackupAt: string | null;
  syncStatus: SyncStatus;
  lastSyncAt: string | null;
  syncError: string | null;
  bannerDismissedSession: boolean;
  toast: ToastMessage | null;
  setView: (view: UiView) => void;
  setActiveNoteId: (id: string | null) => void;
  openNoteView: (id: string) => void;
  setSelectedTag: (tag: string | null) => void;
  setPaletteOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  setThemeId: (themeId: ThemeId) => void;
  setMode: (mode: Mode) => void;
  setSeedColor: (seedColor: string) => void;
  setLastBackupAt: (lastBackupAt: string | null) => void;
  setSyncStatus: (syncStatus: SyncStatus) => void;
  setLastSyncAt: (lastSyncAt: string | null) => void;
  setSyncError: (syncError: string | null) => void;
  dismissBannerSession: () => void;
  showToast: (toast: ToastMessage) => void;
  clearToast: () => void;
}

export const useUiStore = create<UiState>((set) => ({
  view: 'today',
  activeNoteId: null,
  selectedTag: null,
  paletteOpen: false,
  settingsOpen: false,
  themeId: 'liquid-glass',
  mode: 'light',
  seedColor: '#6750a4',
  lastBackupAt: null,
  syncStatus: 'disabled',
  lastSyncAt: null,
  syncError: null,
  bannerDismissedSession: false,
  toast: null,
  setView: (view) => set({ view }),
  setActiveNoteId: (activeNoteId) => set({ activeNoteId }),
  openNoteView: (id) => set({ activeNoteId: id, view: 'canvas' }),
  setSelectedTag: (selectedTag) => set({ selectedTag }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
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
}));
