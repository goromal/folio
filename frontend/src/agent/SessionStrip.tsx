import { useState } from 'react';
import type { AgentSession } from '../api/client';
import styles from './AgentPanel.module.css';

export function sessionLabel(s: AgentSession): string {
  return s.title || `${s.agent} · ${s.name.split('--').pop()}`;
}

export function SessionStrip({ agents, sessions, current, busy, onNew, onOpen, onRename, onEnd }: {
  agents: string[];
  sessions: AgentSession[];
  current: string | null;
  busy: boolean;
  onNew: (agent: string) => void;
  onOpen: (name: string) => void;
  onRename: (name: string, title: string) => void;
  onEnd: (session: AgentSession) => void;
}) {
  // Renaming happens in place: Electron has no window.prompt.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  return (
    <div className={styles.strip}>
      {agents.map((agent) => (
        <button key={agent} type="button" className={styles.new} disabled={busy}
          title={`Start a new ${agent} session`} onClick={() => onNew(agent)}>
          + {agent}
        </button>
      ))}
      <ul className={styles.sessions} aria-label="Agent sessions">
        {sessions.map((s) => {
          const label = sessionLabel(s);
          if (editing === s.name) {
            return (
              <li key={s.name}>
                <form className={styles.rename} onSubmit={(e) => {
                  e.preventDefault();
                  setEditing(null);
                  if (draft.trim() !== s.title) onRename(s.name, draft.trim());
                }}>
                  <input aria-label="Session label" placeholder="Label" maxLength={80} autoFocus
                    value={draft} onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Escape') setEditing(null); }} />
                  <button type="submit">Save</button>
                </form>
              </li>
            );
          }
          return (
            <li key={s.name} className={s.name === current ? styles.current : undefined}>
              <button type="button" className={styles.open} title={label}
                aria-current={s.name === current ? 'true' : undefined} onClick={() => onOpen(s.name)}>
                {label}
              </button>
              <button type="button" className={styles.icon} aria-label={`Rename ${label}`}
                onClick={() => { setDraft(s.title); setEditing(s.name); }}>✎</button>
              <button type="button" className={styles.icon} aria-label={`End ${label}`} disabled={busy}
                onClick={() => onEnd(s)}>✕</button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
