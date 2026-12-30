import { useCallback, useEffect, useRef, useState } from 'react';
import { agentApi, AgentError, type AgentSession } from '../api/client';
import { useLiveRefresh } from '../api/useLiveRefresh';
import { AgentComposer, AgentSecret, AgentTerminal } from './shared';
import { EndSessionDialog } from './EndSessionDialog';
import { SessionStrip, sessionLabel } from './SessionStrip';
import type { AgentSeed } from './passageSeed';
import styles from './AgentPanel.module.css';

const STORAGE_KEY = 'folio.agentSession';

// localStorage can throw (private mode, locked-down webview); never let that
// break the auth flow — treat storage as a best-effort convenience.
function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}
function writeStored(value: string): void {
  try {
    localStorage.setItem(STORAGE_KEY, value);
  } catch {
    /* non-fatal */
  }
}
function clearStored(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* non-fatal */
  }
}

type Phase = 'loading' | 'login' | 'ready';
const REFRESH_MS = 15_000;

export function AgentPanel({ active, hidden, seed, onSeedDone }: {
  active: boolean;
  hidden?: boolean;
  /** Set while the user is starting a session about something, e.g. a passage. */
  seed?: AgentSeed | null;
  onSeedDone?: () => void;
}) {
  const [phase, setPhase] = useState<Phase>('loading');
  const [agents, setAgents] = useState<string[]>([]);
  const [csrf, setCsrf] = useState('');
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const [session, setSession] = useState<string | null>(null);
  const showTerminal = phase === 'ready' && session != null && !seed;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [ending, setEnding] = useState<AgentSession | null>(null);
  const initialized = useRef(false);
  const panelRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const keysRef = useRef<HTMLDivElement>(null);
  const passwordRef = useRef<ReturnType<typeof AgentSecret.mask> | null>(null);

  // Key bar and touch gestures for the same-origin ttyd terminal.
  useEffect(() => {
    if (!showTerminal || !frameRef.current || !keysRef.current) return;
    const terminal = AgentTerminal.mount(frameRef.current, { className: styles.keys });
    keysRef.current.append(terminal.nav);
    return () => {
      terminal.cleanup();
      terminal.nav.remove();
    };
  }, [showTerminal, session]);

  useEffect(() => {
    if (phase !== 'ready' || hidden || !panelRef.current) return;
    return AgentTerminal.keepAboveKeyboard(panelRef.current);
  }, [phase, hidden]);

  // Native composer: typed text is posted to the backend, which pastes it into
  // the tmux pane via agent-send.
  useEffect(() => {
    const host = composerRef.current;
    if (!showTerminal || !session || !host) return;
    const composer = AgentComposer.mount(host, {
      draftKey: `folio-agent-draft:${session}`,
      send: (text) => agentApi.send(session, text, csrf),
    });
    return () => composer.form.remove();
  }, [showTerminal, session, csrf]);

  const select = useCallback((name: string | null) => {
    setSession(name);
    if (name) writeStored(name);
    else clearStored();
  }, []);

  // Bumped by every list request and by every local change, so a response that
  // was already on its way cannot undo a session just started or ended.
  const listVersion = useRef(0);
  const refresh = useCallback(async () => {
    const version = ++listVersion.current;
    let live: AgentSession[];
    try {
      live = await agentApi.listSessions();
    } catch {
      return null; // keep what is on screen; the next refresh tries again
    }
    if (version !== listVersion.current) return null;
    setSessions(live);
    return live;
  }, []);

  const enterAuthed = useCallback(async (nextCsrf: string, nextAgents: string[]) => {
    setCsrf(nextCsrf);
    setAgents(nextAgents);
    const stored = readStored();
    const live = (await refresh()) ?? [];
    select((live.find((s) => s.name === stored) ?? live[0])?.name ?? null);
    setPhase('ready');
  }, [refresh, select]);

  // Sessions also start and end elsewhere (another device, the agent exiting).
  // Folio announces the ones it starts or ends; the timer catches the rest.
  const update = useCallback(async () => {
    if (phase !== 'ready' || !active) return;
    const live = await refresh();
    if (live && session && !live.some((s) => s.name === session)) select(null);
  }, [phase, active, session, refresh, select]);
  useEffect(() => {
    const timer = window.setInterval(() => void update(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [update]);
  useLiveRefresh(() => void update());

  // Initialize once the panel first becomes active.
  useEffect(() => {
    if (!active || initialized.current) return;
    initialized.current = true;
    let cancelled = false;
    (async () => {
      try {
        const authed = await agentApi.authCheck();
        if (cancelled) return;
        if (!authed) {
          setPhase('login');
          return;
        }
        const cfg = await agentApi.config();
        if (cancelled) return;
        await enterAuthed(cfg.csrf, cfg.agents);
      } catch {
        if (!cancelled) setPhase('login');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, enterAuthed]);

  const onLogin = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const cfg = await agentApi.login(passwordRef.current?.secret ?? '');
      await enterAuthed(cfg.csrf, cfg.agents);
    } catch (err) {
      const kind = err instanceof AgentError ? err.kind : 'error';
      setError(
        kind === 'unauthorized'
          ? 'Invalid password'
          : kind === 'locked'
            ? 'Folio is read-only right now (another machine holds the lease).'
            : kind === 'network'
              ? "Can't reach the companion service."
              : 'Login failed — please try again.',
      );
    } finally {
      setBusy(false);
    }
  };

  const onStart = async (agent: string) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const { name } = await agentApi.spawn(agent, csrf, seed ?? undefined);
      listVersion.current += 1;
      setSessions((cur) => [
        { name, agent, created: Math.floor(Date.now() / 1000), attached: 0, title: seed?.title ?? '' },
        ...cur.filter((s) => s.name !== name),
      ]);
      select(name);
      onSeedDone?.();
    } catch {
      setError('Could not start session');
    } finally {
      setBusy(false);
    }
  };

  const onOpen = (name: string) => {
    setError('');
    onSeedDone?.();
    select(name);
  };

  const onRename = async (name: string, title: string) => {
    setError('');
    try {
      const saved = await agentApi.rename(name, title, csrf);
      listVersion.current += 1;
      setSessions((cur) => cur.map((s) => (s.name === name ? { ...s, title: saved.title } : s)));
    } catch {
      setError('Could not rename session');
    }
  };

  const onEnd = async (target: AgentSession) => {
    setEnding(null);
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await agentApi.kill(target.name, csrf);
      listVersion.current += 1;
      setSessions((cur) => cur.filter((s) => s.name !== target.name));
      if (target.name === session) select(null);
    } catch {
      setError('Could not close session. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section ref={panelRef} className={styles.panel} hidden={hidden} aria-label="Agent companion">
      {phase === 'loading' && <p className={styles.msg}>Loading…</p>}

      {phase === 'login' && (
        // Not a <form>: submitting one makes iOS Safari offer to save the password.
        <div className={styles.center}>
          <label className={styles.field}>
            Companion password
            <input
              ref={(input) => {
                if (input && passwordRef.current !== input) passwordRef.current = AgentSecret.mask(input);
              }}
              onKeyDown={(e) => { if (e.key === 'Enter') void onLogin(); }}
            />
          </label>
          <button type="button" disabled={busy} onClick={onLogin}>Unlock</button>
          {error && <p className={styles.error}>{error}</p>}
        </div>
      )}

      {phase === 'ready' && sessions.length > 0 && (
        <SessionStrip
          // While a seeded start is pending, the choice below is the only way to start one.
          agents={seed ? [] : agents} sessions={sessions} current={seed ? null : session} busy={busy}
          onNew={onStart} onOpen={onOpen} onRename={onRename} onEnd={setEnding}
        />
      )}
      {ending && (
        <EndSessionDialog label={sessionLabel(ending)} onCancel={() => setEnding(null)}
          onConfirm={() => void onEnd(ending)} />
      )}

      {phase === 'ready' && !showTerminal && (
        <div className={styles.center}>
          {seed ? (
            <p className={styles.msg}>Start a session about “{seed.title}”</p>
          ) : (
            <p className={styles.msg}>
              {sessions.length ? 'Pick a session above, or start a new one' : 'Start an agent session'}
            </p>
          )}
          {(seed || sessions.length === 0) && (
            <div className={styles.agents}>
              {agents.map((agent) => (
                <button key={agent} type="button" disabled={busy} onClick={() => onStart(agent)}>
                  {agent}
                </button>
              ))}
              {seed && <button type="button" onClick={onSeedDone}>Cancel</button>}
            </div>
          )}
          {error && <p className={styles.error}>{error}</p>}
        </div>
      )}

      {showTerminal && (
        <div className={styles.session}>
          {error && <p className={styles.error}>{error}</p>}
          <iframe
            key={session}
            ref={frameRef}
            className={styles.frame}
            title="Agent terminal"
            src={`/folio/agent/terminal/?arg=${encodeURIComponent(session)}`}
          />
          <div ref={composerRef} className={styles.composer} />
          <div ref={keysRef} className={styles.keysHost} />
        </div>
      )}
    </section>
  );
}
