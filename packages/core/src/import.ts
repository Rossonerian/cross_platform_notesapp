import { strFromU8, unzipSync } from 'fflate';
import { validate as uuidValidate } from 'uuid';
import type * as Y from 'yjs';
import { createNoteDoc, setDocMeta, setRolloverEntry } from './crdt';
import { parseFrontmatter } from './frontmatter';
import { dailyNoteId, isIsoDate, newId } from './ids';
import type { NoteKind, VaultFile } from './types';

const CARRIED_PREFIX = '## Carried from ';
const CARRIED_END_MARKER = '<!-- pebble:end-carried -->\n\n';
const CARRIED_HEADER_RE = /(?:^|\n\n)## Carried from ([^\n]+)\n\n/g;
const DAILY_STEM_SUFFIX_RE = /^(\d{4}-\d{2}-\d{2})(?:-\d+)?$/;

function extractFileDate(stem: string): string | undefined {
  const match = DAILY_STEM_SUFFIX_RE.exec(stem);
  const candidate = match?.[1];
  return candidate !== undefined && isIsoDate(candidate) ? candidate : undefined;
}

/** Detect note kind from the last matching folder segment (`daily`, `notes`, `cards`). */
function detectFolderKind(folderSegments: string[]): NoteKind | undefined {
  for (let i = folderSegments.length - 1; i >= 0; i--) {
    const seg = (folderSegments[i] ?? '').toLowerCase();
    if (seg === 'daily') return 'daily';
    if (seg === 'notes') return 'note';
    if (seg === 'cards') return 'card';
  }
  return undefined;
}

/**
 * Split leading `## Carried from <date>` blocks up to `<!-- pebble:end-carried -->\n\n`
 * from the note body. Only parses carried blocks when the text starts with `## Carried from `
 * and the end marker is present; otherwise treats all text as body.
 */
function splitCarriedAndBody(text: string): {
  carried: Array<{ sourceDate: string; markdown: string }>;
  body: string;
} {
  if (!text.startsWith(CARRIED_PREFIX)) {
    return { carried: [], body: text };
  }

  const markerIdx = text.indexOf(CARRIED_END_MARKER);
  if (markerIdx === -1) {
    return { carried: [], body: text };
  }

  const carriedRegion = text.slice(0, markerIdx);
  const body = text.slice(markerIdx + CARRIED_END_MARKER.length);
  const carried: Array<{ sourceDate: string; markdown: string }> = [];

  CARRIED_HEADER_RE.lastIndex = 0;
  const headers: Array<{ sourceDate: string; contentStart: number; matchStart: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = CARRIED_HEADER_RE.exec(carriedRegion)) !== null) {
    const sourceDate = (match[1] ?? '').trim();
    headers.push({
      sourceDate,
      contentStart: match.index + match[0].length,
      matchStart: match.index,
    });
  }

  for (let i = 0; i < headers.length; i++) {
    const current = headers[i];
    if (!current) continue;
    const next = headers[i + 1];
    const rawEnd = next ? next.matchStart : carriedRegion.length - 2;
    const markdown =
      rawEnd >= current.contentStart ? carriedRegion.slice(current.contentStart, rawEnd) : '';
    if (isIsoDate(current.sourceDate)) {
      carried.push({ sourceDate: current.sourceDate, markdown });
    }
  }

  return { carried, body };
}

/**
 * Import Markdown vault files into Pebble note Y.Docs.
 * Non-`.md` files are ignored. Daily note IDs are always deterministically derived from `vaultId` and `dailyDate`.
 */
export function importVault(
  files: VaultFile[],
  vaultId: string,
): Array<{ id: string; doc: Y.Doc }> {
  const result: Array<{ id: string; doc: Y.Doc }> = [];
  const seenIds = new Set<string>();
  const fallbackNow = new Date().toISOString();

  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.md')) {
      continue;
    }

    const normalizedContent = file.content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const { data, body: afterFm } = parseFrontmatter(normalizedContent);

    const segments = file.path.split('/');
    const fileName = segments[segments.length - 1] ?? '';
    const folderKind = detectFolderKind(segments.slice(0, -1));
    const stem = fileName.replace(/\.md$/i, '');
    const fileDate = extractFileDate(stem);

    const fmDailyDate =
      typeof data.dailyDate === 'string' && isIsoDate(data.dailyDate)
        ? data.dailyDate
        : undefined;
    const resolvedDailyDate = fmDailyDate ?? fileDate;

    let kind: NoteKind;
    if (data.kind === 'daily') {
      kind = resolvedDailyDate !== undefined ? 'daily' : 'note';
    } else if (data.kind !== undefined) {
      kind = data.kind;
    } else if (folderKind === 'daily') {
      kind = resolvedDailyDate !== undefined ? 'daily' : 'note';
    } else if (folderKind !== undefined) {
      kind = folderKind;
    } else {
      kind = fileDate !== undefined ? 'daily' : 'note';
    }

    const dailyDate = kind === 'daily' ? resolvedDailyDate : undefined;

    let id: string;
    if (kind === 'daily' && dailyDate !== undefined) {
      id = dailyNoteId(vaultId, dailyDate);
    } else if (
      typeof data.id === 'string' &&
      uuidValidate(data.id) &&
      !seenIds.has(data.id)
    ) {
      id = data.id;
    } else {
      id = newId();
    }
    seenIds.add(id);

    const createdAt =
      typeof data.createdAt === 'string' && data.createdAt.length > 0
        ? data.createdAt
        : fallbackNow;
    const updatedAt =
      typeof data.updatedAt === 'string' && data.updatedAt.length > 0
        ? data.updatedAt
        : fallbackNow;

    const { carried, body } = splitCarriedAndBody(afterFm);

    const doc = createNoteDoc({
      kind,
      createdAt,
      ...(dailyDate !== undefined ? { dailyDate } : {}),
      ...(data.accentColor !== undefined ? { accentColor: data.accentColor } : {}),
    });

    if (body.length > 0) {
      doc.transact(() => {
        doc.getText('body').insert(0, body);
      });
    }

    setDocMeta(doc, {
      pinned: data.pinned ?? false,
      archived: data.archived ?? false,
      updatedAt,
      fmTags: data.tags ?? [],
    });

    for (const entry of carried) {
      setRolloverEntry(doc, entry.sourceDate, entry.markdown);
    }

    result.push({ id, doc });
  }

  return result;
}

const MAX_ZIP_ENTRIES = 5_000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;

function isAcceptedVaultZipPath(rawPath: string): boolean {
  if (rawPath.endsWith('/') || rawPath.endsWith('\\')) return false;
  if (rawPath.startsWith('/') || rawPath.startsWith('\\')) return false;
  const segments = rawPath.split(/[/\\]/);
  if (segments.some((seg) => seg === '..')) return false;
  if (segments.includes('__MACOSX')) return false;
  if (!rawPath.toLowerCase().endsWith('.md')) return false;
  return true;
}

/**
 * Extract Markdown files from a zip archive while filtering out directories,
 * non-`.md` files, `__MACOSX/` metadata, and path-traversal entries.
 */
export function unzipVault(bytes: Uint8Array): VaultFile[] {
  let entryCount = 0;
  let declaredBytes = 0;

  const entries = unzipSync(bytes, {
    filter(file) {
      entryCount += 1;
      if (entryCount > MAX_ZIP_ENTRIES) {
        throw new Error(`Zip archive exceeds maximum entry count (${MAX_ZIP_ENTRIES})`);
      }
      if (!isAcceptedVaultZipPath(file.name)) {
        return false;
      }
      declaredBytes += file.originalSize;
      if (declaredBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
        throw new Error(
          `Zip archive exceeds maximum uncompressed size (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes)`,
        );
      }
      return true;
    },
  });

  let totalBytes = 0;
  const files: VaultFile[] = [];

  for (const [rawPath, contentBytes] of Object.entries(entries)) {
    totalBytes += contentBytes.byteLength;
    if (totalBytes > MAX_ZIP_UNCOMPRESSED_BYTES) {
      throw new Error(
        `Zip archive exceeds maximum uncompressed size (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes)`,
      );
    }

    files.push({
      path: rawPath,
      content: strFromU8(contentBytes),
    });
  }

  return files;
}

const DAILY_TASK_LINE_RE = /^([-*+])\s+\[(?: |x|X)\](?:\s+(.*))?$/;

function canonicalDailyLine(trimmedLine: string): string {
  const taskMatch = DAILY_TASK_LINE_RE.exec(trimmedLine);
  if (taskMatch) {
    const bullet = taskMatch[1] ?? '-';
    const rest = taskMatch[2];
    return rest !== undefined && rest.length > 0 ? `${bullet} [ ] ${rest}` : `${bullet} [ ]`;
  }
  return trimmedLine;
}

/**
 * Merge an incoming daily note body into the local daily note body without
 * removing or modifying local text, appending only missing lines in incoming order.
 */
export function mergeDailyBody(localBody: string, incomingBody: string): string {
  const localLines = localBody.split('\n');
  const localCounts = new Map<string, number>();

  for (const line of localLines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const key = canonicalDailyLine(trimmed);
    localCounts.set(key, (localCounts.get(key) ?? 0) + 1);
  }

  const incomingLines = incomingBody.replace(/\r\n/g, '\n').split('\n');
  const missing: string[] = [];
  let pendingBlank = false;

  for (const line of incomingLines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (missing.length > 0) {
        pendingBlank = true;
      }
      continue;
    }

    const key = canonicalDailyLine(trimmed);
    const remaining = localCounts.get(key) ?? 0;
    if (remaining > 0) {
      localCounts.set(key, remaining - 1);
      continue;
    }

    if (pendingBlank) {
      missing.push('');
      pendingBlank = false;
    }
    missing.push(line);
  }

  if (missing.length === 0) {
    return localBody;
  }

  const addition = missing.join('\n');
  if (localBody.length === 0) {
    return addition;
  }
  if (localBody.trim().length === 0) {
    return localBody.endsWith('\n') ? `${localBody}\n${addition}` : `${localBody}\n\n${addition}`;
  }
  return `${localBody.replace(/\n+$/, '')}\n\n${addition}`;
}
