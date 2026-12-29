import { extractTasks, getRollover, localDateString } from '@pebble/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { BacklinksDrawer } from '../components/BacklinksDrawer';
import { NoteEditor } from '../editor/NoteEditor';
import { useUiStore } from '../state/uiStore';
import { useVault, useVaultIndex } from '../vault/context';

export interface TodayViewProps {
  onOpenNote: (id: string) => void;
  onSelectTag?: (tag: string) => void;
}

interface RolloverEntry {
  sourceDate: string;
  markdown: string;
}

function parseIsoDate(isoDate: string): Date | null {
  const parts = isoDate.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined || Number.isNaN(year) || Number.isNaN(month) || Number.isNaN(day)) {
    return null;
  }
  return new Date(year, month - 1, day);
}

function formatWeekday(isoDate: string): string {
  const date = parseIsoDate(isoDate);
  if (!date) return isoDate;
  return date.toLocaleDateString(undefined, { weekday: 'long' });
}

function formatFullDate(isoDate: string): string {
  const date = parseIsoDate(isoDate);
  if (!date) return isoDate;
  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function formatRolloverDate(isoDate: string): string {
  const date = parseIsoDate(isoDate);
  if (!date) return isoDate;
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
}

function useCompactViewport(): boolean {
  const [compact, setCompact] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(max-width: 600px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mq = window.matchMedia('(max-width: 600px)');
    setCompact(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setCompact(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return compact;
}

function msUntilNextMidnight(): number {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
  return Math.max(1000, next.getTime() - now.getTime());
}

export function TodayView({ onOpenNote, onSelectTag }: TodayViewProps) {
  const vault = useVault();
  const showToast = useUiStore((st) => st.showToast);
  const index = useVaultIndex();

  const [todayDate, setTodayDate] = useState<string>(() => localDateString(new Date()));
  const [todayDoc, setTodayDoc] = useState<Y.Doc | null>(null);
  const [rolloverEntries, setRolloverEntries] = useState<RolloverEntry[]>([]);
  const [loadError, setLoadError] = useState(false);
  const isCompact = useCompactViewport();

  const loadGenRef = useRef(0);
  const mountedRef = useRef(true);
  const hasDocRef = useRef(false);

  const todayId = vault.getTodayNoteId();
  const todayMeta = index[todayId];

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
    };
  }, []);

  const loadToday = useCallback(async () => {
    const gen = ++loadGenRef.current;
    if (!hasDocRef.current) {
      setLoadError(false);
    }
    try {
      const currentDate = vault.getTodayDate();
      await vault.runRolloverForToday();
      const doc = await vault.openNote(vault.getTodayNoteId());
      if (!mountedRef.current || gen !== loadGenRef.current) {
        return;
      }
      hasDocRef.current = true;
      setLoadError(false);
      setTodayDate(currentDate);
      setTodayDoc(doc);
      setRolloverEntries(getRollover(doc));
    } catch {
      if (!mountedRef.current || gen !== loadGenRef.current) {
        return;
      }
      if (hasDocRef.current) {
        showToast({ kind: 'error', text: "Could not refresh today's note." });
      } else {
        setLoadError(true);
      }
    }
  }, [vault, showToast]);

  useEffect(() => {
    void loadToday();
  }, [loadToday]);

  useEffect(() => {
    if (!todayDoc) return;
    const rolloverMap = todayDoc.getMap('rollover');
    const onRolloverChange = () => {
      setRolloverEntries(getRollover(todayDoc));
    };
    setRolloverEntries(getRollover(todayDoc));
    rolloverMap.observe(onRolloverChange);
    return () => {
      rolloverMap.unobserve(onRolloverChange);
    };
  }, [todayDoc]);

  useEffect(() => {
    let disposed = false;

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void loadToday();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    let midnightTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleMidnight = () => {
      midnightTimer = setTimeout(() => {
        void loadToday().finally(() => {
          if (!disposed) {
            scheduleMidnight();
          }
        });
      }, msUntilNextMidnight());
    };
    scheduleMidnight();

    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (midnightTimer !== null) {
        clearTimeout(midnightTimer);
      }
    };
  }, [loadToday]);

  const handleOpenLink = useCallback(
    (target: string) => {
      vault
        .openOrCreateByTitle(target)
        .then((id) => {
          onOpenNote(id);
        })
        .catch(() => {
          showToast({ kind: 'error', text: `Could not open ${target}.` });
        });
    },
    [vault, onOpenNote, showToast],
  );

  const tags = todayMeta?.tags ?? [];
  const sheetPadX = isCompact ? '20px' : '52px';

  return (
    <section
      className="view-container"
      aria-label="Today stream"
      style={{ maxWidth: '680px', marginInline: 'auto', gap: 0 }}
    >
      {rolloverEntries.length > 0 && (
        <div
          className="rollover-section"
          style={{
            width: 'calc(100% - 24px)',
            maxWidth: '632px',
            marginInline: 'auto',
            gap: 0,
          }}
        >
          {rolloverEntries.map((entry) => {
            const tasks = extractTasks(entry.markdown);
            return (
              <details
                key={entry.sourceDate}
                open
                className="card rollover-slip"
                data-source-date={entry.sourceDate}
                style={{
                  backgroundColor: 'var(--surface-card)',
                  border: '1px solid var(--border-subtle)',
                  borderBottom: 'none',
                  padding: '12px 20px',
                }}
              >
                <summary className="rollover-summary">
                  <span>{`From ${formatRolloverDate(entry.sourceDate)} (${tasks.length})`}</span>
                </summary>
                <ul className="rollover-list">
                  {tasks.map((task) => (
                    <li key={`${entry.sourceDate}:${task.line}`} className="rollover-item">
                      <label
                        className={
                          task.checked
                            ? 'rollover-label rollover-label-checked'
                            : 'rollover-label'
                        }
                        style={{ paddingLeft: `${task.indent * 8}px` }}
                      >
                        <input
                          type="checkbox"
                          checked={task.checked}
                          onChange={() => {
                            vault
                              .toggleCarried(todayDate, entry.sourceDate, task.line)
                              .catch(() => {
                                showToast({ kind: 'error', text: 'Could not save the task.' });
                              });
                          }}
                        />
                        <span>{task.text}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </details>
            );
          })}
        </div>
      )}

      <div
        className="today-sheet"
        style={{
          backgroundColor: 'var(--surface-card)',
          border: '1px solid var(--border-subtle)',
          borderTop: '4px solid var(--text-primary)',
        }}
      >
        <header
          className="view-header"
          style={{
            margin: `0 ${sheetPadX}`,
            padding: `${isCompact ? '20px' : '36px'} 0 16px`,
            borderBottom: '1px solid var(--border-subtle)',
            alignItems: 'baseline',
          }}
        >
          <h1
            className="view-title"
            style={{
              fontSize: isCompact ? '42px' : '50px',
              lineHeight: 1.1,
              fontWeight: 500,
              letterSpacing: '-0.02em',
            }}
          >
            {formatWeekday(todayDate)}
          </h1>
          <time dateTime={todayDate} className="view-subtitle">
            {formatFullDate(todayDate)}
          </time>
        </header>

        {tags.length > 0 && (
          <div
            className="board-filters"
            aria-label="Today tags"
            style={{ padding: `12px ${sheetPadX} 0` }}
          >
            {tags.map((tag) => (
              <button
                key={tag}
                type="button"
                className="chip"
                style={{
                  border: 'none',
                  background: 'transparent',
                  padding: '2px 0',
                  color: 'var(--text-secondary)',
                }}
                onClick={() => onSelectTag?.(tag)}
              >
                #{tag}
              </button>
            ))}
          </div>
        )}

        {todayDoc ? (
          <NoteEditor
            doc={todayDoc}
            ariaLabel={`Today note for ${todayDate}`}
            variant="today"
            embedded
            onOpenLink={handleOpenLink}
            onClickTag={onSelectTag}
          />
        ) : loadError ? (
          <div
            className="editor-surface"
            role="alert"
            style={{ border: 'none', padding: isCompact ? '20px' : '52px' }}
          >
            <div
              className="editor-body"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: '12px',
                alignItems: 'flex-start',
              }}
            >
              <p style={{ margin: 0 }}>Could not open today&apos;s note.</p>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void loadToday()}
              >
                Try again
              </button>
            </div>
          </div>
        ) : (
          <div className="editor-surface" style={{ border: 'none', padding: isCompact ? '20px' : '52px' }}>
            <div className="editor-body" role="status">Loading today&apos;s note...</div>
          </div>
        )}
      </div>

      <div style={{ marginTop: '12px', display: 'flex', justifyContent: 'flex-start' }}>
        <button
          type="button"
          className="btn btn-sm"
          style={{
            border: 'none',
            background: 'transparent',
            padding: '4px 0',
            color: 'var(--text-secondary)',
            fontWeight: 500,
          }}
          onClick={() => void loadToday()}
        >
          Look for unfinished tasks
        </button>
      </div>

      <div style={{ marginTop: '16px' }}>
        <BacklinksDrawer
          noteId={todayId}
          noteTitle={todayMeta?.title ?? ''}
          dailyDate={todayDate}
          index={index}
          onOpenNote={onOpenNote}
        />
      </div>
    </section>
  );
}
