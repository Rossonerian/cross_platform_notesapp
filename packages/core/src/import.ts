import { strFromU8, unzipSync } from 'fflate';
import { validate as uuidValidate } from 'uuid';
import type * as Y from 'yjs';
import { createNoteDoc, setDocMeta, setRolloverEntry } from './crdt';
import { parseFrontmatter } from './frontmatter';
import { dailyNoteId, isIsoDate, localDateString, newId } from './ids';
import type { NoteKind, VaultFile } from './types';

const CARRIED_PREFIX = '## Carried from ';
const CARRIED_END_MARKER = '<!-- pebble:end-carried -->\n\n';
const CARRIED_HEADER_RE = /(?:^|\n\n)## Carried from ([^\n]+)\n\n/g;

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
  const fallbackNow = new Date().toISOString();

  for (const file of files) {
    if (!file.path.toLowerCase().endsWith('.md')) {
      continue;
    }

    const { data, body: afterFm } = parseFrontmatter(file.content);

    const segments = file.path.split('/');
    const fileName = segments[segments.length - 1] ?? '';
    const folderKind = detectFolderKind(segments.slice(0, -1));
    const stem = fileName.replace(/\.md$/i, '');
    const fileDate = isIsoDate(stem) ? stem : undefined;

    const kind: NoteKind =
      data.kind ?? folderKind ?? (fileDate !== undefined ? 'daily' : 'note');

    let dailyDate: string | undefined;
    if (kind === 'daily') {
      if (typeof data.dailyDate === 'string' && isIsoDate(data.dailyDate)) {
        dailyDate = data.dailyDate;
      } else if (fileDate !== undefined) {
        dailyDate = fileDate;
      } else {
        dailyDate = localDateString(new Date());
      }
    }

    const id =
      kind === 'daily' && dailyDate !== undefined
        ? dailyNoteId(vaultId, dailyDate)
        : typeof data.id === 'string' && uuidValidate(data.id)
          ? data.id
          : newId();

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
    if (rawPath.endsWith('/')) continue;
    if (rawPath.startsWith('/')) continue;
    if (rawPath.includes('..')) continue;
    if (rawPath.startsWith('__MACOSX/') || rawPath.includes('/__MACOSX/')) continue;
    if (!rawPath.toLowerCase().endsWith('.md')) continue;

    files.push({
      path: rawPath,
      content: strFromU8(contentBytes),
    });
  }

  return files;
}
