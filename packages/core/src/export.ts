import { strToU8, zipSync } from 'fflate';
import type * as Y from 'yjs';
import { deriveNoteMeta, getBody, getDocMeta, getRollover } from './crdt';
import { serializeFrontmatter } from './frontmatter';
import type { VaultFile } from './types';

const CARRIED_END_MARKER = '<!-- pebble:end-carried -->\n\n';
const MAX_SLUG_LENGTH = 60;

/** Convert a note title into a safe, lowercase ASCII slug (max 60 chars). */
function slugifyTitle(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-+$/g, '');

  return slug.length > 0 ? slug : 'untitled';
}

function compareString(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deduplicatePath(folder: string, baseName: string, usedPaths: Set<string>): string {
  const candidate = `${folder}/${baseName}.md`;
  if (!usedPaths.has(candidate)) {
    return candidate;
  }
  let suffix = 2;
  while (usedPaths.has(`${folder}/${baseName}-${suffix}.md`)) {
    suffix++;
  }
  return `${folder}/${baseName}-${suffix}.md`;
}

/**
 * Export all non-deleted note Y.Docs in a vault to Markdown files with YAML frontmatter.
 * Duplicate note/card slugs within a folder are deterministically deduplicated by `(createdAt, id)`.
 */
export function exportVault(docs: Array<{ id: string; doc: Y.Doc }>): VaultFile[] {
  const active = docs
    .map((entry) => ({
      id: entry.id,
      doc: entry.doc,
      docMeta: getDocMeta(entry.doc),
    }))
    .filter((entry) => entry.docMeta.deletedAt === null);

  active.sort((a, b) => {
    const createdCmp = compareString(a.docMeta.createdAt, b.docMeta.createdAt);
    return createdCmp !== 0 ? createdCmp : compareString(a.id, b.id);
  });

  const usedPaths = new Set<string>();
  const files: VaultFile[] = [];

  for (const { id, doc, docMeta } of active) {
    const noteMeta = deriveNoteMeta(doc, id);
    let path: string;

    if (docMeta.kind === 'daily') {
      const dailyDate = docMeta.dailyDate ?? docMeta.createdAt.slice(0, 10);
      const year = dailyDate.slice(0, 4);
      path = deduplicatePath(`daily/${year}`, dailyDate, usedPaths);
    } else {
      const folder = docMeta.kind === 'card' ? 'cards' : 'notes';
      const baseSlug = slugifyTitle(noteMeta.title);
      path = deduplicatePath(folder, baseSlug, usedPaths);
    }

    usedPaths.add(path);

    const frontmatter = serializeFrontmatter({
      id,
      kind: docMeta.kind,
      ...(docMeta.dailyDate !== undefined ? { dailyDate: docMeta.dailyDate } : {}),
      tags: noteMeta.tags,
      pinned: docMeta.pinned,
      archived: docMeta.archived,
      ...(docMeta.accentColor !== undefined ? { accentColor: docMeta.accentColor } : {}),
      createdAt: docMeta.createdAt,
      updatedAt: docMeta.updatedAt,
    });

    const carried = getRollover(doc);
    let carriedSection = '';
    if (carried.length > 0) {
      for (const block of carried) {
        carriedSection += `## Carried from ${block.sourceDate}\n\n${block.markdown}\n\n`;
      }
      carriedSection += CARRIED_END_MARKER;
    }

    const body = getBody(doc);
    files.push({
      path,
      content: `${frontmatter}${carriedSection}${body}`,
    });
  }

  return files;
}

/** Package exported vault Markdown files into a compressed zip archive. */
export function zipVault(files: VaultFile[]): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) {
    entries[file.path] = strToU8(file.content);
  }
  return zipSync(entries);
}
