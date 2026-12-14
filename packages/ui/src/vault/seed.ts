export interface SeedNoteDefinition {
  id: string;
  kind: 'card' | 'note';
  accentColor?: string;
  body: string;
}

export const SEED_NOTES: ReadonlyArray<SeedNoteDefinition> = [
  {
    id: 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d',
    kind: 'card',
    accentColor: '#6750a4',
    body: [
      '# Welcome to Pebble',
      '',
      'Pebble is a local-first notes and tasks workspace powered by CRDTs.',
      '',
      '- [ ] Explore [[Keyboard Shortcuts & Markdown]]',
      '- [ ] Try switching themes in Settings',
      '- [x] Open your Today stream',
      '',
      '> [!tip] Everything stays in your browser IndexedDB and can be exported as Markdown anytime.',
      '',
      '#pebble/welcome #getting-started',
    ].join('\n'),
  },
  {
    id: 'b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e',
    kind: 'note',
    body: [
      '# Keyboard Shortcuts & Markdown',
      '',
      'Use `Cmd/Ctrl+K` to open the command palette from anywhere.',
      '',
      '## Live Preview Examples',
      '',
      'Inline math renders safely with KaTeX: $E=mc^2$.',
      '',
      '> [!note] Link any note with double brackets like [[Welcome to Pebble]] or [[Project Ideas]].',
      '',
      '```ts',
      'export function greet(name: string): string {',
      '  return `Hello, ${name}!`;',
      '}',
      '```',
      '',
      '#pebble/docs #markdown/preview',
    ].join('\n'),
  },
  {
    id: 'c3d4e5f6-a7b8-4c9d-8e0f-1a2b3c4d5e6f',
    kind: 'card',
    accentColor: '#006a6a',
    body: [
      '# Project Ideas',
      '',
      'Quick cards for capturing structured thoughts on the Board.',
      '',
      '- [ ] Draft weekly review template',
      '- [ ] Tag notes with `#work/planning` for fast filtering',
      '',
      'Related: [[Reading List]]',
      '',
      '#work/ideas #planning',
    ].join('\n'),
  },
  {
    id: 'd4e5f6a7-b8c9-4d0e-9f1a-2b3c4d5e6f7a',
    kind: 'card',
    accentColor: '#8c4f00',
    body: [
      '# Reading List',
      '',
      '- [ ] Designing Data-Intensive Applications',
      '- [ ] Local-First Software (Ink & Switch)',
      '',
      'Back to [[Welcome to Pebble]].',
      '',
      '#reading/tech #notes',
    ].join('\n'),
  },
];
