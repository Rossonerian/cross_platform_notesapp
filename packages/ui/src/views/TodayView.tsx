import { extractTasks, getRollover, localDateString } from '@pebble/core';
import { useCallback, useEffect, useState } from 'react';
import * as Y from 'yjs';
import { BacklinksDrawer } from '../components/BacklinksDrawer';
import { Icon } from '../components/Icon';
import { NoteEditor } from '../editor/NoteEditor';
import { useVault, useVaultIndex } from '../vault/context';

export interface TodayViewProps {
  onOpenNote: (id: string) => void;
  onSelectTag?: (tag: string) => void;
}

interface RolloverEntry {
  sourceDate: string;
  markdown: string;
}

function formatDisplayDate(isoDate: string): string {
  const parts = isoDate.split('-').map(Number);
  const year = parts[0];
  const month = parts[1];
  const day = parts[2];
  if (year === undefined || month === undefined || day === undefined) {
    return isoDate;
  }
  const date = new Date(year, month - 1, day);
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function msUntilNextMidnight(): number {
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1, 0);
  return Math.max(1000, next.getTime() - now.getTime());
}

export function TodayView({ onOpenNote, onSelectTag }: TodayViewProps) {
  const vault = useVault();
  const index = useVaultIndex();

  const [todayDate, setTodayDate] = useState<string>(() => localDateString(new Date()));
  const [todayDoc, setTodayDoc] = useState<Y.Doc | null>(null);
  const [rolloverEntries, setRolloverEntries] = useState<RolloverEntry[]>([]);

  const todayId = vault.getTodayNoteId();
  const todayMeta = index[todayId];

  const syncTodayDoc = useCallback(async () => {
    const currentDate = vault.getTodayDate();
    setTodayDate(currentDate);
    await vault.runRolloverForToday();
    const doc = await vault.openNote(vault.getTodayNoteId());
    setTodayDoc(doc);
    setRolloverEntries(getRollover(doc));
  }, [vault]);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      const currentDate = vault.getTodayDate();
      await vault.runRolloverForToday();
      const doc = await vault.openNote(vault.getTodayNoteId());
      if (cancelled) return;
      setTodayDate(currentDate);
      setTodayDoc(doc);
      setRolloverEntries(getRollover(doc));
    };

    void load();

    return () => {
      cancelled = true;
    };
  }, [vault]);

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
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void syncTodayDoc();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    let midnightTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleMidnight = () => {
      midnightTimer = setTimeout(() => {
        void syncTodayDoc().finally(() => {
          scheduleMidnight();
        });
      }, msUntilNextMidnight());
    };
    scheduleMidnight();

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (midnightTimer !== null) {
        clearTimeout(midnightTimer);
      }
    };
  }, [syncTodayDoc]);

  const handleOpenLink = useCallback(
    (target: string) => {
      void vault.openOrCreateByTitle(target).then((id) => {
        onOpenNote(id);
      });
    },
    [vault, onOpenNote],
  );

  const tags = todayMeta?.tags ?? [];

  return (
    <section className="view-container" aria-label="Today stream">
      <header className="view-header">
        <div>
          <h1 className="view-title">{formatDisplayDate(todayDate)}</h1>
          <p className="view-subtitle">{todayDate}</p>
        </div>
        <div className="view-toolbar">
          <span className="badge">
            <Icon name="today" size={14} />
            <span>Daily Note</span>
          </span>
          <button
            type="button"
            className="btn"
            onClick={() => void syncTodayDoc()}
          >
            <Icon name="check" size={16} />
            <span>Check Rollover</span>
          </button>
        </div>
      </header>

      {tags.length > 0 && (
        <div className="board-filters" aria-label="Today tags">
          {tags.map((tag) => (
            <button
              key={tag}
              type="button"
              className="chip"
              onClick={() => onSelectTag?.(tag)}
            >
              #{tag}
            </button>
          ))}
        </div>
      )}

      {rolloverEntries.length > 0 && (
        <div className="rollover-section">
          {rolloverEntries.map((entry) => {
            const tasks = extractTasks(entry.markdown);
            return (
              <details key={entry.sourceDate} open className="card">
                <summary className="rollover-summary">
                  <span>{`Carried from ${entry.sourceDate}`}</span>
                  <span className="badge">{tasks.length}</span>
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
                          onChange={() =>
                            void vault.toggleCarried(todayDate, entry.sourceDate, task.line)
                          }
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

      {todayDoc ? (
        <NoteEditor
          doc={todayDoc}
          ariaLabel={`Today note for ${todayDate}`}
          onOpenLink={handleOpenLink}
          onClickTag={onSelectTag}
        />
      ) : (
        <div className="editor-surface">
          <div className="editor-body">Loading today&apos;s note...</div>
        </div>
      )}

      <BacklinksDrawer
        noteId={todayId}
        noteTitle={todayMeta?.title || todayDate}
        index={index}
        onOpenNote={onOpenNote}
      />
    </section>
  );
}
