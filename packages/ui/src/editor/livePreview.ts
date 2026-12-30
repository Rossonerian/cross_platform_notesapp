import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import type { EditorState, Extension, Range } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view';
import { tags as lezerTags } from '@lezer/highlight';
import katex from 'katex';

export interface LivePreviewOptions {
  onOpenLink: (target: string) => void;
  onClickTag?: (tag: string) => void;
}

const HEADING_RE = /^(#{1,6})(\s+)(.*)$/;
const CALLOUT_RE = /^\s*>\s*\[!(note|tip|warning|important)\]/i;
const CHECKBOX_RE = /^(\s*)([-*+]\s+)\[( |x|X)\](?=\s|$)/;
const LIST_BULLET_RE = /^(\s*)([-*+])(\s+)/;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const STRIKE_RE = /~~([^\n~]+?)~~/g;
const BOLD_RE = /\*\*([^\n*]+?)\*\*/g;
const ITALIC_RE = /(?<!\*)\*([^\n*]+?)\*(?!\*)/g;
const INLINE_MATH_RE = /(?<!\\)\$([^$\n]+?)(?<!\\)\$/g;
const TAG_RE = /(^|[\s(])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu;
const WIKILINK_RE = /\[\[([^\]|#\n]+)(?:[|#][^\]\n]*)?\]\]/g;

const pebbleHighlightStyle = HighlightStyle.define([
  { tag: lezerTags.keyword, color: 'var(--accent-strong)' },
  { tag: [lezerTags.string, lezerTags.special(lezerTags.string)], color: 'var(--success)' },
  { tag: [lezerTags.comment, lezerTags.meta], color: 'var(--editor-muted)', fontStyle: 'italic' },
  { tag: [lezerTags.number, lezerTags.bool, lezerTags.atom], color: 'var(--warning)' },
  { tag: [lezerTags.function(lezerTags.variableName), lezerTags.definition(lezerTags.variableName)], color: 'var(--editor-link)' },
  { tag: [lezerTags.typeName, lezerTags.className], color: 'var(--accent)' },
  { tag: lezerTags.operator, color: 'var(--editor-muted)' },
  { tag: lezerTags.monospace, fontFamily: 'var(--font-mono)' },
  { tag: lezerTags.strong, fontWeight: '700' },
  { tag: lezerTags.emphasis, fontStyle: 'italic' },
  { tag: lezerTags.strikethrough, textDecoration: 'line-through' },
  { tag: lezerTags.link, color: 'var(--editor-link)', textDecoration: 'underline' },
]);

const livePreviewTheme = EditorView.theme({
  '.cm-pebble-heading': {
    fontFamily: 'var(--font-display)',
    fontWeight: '700',
    lineHeight: '1.35',
  },
  '.cm-pebble-h1': { fontSize: '1.65em' },
  '.cm-pebble-h2': { fontSize: '23px', fontWeight: '600' },
  '.cm-pebble-h3': { fontSize: '1.22em' },
  '.cm-pebble-h4': { fontSize: '1.1em' },
  '.cm-pebble-h5': { fontSize: '1.02em' },
  '.cm-pebble-h6': { fontSize: '0.96em', color: 'var(--editor-muted)' },
  '.cm-pebble-heading-mark': {
    color: 'var(--editor-muted)',
    fontWeight: '400',
  },
  '.cm-pebble-mark-muted': {
    color: 'var(--editor-muted)',
  },
  '.cm-pebble-list-bullet': {
    color: 'var(--editor-muted)',
  },
  '.cm-pebble-bold': {
    fontWeight: '700',
  },
  '.cm-pebble-italic': {
    fontStyle: 'italic',
  },
  '.cm-pebble-strike': {
    textDecoration: 'line-through',
  },
  '.cm-pebble-callout': {
    borderLeft: '3px solid var(--accent)',
    backgroundColor: 'var(--editor-code-bg)',
    paddingLeft: '10px',
    borderRadius: '0 var(--radius-sm) var(--radius-sm) 0',
  },
  '.cm-pebble-callout-tip': { borderLeftColor: 'var(--success)' },
  '.cm-pebble-callout-warning': { borderLeftColor: 'var(--warning)' },
  '.cm-pebble-callout-important': { borderLeftColor: 'var(--danger)' },
  '.cm-pebble-tag': {
    backgroundColor: 'transparent',
    color: 'var(--editor-muted)',
    borderRadius: '0',
    padding: '0',
    fontSize: 'inherit',
    cursor: 'pointer',
  },
  '.cm-pebble-wikilink': {
    color: 'var(--editor-link)',
    textDecoration: 'underline',
    textUnderlineOffset: '2px',
    cursor: 'pointer',
  },
  '.cm-pebble-math': {
    display: 'inline-block',
    verticalAlign: 'baseline',
    padding: '0 2px',
  },
  '.cm-pebble-math-editing': {
    fontFamily: 'var(--font-mono)',
    backgroundColor: 'var(--editor-code-bg)',
    borderRadius: 'var(--radius-sm)',
  },
});

class CheckboxWidget extends WidgetType {
  constructor(
    private readonly checked: boolean,
    private readonly boxFrom: number,
    private readonly taskText: string,
  ) {
    super();
  }

  override eq(other: CheckboxWidget): boolean {
    return (
      this.checked === other.checked &&
      this.boxFrom === other.boxFrom &&
      this.taskText === other.taskText
    );
  }

  override toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-pebble-checkbox';
    input.checked = this.checked;
    const label =
      this.taskText.length > 0
        ? this.checked
          ? `Mark "${this.taskText}" incomplete`
          : `Mark "${this.taskText}" complete`
        : this.checked
          ? 'Mark task incomplete'
          : 'Mark task complete';
    input.setAttribute('aria-label', label);
    input.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
    input.addEventListener('change', () => {
      const nextChar = this.checked ? ' ' : 'x';
      const charPos = this.boxFrom + 1;
      if (charPos + 1 <= view.state.doc.length) {
        view.dispatch({
          changes: { from: charPos, to: charPos + 1, insert: nextChar },
        });
      }
    });
    return input;
  }

  override ignoreEvent(): boolean {
    return true;
  }
}

class BulletWidget extends WidgetType {
  override eq(): boolean {
    return true;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-pebble-list-bullet';
    span.textContent = '•';
    return span;
  }
}

class KatexWidget extends WidgetType {
  constructor(private readonly tex: string) {
    super();
  }

  override eq(other: KatexWidget): boolean {
    return this.tex === other.tex;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement('span');
    span.className = 'cm-pebble-math';
    katex.render(this.tex, span, {
      throwOnError: false,
      trust: false,
      strict: 'ignore',
    });
    return span;
  }
}

function isInsideNode(state: EditorState, pos: number, names: readonly string[]): boolean {
  let node: ReturnType<ReturnType<typeof syntaxTree>['resolveInner']> | null = syntaxTree(state).resolveInner(pos, 1);
  while (node) {
    if (names.includes(node.name)) {
      return true;
    }
    node = node.parent;
  }
  return false;
}

function isSelectionInside(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) {
      return true;
    }
  }
  return false;
}

function isRangeInList(from: number, to: number, ranges: ReadonlyArray<readonly [number, number]>): boolean {
  for (const [rFrom, rTo] of ranges) {
    if (from < rTo && to > rFrom) {
      return true;
    }
  }
  return false;
}

function buildVisibleDecorations(view: EditorView): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const { state } = view;
  const doc = state.doc;
  const seenLines = new Set<number>();
  const editorFocused = view.hasFocus;

  for (const { from, to } of view.visibleRanges) {
    let line = doc.lineAt(from);
    const endLineNumber = doc.lineAt(to).number;

    while (line.number <= endLineNumber) {
      if (!seenLines.has(line.number)) {
        seenLines.add(line.number);

        if (!isInsideNode(state, line.from, ['FencedCode', 'CodeBlock'])) {
          const text = line.text;
          const isActiveLine = editorFocused && isSelectionInside(state, line.from, line.to);

          const headingMatch = HEADING_RE.exec(text);
          if (headingMatch && headingMatch[1] && headingMatch[2] !== undefined) {
            const level = headingMatch[1].length;
            const markEnd = line.from + level + headingMatch[2].length;
            const isTitle =
              level === 1 && state.doc.sliceString(0, line.from).trim().length === 0;
            decos.push(
              Decoration.line({
                class: `cm-pebble-heading cm-pebble-h${level}${isTitle ? ' cm-pebble-title' : ''}`,
              }).range(line.from),
            );
            if (isActiveLine) {
              decos.push(
                Decoration.mark({ class: 'cm-pebble-heading-mark' }).range(
                  line.from,
                  line.from + level,
                ),
              );
            } else {
              decos.push(Decoration.replace({}).range(line.from, markEnd));
            }
          }

          const calloutMatch = CALLOUT_RE.exec(text);
          if (calloutMatch && calloutMatch[1]) {
            const kind = calloutMatch[1].toLowerCase();
            decos.push(
              Decoration.line({ class: `cm-pebble-callout cm-pebble-callout-${kind}` }).range(
                line.from,
              ),
            );
          }

          const checkboxMatch = CHECKBOX_RE.exec(text);
          if (
            checkboxMatch &&
            checkboxMatch[1] !== undefined &&
            checkboxMatch[2] !== undefined &&
            checkboxMatch[3] !== undefined
          ) {
            const bulletFrom = line.from + checkboxMatch[1].length;
            const boxFrom = bulletFrom + checkboxMatch[2].length;
            const boxTo = boxFrom + 3;
            const checked = checkboxMatch[3].toLowerCase() === 'x';
            const taskText = text.slice(boxTo - line.from).trim().slice(0, 80);
            if (isActiveLine) {
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(bulletFrom, boxFrom),
              );
            } else {
              decos.push(Decoration.replace({}).range(bulletFrom, boxFrom));
            }
            decos.push(
              Decoration.replace({
                widget: new CheckboxWidget(checked, boxFrom, taskText),
              }).range(boxFrom, boxTo),
            );
          } else {
            const listMatch = LIST_BULLET_RE.exec(text);
            if (listMatch && listMatch[1] !== undefined && listMatch[2] !== undefined) {
              const dashFrom = line.from + listMatch[1].length;
              const dashTo = dashFrom + listMatch[2].length;
              if (isActiveLine) {
                decos.push(
                  Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(dashFrom, dashTo),
                );
              } else {
                decos.push(
                  Decoration.replace({ widget: new BulletWidget() }).range(dashFrom, dashTo),
                );
              }
            }
          }

          const codeRanges: Array<readonly [number, number]> = [];
          INLINE_CODE_RE.lastIndex = 0;
          let codeMatch: RegExpExecArray | null;
          while ((codeMatch = INLINE_CODE_RE.exec(text)) !== null) {
            const cFrom = line.from + codeMatch.index;
            const cTo = cFrom + codeMatch[0].length;
            codeRanges.push([cFrom, cTo]);
            if (isActiveLine) {
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(cFrom, cFrom + 1),
              );
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(cTo - 1, cTo),
              );
            } else {
              decos.push(Decoration.replace({}).range(cFrom, cFrom + 1));
              decos.push(Decoration.replace({}).range(cTo - 1, cTo));
            }
          }

          STRIKE_RE.lastIndex = 0;
          let strikeMatch: RegExpExecArray | null;
          while ((strikeMatch = STRIKE_RE.exec(text)) !== null) {
            const sFrom = line.from + strikeMatch.index;
            const sTo = sFrom + strikeMatch[0].length;
            if (isRangeInList(sFrom, sTo, codeRanges)) continue;
            decos.push(
              Decoration.mark({ class: 'cm-pebble-strike' }).range(sFrom + 2, sTo - 2),
            );
            if (isActiveLine) {
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(sFrom, sFrom + 2),
              );
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(sTo - 2, sTo),
              );
            } else {
              decos.push(Decoration.replace({}).range(sFrom, sFrom + 2));
              decos.push(Decoration.replace({}).range(sTo - 2, sTo));
            }
          }

          BOLD_RE.lastIndex = 0;
          let boldMatch: RegExpExecArray | null;
          while ((boldMatch = BOLD_RE.exec(text)) !== null) {
            const bFrom = line.from + boldMatch.index;
            const bTo = bFrom + boldMatch[0].length;
            if (isRangeInList(bFrom, bTo, codeRanges)) continue;
            decos.push(
              Decoration.mark({ class: 'cm-pebble-bold' }).range(bFrom + 2, bTo - 2),
            );
            if (isActiveLine) {
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(bFrom, bFrom + 2),
              );
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(bTo - 2, bTo),
              );
            } else {
              decos.push(Decoration.replace({}).range(bFrom, bFrom + 2));
              decos.push(Decoration.replace({}).range(bTo - 2, bTo));
            }
          }

          ITALIC_RE.lastIndex = 0;
          let italicMatch: RegExpExecArray | null;
          while ((italicMatch = ITALIC_RE.exec(text)) !== null) {
            const iFrom = line.from + italicMatch.index;
            const iTo = iFrom + italicMatch[0].length;
            if (isRangeInList(iFrom, iTo, codeRanges)) continue;
            decos.push(
              Decoration.mark({ class: 'cm-pebble-italic' }).range(iFrom + 1, iTo - 1),
            );
            if (isActiveLine) {
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(iFrom, iFrom + 1),
              );
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(iTo - 1, iTo),
              );
            } else {
              decos.push(Decoration.replace({}).range(iFrom, iFrom + 1));
              decos.push(Decoration.replace({}).range(iTo - 1, iTo));
            }
          }

          INLINE_MATH_RE.lastIndex = 0;
          let mathMatch: RegExpExecArray | null;
          while ((mathMatch = INLINE_MATH_RE.exec(text)) !== null) {
            const raw = mathMatch[0];
            const tex = mathMatch[1];
            if (!raw || !tex || tex.trim().length === 0) continue;
            const matchFrom = line.from + mathMatch.index;
            const matchTo = matchFrom + raw.length;
            const prevChar = mathMatch.index > 0 ? text[mathMatch.index - 1] : '';
            const nextChar = text[mathMatch.index + raw.length] ?? '';
            if (prevChar === '$' || nextChar === '$') continue;
            if (isRangeInList(matchFrom, matchTo, codeRanges)) continue;

            if (isSelectionInside(state, matchFrom, matchTo)) {
              decos.push(
                Decoration.mark({ class: 'cm-pebble-math-editing' }).range(matchFrom, matchTo),
              );
            } else {
              decos.push(
                Decoration.replace({ widget: new KatexWidget(tex) }).range(matchFrom, matchTo),
              );
            }
          }

          TAG_RE.lastIndex = 0;
          let tagMatch: RegExpExecArray | null;
          while ((tagMatch = TAG_RE.exec(text)) !== null) {
            const lead = tagMatch[1] ?? '';
            const tagName = tagMatch[2];
            if (!tagName || /^\d+$/.test(tagName)) continue;
            const tagFrom = line.from + tagMatch.index + lead.length;
            const tagTo = tagFrom + 1 + tagName.length;
            if (isRangeInList(tagFrom, tagTo, codeRanges)) continue;
            decos.push(
              Decoration.mark({
                class: 'cm-pebble-tag',
                attributes: { 'data-tag': tagName.toLowerCase() },
              }).range(tagFrom, tagTo),
            );
          }

          WIKILINK_RE.lastIndex = 0;
          let linkMatch: RegExpExecArray | null;
          while ((linkMatch = WIKILINK_RE.exec(text)) !== null) {
            const rawLink = linkMatch[0];
            const target = linkMatch[1]?.trim();
            if (!rawLink || !target) continue;
            const linkFrom = line.from + linkMatch.index;
            const linkTo = linkFrom + rawLink.length;
            if (isRangeInList(linkFrom, linkTo, codeRanges)) continue;
            if (isActiveLine) {
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(linkFrom, linkFrom + 2),
              );
              decos.push(
                Decoration.mark({
                  class: 'cm-pebble-wikilink',
                  attributes: { 'data-wikilink': target },
                }).range(linkFrom + 2, linkTo - 2),
              );
              decos.push(
                Decoration.mark({ class: 'cm-pebble-mark-muted' }).range(linkTo - 2, linkTo),
              );
            } else {
              decos.push(Decoration.replace({}).range(linkFrom, linkFrom + 2));
              decos.push(
                Decoration.mark({
                  class: 'cm-pebble-wikilink',
                  attributes: { 'data-wikilink': target },
                }).range(linkFrom + 2, linkTo - 2),
              );
              decos.push(Decoration.replace({}).range(linkTo - 2, linkTo));
            }
          }
        }
      }

      if (line.number >= endLineNumber) break;
      line = doc.line(line.number + 1);
    }
  }

  return Decoration.set(decos, true);
}

export function createLivePreviewExtension(opts: LivePreviewOptions): Extension {
  const livePreviewPlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;

      constructor(view: EditorView) {
        this.decorations = buildVisibleDecorations(view);
      }

      update(update: ViewUpdate): void {
        if (update.docChanged || update.viewportChanged || update.selectionSet || update.focusChanged) {
          this.decorations = buildVisibleDecorations(update.view);
        }
      }
    },
    {
      decorations: (value) => value.decorations,
    },
  );

  const clickHandlers = EditorView.domEventHandlers({
    click(event) {
      const targetEl = event.target;
      if (!(targetEl instanceof HTMLElement)) return false;

      const linkEl = targetEl.closest<HTMLElement>('[data-wikilink]');
      if (linkEl) {
        const target = linkEl.dataset.wikilink;
        if (target) {
          event.preventDefault();
          opts.onOpenLink(target);
          return true;
        }
      }

      const tagEl = targetEl.closest<HTMLElement>('[data-tag]');
      if (tagEl && opts.onClickTag) {
        const tag = tagEl.dataset.tag;
        if (tag) {
          event.preventDefault();
          opts.onClickTag(tag);
          return true;
        }
      }

      return false;
    },
  });

  return [
    markdown({ codeLanguages: languages }),
    syntaxHighlighting(pebbleHighlightStyle),
    livePreviewTheme,
    livePreviewPlugin,
    clickHandlers,
  ];
}
