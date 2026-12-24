import type { Task } from './types';

interface LineInfo {
  line: number;
  from: number;
  to: number;
  raw: string;
  inFence: boolean;
}

const FENCE_OPEN_RE = /^\s*(`{3,}|~{3,})/;
const TASK_RE = /^(\s*)[-*+] \[( |x|X)\] (.*)$/;
const H1_RE = /^#\s+(.+)$/;
const TAG_RE = /(^|[\s(])#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu;
const LINK_RE = /\[\[([^\]|#\n]+)(?:[|#][^\]\n]*)?\]\]/g;

function splitLinesWithOffsets(body: string): LineInfo[] {
  const result: LineInfo[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let offset = 0;
  const rawLines = body.split('\n');

  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i] ?? '';
    const from = offset;
    const to = from + raw.length;
    offset = to + 1;

    const trimmed = raw.trimEnd();
    if (fenceChar === null) {
      const openMatch = FENCE_OPEN_RE.exec(trimmed);
      if (openMatch && openMatch[1]) {
        const marker = openMatch[1];
        fenceChar = marker[0] ?? '`';
        fenceLen = marker.length;
        result.push({ line: i, from, to, raw, inFence: true });
        continue;
      }
      result.push({ line: i, from, to, raw, inFence: false });
    } else {
      const closeRe = new RegExp(`^\\s*${fenceChar}{${fenceLen},}\\s*$`);
      if (closeRe.test(trimmed)) {
        fenceChar = null;
        fenceLen = 0;
      }
      result.push({ line: i, from, to, raw, inFence: true });
    }
  }

  return result;
}

function stripInlineCode(line: string): string {
  let out = '';
  let i = 0;
  while (i < line.length) {
    if (line[i] === '`') {
      let tickCount = 0;
      while (i + tickCount < line.length && line[i + tickCount] === '`') {
        tickCount++;
      }
      const closer = '`'.repeat(tickCount);
      const closeIdx = line.indexOf(closer, i + tickCount);
      if (closeIdx !== -1) {
        out += ' ';
        i = closeIdx + tickCount;
        continue;
      }
      out += line.slice(i, i + tickCount);
      i += tickCount;
      continue;
    }
    out += line[i];
    i++;
  }
  return out;
}

function stripMarkdownMarkers(text: string): string {
  return text
    .replace(/^\s*[-*+]\s+\[(?: |x|X)\]\s+/, '')
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)/, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g, '$1')
    .trim();
}

function findTitleLineIndex(lines: LineInfo[]): { index: number; title: string } | null {
  for (const info of lines) {
    if (info.inFence) continue;
    const match = H1_RE.exec(info.raw.trimEnd());
    if (match && match[1]) {
      return { index: info.line, title: match[1].trim().slice(0, 120) };
    }
  }

  for (const info of lines) {
    if (info.inFence) continue;
    const stripped = stripMarkdownMarkers(info.raw);
    if (stripped.length > 0) {
      return { index: info.line, title: stripped.slice(0, 120) };
    }
  }

  return null;
}

export function extractTitle(body: string): string {
  const lines = splitLinesWithOffsets(body);
  const found = findTitleLineIndex(lines);
  return found ? found.title : '';
}

export function extractExcerpt(body: string, max = 200): string {
  const lines = splitLinesWithOffsets(body);
  const found = findTitleLineIndex(lines);
  const startIndex = found ? found.index + 1 : 0;

  const parts: string[] = [];
  for (let i = startIndex; i < lines.length; i++) {
    const info = lines[i];
    if (!info || info.inFence) continue;
    const stripped = stripMarkdownMarkers(info.raw).replace(/^\[![a-z]+\][+-]?\s*/i, '');
    if (stripped.length > 0) {
      parts.push(stripped);
    }
  }

  return parts.join(' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

export function extractTags(body: string): string[] {
  const lines = splitLinesWithOffsets(body);
  const tags = new Set<string>();

  for (const info of lines) {
    if (info.inFence) continue;
    const cleaned = stripInlineCode(info.raw);
    TAG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TAG_RE.exec(cleaned)) !== null) {
      const rawTag = match[2];
      if (!rawTag || /^\d+$/.test(rawTag)) continue;
      tags.add(rawTag.toLowerCase());
    }
  }

  return Array.from(tags).sort();
}

export function extractLinks(body: string): string[] {
  const lines = splitLinesWithOffsets(body);
  const seen = new Set<string>();
  const links: string[] = [];

  for (const info of lines) {
    if (info.inFence) continue;
    const cleaned = stripInlineCode(info.raw);
    LINK_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LINK_RE.exec(cleaned)) !== null) {
      const target = (match[1] ?? '').trim();
      if (target.length > 0 && !seen.has(target)) {
        seen.add(target);
        links.push(target);
      }
    }
  }

  return links;
}

function computeIndent(whitespace: string): number {
  let indent = 0;
  for (const ch of whitespace) {
    indent += ch === '\t' ? 4 : 1;
  }
  return indent;
}

export function extractTasks(body: string): Task[] {
  const lines = splitLinesWithOffsets(body);
  const tasks: Task[] = [];

  for (const info of lines) {
    if (info.inFence) continue;
    const lineForMatch = info.raw.endsWith('\r') ? info.raw.slice(0, -1) : info.raw;
    const match = TASK_RE.exec(lineForMatch);
    if (!match) continue;
    const leading = match[1] ?? '';
    const mark = match[2] ?? ' ';
    const text = match[3] ?? '';
    tasks.push({
      line: info.line,
      from: info.from,
      to: info.to,
      indent: computeIndent(leading),
      checked: mark === 'x' || mark === 'X',
      text,
      raw: info.raw,
    });
  }

  return tasks;
}

export function toggleTaskAt(body: string, line: number): string {
  const task = extractTasks(body).find((t) => t.line === line);
  if (!task) return body;

  const replacement = task.checked
    ? task.raw.replace(/\[(?:x|X)\]/, '[ ]')
    : task.raw.replace(/\[ \]/, '[x]');

  return body.slice(0, task.from) + replacement + body.slice(task.to);
}
