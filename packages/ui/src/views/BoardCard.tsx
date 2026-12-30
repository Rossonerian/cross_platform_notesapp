import type { NoteMeta } from '@pebble/core';
import { resolveNoteColor } from '@pebble/themes';
import { memo, type CSSProperties } from 'react';
import { ActionMenu } from '../components/ActionMenu';

export interface BoardCardProps {
  meta: NoteMeta;
  isLead: boolean;
  isPhone: boolean;
  columns: number;
  onOpenNote: (id: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  onToggleArchive: (id: string, archived: boolean) => void;
  onSelectColor: (id: string, color: string | null) => void;
  onDelete: (meta: NoteMeta) => void;
  onRestoreDeleted: (id: string) => void;
}

/** Core cuts excerpts at this length, so a full-length one was cut mid-sentence. */
const EXCERPT_MAX = 200;

/** The card lists its tags below, so tags are cut from the preview, except inside a sentence. */
export function formatCardExcerpt(rawExcerpt: string, tags: readonly string[]): string {
  const excerpt =
    rawExcerpt.length >= EXCERPT_MAX ? rawExcerpt.replace(/\s+\S*$/, '') + '…' : rawExcerpt;
  if (tags.length === 0) return excerpt.trim();
  const tagSet = new Set(tags.map((t) => t.toLowerCase()));
  return excerpt
    .replace(/(^|\s)#([\p{L}\p{N}_-]+(?:\/[\p{L}\p{N}_-]+)*)/gu, (full: string, lead: string, name: string, offset: number) => {
      if (!tagSet.has(name.toLowerCase())) return full;
      const inSentence = /^(?:[.,;:!?)]| \p{Ll})/u.test(excerpt.slice(offset + full.length));
      return inSentence ? `${lead}${name}` : lead;
    })
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Memoized note sheet card rendered inside the virtualized Board grid.
 */
export const BoardCard = memo(function BoardCard({
  meta,
  isLead,
  isPhone,
  columns,
  onOpenNote,
  onTogglePin,
  onToggleArchive,
  onSelectColor,
  onDelete,
  onRestoreDeleted,
}: BoardCardProps) {
  const displayTitle = meta.title.trim().length > 0 ? meta.title : 'Untitled';
  const displayExcerpt = formatCardExcerpt(meta.excerpt, meta.tags);
  const resolvedColor =
    meta.accentColor !== undefined ? resolveNoteColor(meta.accentColor) : undefined;

  const statusLabels: string[] = [];
  if (meta.pinned && !isLead) statusLabels.push('Pinned');
  if (meta.archived) statusLabels.push('Archived');
  if (meta.deletedAt !== null) statusLabels.push('Deleted');

  const cardStyle: CSSProperties = {
    gridColumn: isLead && columns >= 2 ? 'span 2' : undefined,
    alignSelf: 'start',
    minHeight: 0,
    justifyContent: 'flex-start',
    ...(resolvedColor !== undefined
      ? {
          borderTopColor: resolvedColor,
          borderTopWidth: '4px',
          borderTopStyle: 'solid',
        }
      : {}),
  };

  const titleStyle: CSSProperties | undefined = isLead
    ? {
        fontSize: isPhone ? '33px' : '44px',
        lineHeight: 1.15,
        fontWeight: 500,
      }
    : undefined;

  const excerptStyle: CSSProperties =
    isLead && !isPhone
      ? {
          fontSize: '17px',
          lineHeight: 1.58,
          display: 'block',
          columnCount: 2,
          columnGap: '32px',
          columnRule: '1px solid var(--border-subtle)',
          maxHeight: '11.2em',
          overflow: 'hidden',
        }
      : {
          WebkitLineClamp: isLead ? 6 : isPhone ? 2 : 7,
        };

  return (
    <article
      data-note-kind={meta.kind}
      className={
        resolvedColor !== undefined
          ? 'card board-card board-card-accent'
          : 'card board-card'
      }
      style={cardStyle}
    >
      <div className="board-card-header">
        <h2 className="board-card-title" style={titleStyle}>
          <button
            type="button"
            className="board-card-open"
            onClick={() => onOpenNote(meta.id)}
          >
            {displayTitle}
          </button>
        </h2>
        <div
          style={{
            position: 'relative',
            zIndex: 1,
            flexShrink: 0,
            marginTop: isLead ? '3px' : '-9px',
            marginRight: '-10px',
          }}
        >
          <ActionMenu
            title={displayTitle}
            pinned={meta.pinned}
            archived={meta.archived}
            accentColor={meta.accentColor}
            deleted={meta.deletedAt !== null}
            onTogglePin={() => onTogglePin(meta.id, !meta.pinned)}
            onToggleArchive={() => onToggleArchive(meta.id, !meta.archived)}
            onSelectColor={(color) => onSelectColor(meta.id, color)}
            onDelete={() => onDelete(meta)}
            onRestoreDeleted={() => onRestoreDeleted(meta.id)}
          />
        </div>
      </div>

      {displayExcerpt.length > 0 && (
        <p className="board-card-excerpt" style={excerptStyle}>
          {displayExcerpt}
        </p>
      )}

      {(statusLabels.length > 0 || meta.tags.length > 0) && (
        <div className="board-card-meta">
          {statusLabels.map((label) => (
            <span
              key={label}
              style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}
            >
              {label}
            </span>
          ))}
          {meta.tags.slice(0, 4).map((tag) => (
            <span
              key={tag}
              style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}
            >
              #{tag}
            </span>
          ))}
        </div>
      )}
    </article>
  );
});
