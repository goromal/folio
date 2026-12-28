import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { agentApi, AgentError, type AgentSession } from '../api/client';
import { installTerminalControls, keepAboveKeyboard, type Modifiers, type TerminalControls } from './terminalControls';
import { mountComposer } from './composer';
import { SessionStrip, sessionLabel } from './SessionStrip';
import type { AgentSeed } from './passageSeed';
import styles from './AgentPanel.module.css';

const STORAGE_KEY = 'folio.agentSession';

// Masked text field instead of type="password" so the browser never offers to
// save it; falls back to a real password field where the CSS mask is unsupported.
const SECRET_INPUT_PROPS = {
  type: typeof CSS?.supports === 'function' && CSS.supports('-webkit-text-security', 'disc') ? 'text' : 'password',
  autoComplete: 'off',
  autoCapitalize: 'off',
  autoCorrect: 'off',
  spellCheck: false,
  'data-1p-ignore': 'true',
  'data-lpignore': 'true',
  'data-bwignore': 'true',
  'data-form-type': 'other',
} as const;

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

// iOS zooms the whole page into a focused field whose text is under 16px, and
// xterm's hidden input is. The app's own fields are covered in tokens.css.
function zoomSafe(e: { currentTarget: HTMLIFrameElement }): void {
  const doc = e.currentTarget.contentDocument;
  if (!doc?.head) return;
  const style = doc.createElement('style');
  style.textContent = '.xterm-helper-textarea { font-size: 16px !important; }';
  doc.head.appendChild(style);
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
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const initialized = useRef(false);
  const panelRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const controlsRef = useRef<TerminalControls | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [modifiers, setModifiers] = useState<Modifiers>({ ctrl: false, shift: false });
  const [copyLabel, setCopyLabel] = useState('Copy');
  const [pasteLabel, setPasteLabel] = useState('Paste');
  const [openLabel, setOpenLabel] = useState('Open URL');

  // Same-origin ttyd controls and touch gestures, mirroring Agent UI.
  useEffect(() => {
    if (!showTerminal || !frameRef.current) return;
    const installed = installTerminalControls(frameRef.current, setSelecting, setModifiers);
    controlsRef.current = installed.controls;
    return () => {
      controlsRef.current = null;
      installed.cleanup();
    };
  }, [showTerminal, session]);

  useEffect(() => {
    if (phase !== 'ready' || hidden || !panelRef.current) return;
    return keepAboveKeyboard(panelRef.current);
  }, [phase, hidden]);

  // Native composer (port of flasks' shared agent_composer.js): typed text is
  // posted to the backend, which pastes it into the tmux pane via agent-send.
  useEffect(() => {
    const host = composerRef.current;
    if (!showTerminal || !session || !host) return;
    const composer = mountComposer(host, {
      draftKey: `folio-agent-draft:${session}`,
      send: (text) => agentApi.send(session, text, csrf),
    });
    return () => composer.form.remove();
  }, [showTerminal, session, csrf]);

  const flashResult = async (
    action: (() => Promise<string>) | undefined,
    setLabel: (label: string) => void,
    original: string,
  ) => {
    if (!action) return;
    setLabel(await action());
    window.setTimeout(() => setLabel(original), 1200);
  };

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
  useEffect(() => {
    if (phase !== 'ready' || !active) return;
    const update = async () => {
      const live = await refresh();
      if (live && session && !live.some((s) => s.name === session)) select(null);
    };
    const timer = window.setInterval(() => void update(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [phase, active, session, refresh, select]);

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

  const onLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const cfg = await agentApi.login(password);
      setPassword('');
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
    if (busy || !window.confirm(`End “${sessionLabel(target)}”? The conversation will be removed.`)) return;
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
        <form className={styles.center} onSubmit={onLogin}>
          <label className={styles.field}>
            Companion password
            <input
              {...SECRET_INPUT_PROPS} className={styles.secret} value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          <button type="submit" disabled={busy}>Unlock</button>
          {error && <p className={styles.error}>{error}</p>}
        </form>
      )}

      {phase === 'ready' && sessions.length > 0 && (
        <SessionStrip
          // While a seeded start is pending, the choice below is the only way to start one.
          agents={seed ? [] : agents} sessions={sessions} current={seed ? null : session} busy={busy}
          onNew={onStart} onOpen={onOpen} onRename={onRename} onEnd={onEnd}
        />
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
            onLoad={zoomSafe}
            className={styles.frame}
            title="Agent terminal"
            src={`/folio/agent/terminal/?arg=${encodeURIComponent(session)}`}
          />
          <div ref={composerRef} className={styles.composer} />
          <nav className={styles.keys} aria-label="Terminal keys">
            <button
              type="button" className={selecting ? styles.active : undefined}
              aria-pressed={selecting} title="Drag across terminal text to select it"
              onClick={() => controlsRef.current?.toggleSelection()}
            >
              {selecting ? 'Drag text' : 'Select'}
            </button>
            <button type="button" onClick={() => flashResult(
              controlsRef.current?.copy.bind(controlsRef.current), setCopyLabel, 'Copy',
            )}>{copyLabel}</button>
            <button
              type="button" title="Open the selected URL, or the latest URL in the terminal"
              onClick={() => {
                const result = controlsRef.current ? controlsRef.current.openUrl() : 'Not ready';
                if (result) void flashResult(async () => result, setOpenLabel, 'Open URL');
              }}
            >{openLabel}</button>
            <button type="button" onClick={() => flashResult(
              controlsRef.current?.paste.bind(controlsRef.current), setPasteLabel, 'Paste',
            )}>{pasteLabel}</button>
            <button
              type="button" className={modifiers.ctrl ? styles.active : undefined}
              aria-pressed={modifiers.ctrl} aria-label="Control (applies to next key)"
              onClick={() => controlsRef.current?.toggleCtrl()}
            >Ctrl</button>
            <button
              type="button" className={modifiers.shift ? styles.active : undefined}
              aria-pressed={modifiers.shift} aria-label="Shift (applies to next key)"
              onClick={() => controlsRef.current?.toggleShift()}
            >Shift</button>
            {[
              ['Esc', 'Escape', 27], ['Tab', 'Tab', 9], ['↑', 'ArrowUp', 38],
              ['↓', 'ArrowDown', 40], ['←', 'ArrowLeft', 37], ['→', 'ArrowRight', 39],
              ['↵', 'Enter', 13],
            ].map(([label, key, code]) => (
              <button key={key} type="button" aria-label={String(key)} onClick={() =>
                controlsRef.current?.pressKey(String(key), Number(code))
              }>{label}</button>
            ))}
            <button type="button" aria-label="Control C" onClick={() =>
              controlsRef.current?.pressKey('c', 67, true)
            }>^C</button>
          </nav>
        </div>
      )}
    </section>
  );
}
