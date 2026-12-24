import type { UiView } from '../state/uiStore';

export interface BackButtonContext {
  hasOpenActionMenu: boolean;
  closeActionMenu: () => void;
  quickCaptureOpen: boolean;
  closeQuickCapture: () => void;
  settingsOpen: boolean;
  closeSettings: () => void;
  paletteOpen: boolean;
  closePalette: () => void;
  view: UiView;
  goBackFromNote: () => void;
  goToToday: () => void;
  leaveApp?: () => void;
}

/**
 * Resolves a hardware/system Back press in priority order:
 * 1. Open action menu closes
 * 2. Open dialog (Quick Capture, Settings, Search) closes
 * 3. Note view navigates back
 * 4. Board view navigates to Today
 * 5. Today view leaves the app
 */
export function handleAppBackButton(ctx: BackButtonContext): boolean {
  if (ctx.hasOpenActionMenu) {
    ctx.closeActionMenu();
    return true;
  }
  if (ctx.quickCaptureOpen) {
    ctx.closeQuickCapture();
    return true;
  }
  if (ctx.settingsOpen) {
    ctx.closeSettings();
    return true;
  }
  if (ctx.paletteOpen) {
    ctx.closePalette();
    return true;
  }
  if (ctx.view === 'canvas') {
    ctx.goBackFromNote();
    return true;
  }
  if (ctx.view === 'board') {
    ctx.goToToday();
    return true;
  }
  if (ctx.leaveApp) {
    ctx.leaveApp();
    return true;
  }
  return false;
}
