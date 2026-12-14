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

const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const CALLOUT_RE = /^\s*>\s*\[!(note|tip|warning|important)\]/i;
const CHECKBOX_RE = /^(\s*[-*+]\s+)\[( |x|X)\](?=\s|$)/;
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
  '.cm-pebble-h2': { fontSize: '1.4em' },
  '.cm-pebble-h3': { fontSize: '1.22em' },
  '.cm-pebble-h4': { fontSize: '1.1em' },
  '.cm-pebble-h5': { fontSize: '1.02em' },
  '.cm-pebble-h6': { fontSize: '0.96em', color: 'var(--editor-muted)' },
  '.cm-pebble-heading-mark': {
    color: 'var(--editor-muted)',
    fontWeight: '400',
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
  '.cm-pebble-checkbox': {
    cursor: 'pointer',
    accentColor: 'var(--accent)',
    verticalAlign: 'middle',
    marginRight: '4px',
  },
  '.cm-pebble-tag': {
    backgroundColor: 'var(--tag-bg)',
    color: 'var(--tag-fg)',
    borderRadius: 'var(--radius-pill)',
    padding: '1px 6px',
    fontSize: '0.9em',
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
  ) {
    super();
  }

  override eq(other: CheckboxWidget): boolean {
    return this.checked === other.checked && this.boxFrom === other.boxFrom;
  }

  override toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'cm-pebble-checkbox';
    input.checked = this.checked;
    input.setAttribute('aria-label', this.checked ? 'Mark task incomplete' : 'Mark task complete');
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

function buildVisibleDecorations(view: EditorView): DecorationSet {
  const decos: Range<Decoration>[] = [];
  const { state } = view;
  const doc = state.doc;
  const seenLines = new Set<number>();

  for (const { from, to } of view.visibleRanges) {
    let line = doc.lineAt(from);
    const endLineNumber = doc.lineAt(to).number;

    while (line.number <= endLineNumber) {
      if (!seenLines.has(line.number)) {
        seenLines.add(line.number);

        if (!isInsideNode(state, line.from, ['FencedCode', 'CodeBlock'])) {
          const text = line.text;

          const headingMatch = HEADING_RE.exec(text);
          if (headingMatch && headingMatch[1]) {
            const level = headingMatch[1].length;
            decos.push(
              Decoration.line({ class: `cm-pebble-heading cm-pebble-h${level}` }).range(line.from),
            );
            decos.push(
              Decoration.mark({ class: 'cm-pebble-heading-mark' }).range(
                line.from,
                line.from + level,
              ),
            );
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
          if (checkboxMatch && checkboxMatch[1] !== undefined && checkboxMatch[2] !== undefined) {
            const boxFrom = line.from + checkboxMatch[1].length;
            const boxTo = boxFrom + 3;
            const checked = checkboxMatch[2].toLowerCase() === 'x';
            decos.push(
              Decoration.replace({
                widget: new CheckboxWidget(checked, boxFrom),
              }).range(boxFrom, boxTo),
            );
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
            if (isInsideNode(state, matchFrom, ['InlineCode'])) continue;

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
            if (isInsideNode(state, tagFrom, ['InlineCode'])) continue;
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
            if (isInsideNode(state, linkFrom, ['InlineCode'])) continue;
            decos.push(
              Decoration.mark({
                class: 'cm-pebble-wikilink',
                attributes: { 'data-wikilink': target },
              }).range(linkFrom, linkTo),
            );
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
        if (update.docChanged || update.viewportChanged || update.selectionSet) {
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
