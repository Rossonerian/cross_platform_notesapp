import { expect, test, type Page } from '@playwright/test';
import {
  THEMES,
  importNotes,
  openBoard,
  openSearch,
  openSettings,
  setTheme,
  trackErrors,
} from './helpers';

interface ViewportSpec {
  name: string;
  viewport: { width: number; height: number };
  hasTouch: boolean;
}

const VIEWPORTS: ReadonlyArray<ViewportSpec> = [
  { name: '1120x760', viewport: { width: 1120, height: 760 }, hasTouch: false },
  { name: '768x1024', viewport: { width: 768, height: 1024 }, hasTouch: false },
  { name: '411x880-touch', viewport: { width: 411, height: 880 }, hasTouch: true },
  { name: '360x640-touch', viewport: { width: 360, height: 640 }, hasTouch: true },
];

/** The fixture title has 200 characters; Pebble keeps the first 120 as the title. */
const LONG_TITLE_200 = `${'LongTitle'.repeat(22)}AB`.slice(0, 120);

test.describe.configure({ mode: 'parallel' });

async function dismissToasts(page: Page): Promise<void> {
  const status = page.locator('[role="status"][aria-live="polite"]');
  const dismissButtons = status.getByRole('button', { name: 'Dismiss notification' });
  while ((await dismissButtons.count()) > 0) {
    await dismissButtons.first().click();
  }
  await expect(status).toBeEmpty();
}

async function ensureBoardNormal(page: Page): Promise<void> {
  const board = await openBoard(page);
  const archivedBtn = board.getByRole('button', { name: 'Archived', exact: true });
  if ((await archivedBtn.getAttribute('aria-pressed')) === 'true') {
    await archivedBtn.click();
    await expect(archivedBtn).toHaveAttribute('aria-pressed', 'false');
  }
  const deletedBtn = board.getByRole('button', { name: 'Deleted', exact: true });
  if ((await deletedBtn.getAttribute('aria-pressed')) === 'true') {
    await deletedBtn.click();
    await expect(deletedBtn).toHaveAttribute('aria-pressed', 'false');
  }
  const allBtn = board.getByRole('group', { name: 'Filter by tag' }).getByRole('button', {
    name: 'All',
    exact: true,
  });
  if ((await allBtn.getAttribute('aria-pressed')) !== 'true') {
    await allBtn.click();
    await expect(allBtn).toHaveAttribute('aria-pressed', 'true');
  }
}

async function goToTodayWithCarriedTasksAndText(page: Page): Promise<void> {
  await page.getByRole('banner').getByRole('button', { name: 'Today', exact: true }).click();
  const today = page.getByRole('region', { name: 'Today stream' });
  await expect(today).toBeVisible();

  const slip = today.locator('details.rollover-slip');
  if ((await slip.count()) === 0) {
    await today.getByRole('button', { name: 'Look for unfinished tasks' }).click();
  }
  await expect(slip.first()).toBeVisible();

  const editorContent = today.locator('.cm-content');
  await expect(editorContent).toBeVisible();
  const currentText = await editorContent.innerText();
  if (!currentText.includes('Today layout check')) {
    await editorContent.click();
    await page.keyboard.type('Today layout check\n- [ ] Review carried items\n#today\n');
    await expect(editorContent).toContainText('Today layout check');
  }
}

async function goToBoard(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  await expect(board.locator('.board-card').first()).toBeVisible();
}

async function goToBoardWithOpenMenu(page: Page): Promise<void> {
  await goToBoard(page);
  const board = page.getByRole('region', { name: 'Board' });
  const trigger = board.locator('.board-card').first().getByRole('button', {
    name: /^Actions for /,
  });
  await trigger.click();
  await expect(page.getByRole('menu')).toBeVisible();
}

async function goToBoardEmptyFilter(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  const planningBtn = board
    .getByRole('group', { name: 'Filter by tag' })
    .getByRole('button', { name: '#planning', exact: true });
  await planningBtn.click();
  await expect(planningBtn).toHaveAttribute('aria-pressed', 'true');

  const projectIdeasActions = board.getByRole('button', { name: 'Actions for Project Ideas' });
  if ((await projectIdeasActions.count()) > 0) {
    await projectIdeasActions.click();
    await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await dismissToasts(page);
  }
  await expect(board.getByText('No notes tagged #planning.')).toBeVisible();
}

async function goToArchived(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  const archivedBtn = board.getByRole('button', { name: 'Archived', exact: true });
  await archivedBtn.click();
  await expect(archivedBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(board.getByRole('heading', { name: 'Archived Fixture Note' })).toBeVisible();
}

async function goToDeleted(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  const deletedBtn = board.getByRole('button', { name: 'Deleted', exact: true });
  await deletedBtn.click();
  await expect(deletedBtn).toHaveAttribute('aria-pressed', 'true');
  await expect(board.locator('.board-card').first()).toBeVisible();
}

async function goToNote(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  await board.getByRole('button', { name: 'Pinned Fixture Note', exact: true }).click();
  const canvas = page.getByRole('region', { name: 'Note canvas' });
  await expect(canvas).toBeVisible();
  await expect(canvas.locator('.cm-content')).toContainText('Pinned Fixture Note');
}

async function goToNote200CharTitle(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  await board.getByRole('button', { name: LONG_TITLE_200, exact: true }).click();
  const canvas = page.getByRole('region', { name: 'Note canvas' });
  await expect(canvas).toBeVisible();
  await expect(canvas.locator('.cm-content')).toContainText('Body under long title.');
}

async function goToSearchOpen(page: Page): Promise<void> {
  const palette = await openSearch(page);
  await expect(palette.getByRole('combobox')).toBeVisible();
}

async function goToSearchNoResult(page: Page): Promise<void> {
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  if (!(await palette.isVisible())) {
    await openSearch(page);
  }
  const combobox = palette.getByRole('combobox', {
    name: 'Search commands, notes, and tags',
  });
  await combobox.fill('nonexistent-xyz-999');
  await expect(palette.getByText('No matching commands or notes')).toBeVisible();
}

async function goToSettingsTop(page: Page): Promise<void> {
  const settings = await openSettings(page);
  await settings.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(settings.getByRole('heading', { name: 'Settings' })).toBeVisible();
}

async function goToSettingsScrolledToEnd(page: Page): Promise<void> {
  const settings = page.getByRole('dialog', { name: 'Settings' });
  if (!(await settings.isVisible())) {
    await openSettings(page);
  }
  await settings.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(settings.getByRole('button', { name: 'Turn on encryption' })).toBeVisible();
}

async function goToToastVisible(page: Page): Promise<void> {
  await ensureBoardNormal(page);
  const board = page.getByRole('region', { name: 'Board' });
  const trigger = board.getByRole('button', { name: 'Actions for Only Title Note' });
  await trigger.click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(page.locator('[role="status"][aria-live="polite"]')).toContainText(
    'Deleted Only Title Note',
  );
}

async function auditLayout(
  page: Page,
  screen: string,
  isTouch: boolean,
): Promise<string[]> {
  // Opening animations scale and move dialogs: measure only once they are done.
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document
            .getAnimations()
            .filter(
              (an) =>
                an.playState === 'running' && an.effect?.getComputedTiming().iterations !== Infinity,
            ).length,
      ),
    )
    .toBe(0);
  return page.evaluate(
    ({ screenName, touch }) => {
      const problems: string[] = [];
      const minHit = touch ? 44 : 24;
      const vw = window.innerWidth;

      function describe(el: Element): string {
        const tag = el.tagName.toLowerCase();
        const id = el.id ? `#${el.id}` : '';
        const classes = Array.from(el.classList)
          .slice(0, 3)
          .map((c) => `.${c}`)
          .join('');
        const aria = el.getAttribute('aria-label');
        const ariaPart = aria ? `[aria-label="${aria.slice(0, 32)}"]` : '';
        return `${tag}${id}${classes}${ariaPart}`;
      }

      function isVisuallyHidden1px(el: Element, rect: DOMRect, style: CSSStyleDeclaration): boolean {
        if (rect.width <= 2 && rect.height <= 2) {
          if (
            style.overflow === 'hidden' ||
            style.clipPath.includes('inset(50%)') ||
            el.classList.contains('chrome-action-label')
          ) {
            return true;
          }
        }
        return false;
      }

      function isVisible(el: Element): boolean {
        if (typeof el.checkVisibility === 'function') {
          if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) {
            return false;
          }
        }
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      }

      function hasDirectText(el: Element): boolean {
        for (const node of el.childNodes) {
          if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length > 0) {
            return true;
          }
        }
        return false;
      }

      function isTransparentColor(color: string): boolean {
        const c = color.trim().toLowerCase();
        if (c === 'transparent') return true;
        const match = c.match(/^rgba?\(([^)]+)\)$/);
        if (!match) return false;
        const parts = match[1]!.split(',').map((s) => s.trim());
        if (parts.length === 4) {
          return parseFloat(parts[3]!) === 0;
        }
        return false;
      }

      function getAccessibleName(el: Element): string {
        const ariaLabel = el.getAttribute('aria-label')?.trim();
        if (ariaLabel) return ariaLabel;

        const labelledBy = el.getAttribute('aria-labelledby');
        if (labelledBy) {
          const text = labelledBy
            .split(/\s+/)
            .map((id) => document.getElementById(id)?.textContent?.trim() ?? '')
            .join(' ')
            .trim();
          if (text) return text;
        }

        if (
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof HTMLSelectElement
        ) {
          if (el.labels && el.labels.length > 0) {
            const labelText = Array.from(el.labels)
              .map((l) => l.textContent?.trim() ?? '')
              .join(' ')
              .trim();
            if (labelText) return labelText;
          }
          const parentLabel = el.closest('label');
          if (parentLabel?.textContent?.trim()) {
            return parentLabel.textContent.trim();
          }
          if (el instanceof HTMLInputElement && (el.type === 'button' || el.type === 'submit' || el.type === 'reset')) {
            if (el.value.trim()) return el.value.trim();
          }
        }

        const textContent = el.textContent?.trim();
        if (textContent) return textContent;

        const innerAria = el.querySelector('[aria-label]')?.getAttribute('aria-label')?.trim();
        if (innerAria) return innerAria;

        const imgAlt = el.querySelector('img[alt]')?.getAttribute('alt')?.trim();
        if (imgAlt) return imgAlt;

        const title = el.getAttribute('title')?.trim();
        if (title) return title;

        return '';
      }

      function isDisabled(el: Element): boolean {
        if (
          el instanceof HTMLButtonElement ||
          el instanceof HTMLInputElement ||
          el instanceof HTMLSelectElement ||
          el instanceof HTMLTextAreaElement
        ) {
          if (el.disabled) return true;
        }
        return el.getAttribute('aria-disabled') === 'true';
      }

      function isClippedByHorizontalScroller(el: Element, rect: DOMRect): boolean {
        let parent = el.parentElement;
        while (parent && parent !== document.body) {
          const ps = getComputedStyle(parent);
          if (
            (ps.overflowX === 'auto' || ps.overflowX === 'scroll') &&
            parent.scrollWidth > parent.clientWidth + 1
          ) {
            const pr = parent.getBoundingClientRect();
            if (rect.right > pr.right + 1 || rect.left < pr.left - 1) {
              return true;
            }
          }
          parent = parent.parentElement;
        }
        return false;
      }

      function getOverlayLayer(el: Element): Element | null {
        return el.closest('[role="menu"], [role="dialog"], .toast-stack .toast');
      }

      // 1. Horizontal page overflow
      if (document.documentElement.scrollWidth > vw + 1) {
        problems.push(
          `${screenName}: html: horizontal page overflow (scrollWidth=${document.documentElement.scrollWidth}, innerWidth=${vw})`,
        );
      }

      const openOverlays = Array.from(
        document.querySelectorAll('[role="menu"], [role="dialog"], .toast-stack .toast'),
      ).filter(isVisible);

      // 2. Interactive controls checks
      const interactiveSelector = [
        'a[href]',
        'button',
        'input:not([type="hidden"])',
        'select',
        'textarea',
        'summary',
        '[role="button"]',
        '[role="link"]',
        '[role="menuitem"]',
        '[role="menuitemradio"]',
        '[role="menuitemcheckbox"]',
        '[role="option"]',
        '[role="tab"]',
        '[role="checkbox"]',
        '[role="combobox"]',
        '[tabindex]:not([tabindex="-1"])',
      ].join(',');

      const visibleControls: Array<{
        el: Element;
        rect: DOMRect;
        layer: Element | null;
      }> = [];

      for (const el of document.querySelectorAll(interactiveSelector)) {
        if (!isVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);

        // Accessible name
        if (!getAccessibleName(el)) {
          problems.push(`${screenName}: ${describe(el)}: interactive element has no accessible name`);
        }

        // Partly outside viewport width (ignoring items inside a horizontal scroller)
        if (!isClippedByHorizontalScroller(el, rect)) {
          if (rect.left < -1 || rect.right > vw + 1) {
            problems.push(
              `${screenName}: ${describe(el)}: interactive element partly outside viewport width (left=${Math.round(rect.left)}, right=${Math.round(rect.right)}, vw=${vw})`,
            );
          }
        }

        // Hit area check (counting ::before / ::after)
        const before = getComputedStyle(el, '::before');
        const after = getComputedStyle(el, '::after');
        let hitW = rect.width;
        let hitH = rect.height;
        if (before.content !== 'none' && before.content !== '') {
          const bw = parseFloat(before.width);
          const bh = parseFloat(before.height);
          if (!Number.isNaN(bw)) hitW = Math.max(hitW, bw);
          if (!Number.isNaN(bh)) hitH = Math.max(hitH, bh);
        }
        if (after.content !== 'none' && after.content !== '') {
          const aw = parseFloat(after.width);
          const ah = parseFloat(after.height);
          if (!Number.isNaN(aw)) hitW = Math.max(hitW, aw);
          if (!Number.isNaN(ah)) hitH = Math.max(hitH, ah);
        }
        if (hitW < minHit - 0.5 || hitH < minHit - 0.5) {
          problems.push(
            `${screenName}: ${describe(el)}: hit area ${Math.round(hitW)}x${Math.round(hitH)} under ${minHit}x${minHit}`,
          );
        }

        if (!isDisabled(el) && !isVisuallyHidden1px(el, rect, style)) {
          // Only the part that is not scrolled out of sight can cover another control.
          let { left, right, top, bottom } = rect;
          for (let p = el.parentElement; p !== null && p !== document.body; p = p.parentElement) {
            const ps = getComputedStyle(p);
            if (ps.overflowX === 'visible' && ps.overflowY === 'visible') continue;
            const pr = p.getBoundingClientRect();
            left = Math.max(left, pr.left);
            right = Math.min(right, pr.right);
            top = Math.max(top, pr.top);
            bottom = Math.min(bottom, pr.bottom);
          }
          if (right > left && bottom > top) {
            visibleControls.push({
              el,
              rect: new DOMRect(left, top, right - left, bottom - top),
              layer: getOverlayLayer(el),
            });
          }
        }
      }

      // 3. Control overlaps (> 4px both ways)
      for (let i = 0; i < visibleControls.length; i += 1) {
        const a = visibleControls[i]!;
        for (let j = i + 1; j < visibleControls.length; j += 1) {
          const b = visibleControls[j]!;
          if (a.el.contains(b.el) || b.el.contains(a.el)) continue;

          // If an overlay is open and one control is inside an overlay while the other is behind it
          if (openOverlays.length > 0 && a.layer !== b.layer) continue;

          // The top bar stays in place while a scrolled page slides under it.
          const aInBar = a.el.closest('.app-chrome') !== null;
          const bInBar = b.el.closest('.app-chrome') !== null;
          if (window.scrollY > 0 && aInBar !== bInBar) continue;

          const overlapX = Math.min(a.rect.right, b.rect.right) - Math.max(a.rect.left, b.rect.left);
          const overlapY = Math.min(a.rect.bottom, b.rect.bottom) - Math.max(a.rect.top, b.rect.top);
          if (overlapX > 4 && overlapY > 4) {
            problems.push(
              `${screenName}: ${describe(a.el)}: overlaps ${describe(b.el)} by ${Math.round(overlapX)}x${Math.round(overlapY)}px`,
            );
          }
        }
      }

      // 4. Text cut off, zero-size / transparent text, body text < 12px
      for (const el of document.querySelectorAll('*')) {
        if (
          el instanceof HTMLInputElement ||
          el instanceof HTMLTextAreaElement ||
          el instanceof SVGElement ||
          el instanceof HTMLCanvasElement ||
          el instanceof HTMLImageElement
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        const hidden1px = isVisuallyHidden1px(el, rect, style);

        if (hasDirectText(el) && !hidden1px) {
          const fontSize = parseFloat(style.fontSize);
          if (rect.width === 0 || rect.height === 0 || Number.isNaN(fontSize) || fontSize <= 0) {
            if (style.display !== 'none' && style.visibility !== 'hidden') {
              problems.push(`${screenName}: ${describe(el)}: zero-size text element`);
            }
          } else if (isVisible(el)) {
            if (isTransparentColor(style.color)) {
              problems.push(`${screenName}: ${describe(el)}: transparent text colour`);
            }
            if (el.getAttribute('aria-hidden') !== 'true' && fontSize < 12) {
              problems.push(
                `${screenName}: ${describe(el)}: body text under 12px (${fontSize.toFixed(1)}px)`,
              );
            }
          }
        }

        if (!isVisible(el) || hidden1px) continue;
        if (el.closest('.board-filter-scroll')) continue;

        const overflowHidden =
          style.overflowX === 'hidden' || style.overflow === 'hidden' || style.overflowX === 'clip';
        const hasEllipsis = style.textOverflow === 'ellipsis';
        const hasLineClamp =
          style.webkitLineClamp !== '' &&
          style.webkitLineClamp !== 'none' &&
          style.display === '-webkit-box';

        if (
          overflowHidden &&
          !hasEllipsis &&
          !hasLineClamp &&
          (el.textContent ?? '').trim().length > 0 &&
          el.scrollWidth > el.clientWidth + 1
        ) {
          problems.push(
            `${screenName}: ${describe(el)}: text cut off (scrollWidth=${el.scrollWidth}, clientWidth=${el.clientWidth})`,
          );
        }
      }

      // 5. Sheet text area background must match sheet
      for (const sheet of document.querySelectorAll('.today-sheet, .note-sheet')) {
        if (!isVisible(sheet)) continue;
        const sheetBg = getComputedStyle(sheet).backgroundColor;
        for (const inner of sheet.querySelectorAll('.editor-surface, .cm-editor, .cm-scroller, .cm-content')) {
          if (!isVisible(inner)) continue;
          const innerBg = getComputedStyle(inner).backgroundColor;
          if (!isTransparentColor(innerBg) && innerBg !== sheetBg) {
            problems.push(
              `${screenName}: ${describe(inner)}: text area background (${innerBg}) differs from sheet (${sheetBg})`,
            );
          }
        }
      }

      return problems;
    },
    { screenName: screen, touch: isTouch },
  );
}

async function auditTabFocusMarks(
  page: Page,
  screenName: string,
): Promise<string[]> {
  await page.evaluate(() => {
    const win = window as unknown as {
      __unfocusedStyles?: WeakMap<
        Element,
        { outline: string; outlineWidth: string; outlineStyle: string; boxShadow: string }
      >;
    };
    const map = new WeakMap<
      Element,
      { outline: string; outlineWidth: string; outlineStyle: string; boxShadow: string }
    >();
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    const selector =
      'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';
    for (const el of document.querySelectorAll(selector)) {
      const card = el.closest('.board-card');
      const target = el.classList.contains('board-card-open') && card ? card : el;
      const ts = getComputedStyle(target);
      map.set(el, {
        outline: ts.outline,
        outlineWidth: ts.outlineWidth,
        outlineStyle: ts.outlineStyle,
        boxShadow: ts.boxShadow,
      });
    }
    const openDialog = document.querySelector('[role="dialog"]');
    if (openDialog instanceof HTMLElement) {
      openDialog.focus();
    }
    win.__unfocusedStyles = map;
  });

  const problems: string[] = [];
  const seen = new Set<string>();

  for (let step = 0; step < 80; step += 1) {
    await page.keyboard.press('Tab');
    const result = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) {
        return { done: true, key: '', issue: null as string | null };
      }
      if (el.classList.contains('cm-content') || el.getAttribute('role') === 'dialog') {
        return { done: false, key: el.tagName + el.className, issue: null as string | null };
      }
      const win = window as unknown as {
        __unfocusedStyles?: WeakMap<
          Element,
          { outline: string; outlineWidth: string; outlineStyle: string; boxShadow: string }
        >;
      };
      const prev = win.__unfocusedStyles?.get(el);
      const card = el.closest('.board-card');
      const target = el.classList.contains('board-card-open') && card ? card : el;
      const cur = getComputedStyle(target);

      const hasOutline =
        cur.outlineStyle !== 'none' &&
        parseFloat(cur.outlineWidth) > 0 &&
        (!prev || cur.outline !== prev.outline);
      const hasShadow =
        cur.boxShadow !== 'none' && (!prev || cur.boxShadow !== prev.boxShadow);

      const tag = el.tagName.toLowerCase();
      const aria = el.getAttribute('aria-label') ?? '';
      const text = (el.textContent ?? '').trim().slice(0, 24);
      const position = [...document.querySelectorAll('*')].indexOf(el);
      const key = `${tag}:${aria}:${text}:${position}`;

      if (!hasOutline && !hasShadow) {
        return {
          done: false,
          key,
          issue: `${key} has no visible focus mark (outline=${cur.outline}, boxShadow=${cur.boxShadow})`,
        };
      }
      return { done: false, key, issue: null as string | null };
    });

    if (result.done) break;
    if (seen.has(result.key)) break;
    seen.add(result.key);
    if (result.issue) {
      problems.push(`${screenName}: ${result.issue}`);
    }
  }

  return problems;
}

for (const vp of VIEWPORTS) {
  test.describe(`Layout (${vp.name})`, () => {
    test.use({ viewport: vp.viewport, hasTouch: vp.hasTouch });

    for (const theme of THEMES) {
      for (const mode of ['Light', 'Dark'] as const) {
        test(`${theme.label} ${mode} — all screens`, async ({ page }) => {
          test.setTimeout(40_000);
          const errors = trackErrors(page);
          await page.goto('/');
          await expect(page.getByRole('region', { name: 'Today stream' })).toBeVisible();

          await setTheme(page, theme.label, mode);
          await importNotes(page);
          await dismissToasts(page);

          const allProblems: string[] = [];

          // 1. Today with carried tasks and text
          await goToTodayWithCarriedTasksAndText(page);
          allProblems.push(...(await auditLayout(page, 'Today with carried tasks and text', vp.hasTouch)));
          if (!vp.hasTouch && mode === 'Light') {
            allProblems.push(...(await auditTabFocusMarks(page, 'Today')));
          }

          // 2. Board
          await goToBoard(page);
          allProblems.push(...(await auditLayout(page, 'Board', vp.hasTouch)));
          if (!vp.hasTouch && mode === 'Light') {
            allProblems.push(...(await auditTabFocusMarks(page, 'Board')));
          }

          // 3. Board with open menu
          await goToBoardWithOpenMenu(page);
          allProblems.push(...(await auditLayout(page, 'Board with open menu', vp.hasTouch)));
          await page.keyboard.press('Escape');
          await expect(page.getByRole('menu')).toBeHidden();

          // 4. Board empty filter
          await goToBoardEmptyFilter(page);
          allProblems.push(...(await auditLayout(page, 'Board empty filter', vp.hasTouch)));

          // 5. Archived
          await goToArchived(page);
          allProblems.push(...(await auditLayout(page, 'Archived', vp.hasTouch)));

          // 6. Deleted
          await goToDeleted(page);
          allProblems.push(...(await auditLayout(page, 'Deleted', vp.hasTouch)));

          // 7. Note
          await goToNote(page);
          allProblems.push(...(await auditLayout(page, 'Note', vp.hasTouch)));

          // 8. Note with 200-character title
          await goToNote200CharTitle(page);
          allProblems.push(...(await auditLayout(page, 'Note 200-char title', vp.hasTouch)));

          // 9. Search open
          await goToSearchOpen(page);
          allProblems.push(...(await auditLayout(page, 'Search open', vp.hasTouch)));

          // 10. Search with no result
          await goToSearchNoResult(page);
          allProblems.push(...(await auditLayout(page, 'Search with no result', vp.hasTouch)));
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeHidden();

          // 11. Settings top
          await goToSettingsTop(page);
          allProblems.push(...(await auditLayout(page, 'Settings top', vp.hasTouch)));
          if (!vp.hasTouch && mode === 'Light') {
            allProblems.push(...(await auditTabFocusMarks(page, 'Settings')));
          }

          // 12. Settings scrolled to end
          await goToSettingsScrolledToEnd(page);
          allProblems.push(...(await auditLayout(page, 'Settings scrolled to end', vp.hasTouch)));
          await page
            .getByRole('dialog', { name: 'Settings' })
            .getByRole('button', { name: 'Close settings' })
            .click();
          await expect(page.getByRole('dialog', { name: 'Settings' })).toBeHidden();

          // 13. Toast visible
          await goToToastVisible(page);
          allProblems.push(...(await auditLayout(page, 'Toast visible', vp.hasTouch)));

          expect(allProblems).toEqual([]);
          expect(errors).toEqual([]);
        });
      }
    }
  });
}

test('on a phone the top bar stays below the status bar while scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await page.goto('/');
  await openBoard(page);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: 52 } });
  await page.evaluate(() => document.documentElement.setAttribute('data-platform', 'android'));

  const bar = page.getByRole('banner');
  expect((await bar.boundingBox())?.y).toBeGreaterThanOrEqual(52);
  await page.evaluate(() => window.scrollTo(0, 400));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  expect((await bar.boundingBox())?.y).toBeGreaterThanOrEqual(52);
});

test('Liquid Glass text stays readable over any window behind the app', async ({ page }) => {
  await page.goto('/');
  for (const mode of ['Light', 'Dark'] as const) {
    await setTheme(page, 'Liquid Glass', mode);
    const contrast = await page.evaluate((behind) => {
      const root = document.documentElement;
      root.setAttribute('data-material', 'vibrancy');
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      const luminance = (...layers: string[]): number => {
        for (const layer of layers) {
          ctx.fillStyle = layer;
          ctx.fillRect(0, 0, 1, 1);
        }
        const [r = 0, g = 0, b = 0] = Array.from(ctx.getImageData(0, 0, 1, 1).data, (v) => {
          const c = v / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const style = getComputedStyle(root);
      const back = luminance(behind, style.backgroundColor);
      const text = luminance(style.getPropertyValue('--text-secondary').trim());
      return (Math.max(back, text) + 0.05) / (Math.min(back, text) + 0.05);
    }, mode === 'Dark' ? 'white' : 'black');
    expect(contrast, mode).toBeGreaterThanOrEqual(4.5);
  }
});
