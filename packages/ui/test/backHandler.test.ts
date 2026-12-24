import { describe, expect, it, vi } from 'vitest';
import { handleAppBackButton, type BackButtonContext } from '../src/app/backHandler';
import { useUiStore } from '../src/state/uiStore';

function createContext(overrides?: Partial<BackButtonContext>): BackButtonContext {
  return {
    hasOpenActionMenu: false,
    closeActionMenu: vi.fn(),
    quickCaptureOpen: false,
    closeQuickCapture: vi.fn(),
    settingsOpen: false,
    closeSettings: vi.fn(),
    paletteOpen: false,
    closePalette: vi.fn(),
    view: 'today',
    goBackFromNote: vi.fn(),
    goToToday: vi.fn(),
    leaveApp: vi.fn(),
    ...overrides,
  };
}

describe('handleAppBackButton', () => {
  it('closes an open action menu before anything else', () => {
    const ctx = createContext({
      hasOpenActionMenu: true,
      quickCaptureOpen: true,
      settingsOpen: true,
      paletteOpen: true,
      view: 'canvas',
    });

    expect(handleAppBackButton(ctx)).toBe(true);
    expect(ctx.closeActionMenu).toHaveBeenCalledTimes(1);
    expect(ctx.closeQuickCapture).not.toHaveBeenCalled();
    expect(ctx.closeSettings).not.toHaveBeenCalled();
    expect(ctx.closePalette).not.toHaveBeenCalled();
    expect(ctx.goBackFromNote).not.toHaveBeenCalled();
    expect(ctx.goToToday).not.toHaveBeenCalled();
    expect(ctx.leaveApp).not.toHaveBeenCalled();
  });

  it('closes open dialogs (Quick Capture, Settings, Search) before navigating', () => {
    const quickCtx = createContext({ quickCaptureOpen: true, view: 'canvas' });
    expect(handleAppBackButton(quickCtx)).toBe(true);
    expect(quickCtx.closeQuickCapture).toHaveBeenCalledTimes(1);
    expect(quickCtx.goBackFromNote).not.toHaveBeenCalled();

    const settingsCtx = createContext({ settingsOpen: true, view: 'board' });
    expect(handleAppBackButton(settingsCtx)).toBe(true);
    expect(settingsCtx.closeSettings).toHaveBeenCalledTimes(1);
    expect(settingsCtx.goToToday).not.toHaveBeenCalled();

    const paletteCtx = createContext({ paletteOpen: true, view: 'today' });
    expect(handleAppBackButton(paletteCtx)).toBe(true);
    expect(paletteCtx.closePalette).toHaveBeenCalledTimes(1);
    expect(paletteCtx.leaveApp).not.toHaveBeenCalled();

    const priorityCtx = createContext({
      quickCaptureOpen: true,
      settingsOpen: true,
      paletteOpen: true,
    });
    expect(handleAppBackButton(priorityCtx)).toBe(true);
    expect(priorityCtx.closeQuickCapture).toHaveBeenCalledTimes(1);
    expect(priorityCtx.closeSettings).not.toHaveBeenCalled();
    expect(priorityCtx.closePalette).not.toHaveBeenCalled();

    const settingsOverPaletteCtx = createContext({
      settingsOpen: true,
      paletteOpen: true,
    });
    expect(handleAppBackButton(settingsOverPaletteCtx)).toBe(true);
    expect(settingsOverPaletteCtx.closeSettings).toHaveBeenCalledTimes(1);
    expect(settingsOverPaletteCtx.closePalette).not.toHaveBeenCalled();
  });

  it('goes back from Note view when no menu or dialog is open', () => {
    const ctx = createContext({ view: 'canvas' });

    expect(handleAppBackButton(ctx)).toBe(true);
    expect(ctx.goBackFromNote).toHaveBeenCalledTimes(1);
    expect(ctx.goToToday).not.toHaveBeenCalled();
    expect(ctx.leaveApp).not.toHaveBeenCalled();
  });

  it('goes to Today from Board view', () => {
    const ctx = createContext({ view: 'board' });

    expect(handleAppBackButton(ctx)).toBe(true);
    expect(ctx.goToToday).toHaveBeenCalledTimes(1);
    expect(ctx.leaveApp).not.toHaveBeenCalled();
  });

  it('calls leaveApp on Today view and returns false if leaveApp is absent', () => {
    const ctx = createContext({ view: 'today' });
    expect(handleAppBackButton(ctx)).toBe(true);
    expect(ctx.leaveApp).toHaveBeenCalledTimes(1);

    const noLeaveCtx = createContext({ view: 'today', leaveApp: undefined });
    expect(handleAppBackButton(noLeaveCtx)).toBe(false);
  });
});

describe('uiStore quickCaptureDraft', () => {
  it('retains and clears quickCaptureDraft', () => {
    useUiStore.getState().setQuickCaptureDraft('unsaved thought');
    expect(useUiStore.getState().quickCaptureDraft).toBe('unsaved thought');

    useUiStore.getState().setQuickCaptureDraft('');
    expect(useUiStore.getState().quickCaptureDraft).toBe('');
  });
});
