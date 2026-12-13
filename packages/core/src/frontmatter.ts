type NoteKind = 'daily' | 'card' | 'note';

export interface Frontmatter {
  id: string;
  kind: NoteKind;
  dailyDate?: string;
  tags: string[];
  pinned: boolean;
  archived: boolean;
  accentColor?: string;
  createdAt: string;
  updatedAt: string;
}

function unquoteScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === 'string') return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function normalizeTag(raw: string): string {
  return unquoteScalar(raw).replace(/^#/, '').trim();
}

function parseTagsValue(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed === '[]') return [];
  const inner =
    trimmed.startsWith('[') && trimmed.endsWith(']')
      ? trimmed.slice(1, -1)
      : trimmed;

  return inner
    .split(',')
    .map(normalizeTag)
    .filter((t) => t.length > 0);
}

function parseNoteKind(raw: string): NoteKind | undefined {
  const val = unquoteScalar(raw);
  if (val === 'daily' || val === 'card' || val === 'note') {
    return val;
  }
  return undefined;
}

function parseBoolean(raw: string): boolean | undefined {
  const val = unquoteScalar(raw).toLowerCase();
  if (val === 'true') return true;
  if (val === 'false') return false;
  return undefined;
}

export function serializeFrontmatter(f: Frontmatter): string {
  const lines: string[] = ['---'];
  lines.push(`id: ${JSON.stringify(f.id)}`);
  lines.push(`kind: ${JSON.stringify(f.kind)}`);
  if (f.dailyDate !== undefined) {
    lines.push(`dailyDate: ${JSON.stringify(f.dailyDate)}`);
  }
  lines.push(`tags: [${f.tags.map((t) => JSON.stringify(t)).join(', ')}]`);
  lines.push(`pinned: ${String(f.pinned)}`);
  lines.push(`archived: ${String(f.archived)}`);
  if (f.accentColor !== undefined) {
    lines.push(`accentColor: ${JSON.stringify(f.accentColor)}`);
  }
  lines.push(`createdAt: ${JSON.stringify(f.createdAt)}`);
  lines.push(`updatedAt: ${JSON.stringify(f.updatedAt)}`);
  lines.push('---');
  return `${lines.join('\n')}\n`;
}

export function parseFrontmatter(text: string): {
  data: Partial<Frontmatter>;
  body: string;
} {
  const openMatch = /^---\r?\n/.exec(text);
  if (!openMatch) {
    return { data: {}, body: text };
  }

  const afterOpen = openMatch[0].length;
  const closeMatch = /\r?\n---(?:\r?\n|$)/.exec(text.slice(afterOpen));
  if (!closeMatch) {
    return { data: {}, body: text };
  }

  const yamlBlock = text.slice(afterOpen, afterOpen + closeMatch.index);
  const body = text.slice(afterOpen + closeMatch.index + closeMatch[0].length);
  const data: Partial<Frontmatter> = {};
  const lines = yamlBlock.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const colonIdx = line.indexOf(':');
    if (colonIdx <= 0) continue;

    const key = line.slice(0, colonIdx).trim();
    const rest = line.slice(colonIdx + 1).trim();

    if (key === 'tags') {
      if (rest.length === 0) {
        const blockTags: string[] = [];
        while (i + 1 < lines.length) {
          const next = lines[i + 1] ?? '';
          const itemMatch = /^\s*-\s+(.*)$/.exec(next);
          if (!itemMatch) break;
          const tag = normalizeTag(itemMatch[1] ?? '');
          if (tag.length > 0) blockTags.push(tag);
          i++;
        }
        data.tags = blockTags;
      } else {
        data.tags = parseTagsValue(rest);
      }
      continue;
    }

    switch (key) {
      case 'id':
        data.id = unquoteScalar(rest);
        break;
      case 'kind': {
        const kind = parseNoteKind(rest);
        if (kind !== undefined) data.kind = kind;
        break;
      }
      case 'dailyDate':
        data.dailyDate = unquoteScalar(rest);
        break;
      case 'pinned': {
        const pinned = parseBoolean(rest);
        if (pinned !== undefined) data.pinned = pinned;
        break;
      }
      case 'archived': {
        const archived = parseBoolean(rest);
        if (archived !== undefined) data.archived = archived;
        break;
      }
      case 'accentColor':
        data.accentColor = unquoteScalar(rest);
        break;
      case 'createdAt':
        data.createdAt = unquoteScalar(rest);
        break;
      case 'updatedAt':
        data.updatedAt = unquoteScalar(rest);
        break;
      default:
        break;
    }
  }

  return { data, body };
}
