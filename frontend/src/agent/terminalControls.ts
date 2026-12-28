type TerminalLine = { isWrapped?: boolean; translateToString(trimRight: boolean): string };

type Terminal = {
  cols: number;
  rows: number;
  element?: HTMLElement;
  buffer: {
    active: {
      length: number;
      viewportY: number;
      getLine(row: number): TerminalLine | undefined;
    };
  };
  clearSelection(): void;
  focus(): void;
  getSelection(): string;
  input?(data: string, wasUserInput?: boolean): void;
  paste(text: string): void;
  select(column: number, row: number, length: number): void;
};

export type TerminalControls = {
  copy(): Promise<'Copied!' | 'Empty' | 'Not ready'>;
  // Opens the selected URL, else the latest one; null once a tab is opened.
  openUrl(): 'No URL' | 'Not ready' | null;
  paste(): Promise<'Pasted!' | 'Cancelled' | 'Not ready'>;
  sendKey(key: string, code: number, ctrl?: boolean, shift?: boolean): void;
  // Sends an on-screen key with any armed sticky modifiers, then releases them.
  pressKey(key: string, code: number, ctrl?: boolean): void;
  toggleCtrl(): void;
  toggleShift(): void;
  toggleSelection(): void;
};

export type Modifiers = { ctrl: boolean; shift: boolean };

// Controls and touch gestures for the same-origin ttyd iframe: touch-drag
// scrolls tmux history, while Select changes the next drag into an xterm
// selection. This is the TypeScript mirror of flasks shared/agent_terminal.js
// (used by Agent UI, Assistant and Budget); port any behavior change there too.
export function installTerminalControls(
  iframe: HTMLIFrameElement,
  onSelectingChange: (selecting: boolean) => void,
  onModifiersChange: (modifiers: Modifiers) => void = () => {},
): { controls: TerminalControls; cleanup: () => void } {
  let selecting = false;
  let selectionStart: { column: number; row: number } | null = null;
  let scrollY: number | null = null;
  let doc: Document | null = null;
  let ctrlArmed = false;
  let shiftArmed = false;
  let swallowComposition = false;

  function terminal(): Terminal | null {
    try {
      return ((iframe.contentWindow as unknown as { term?: Terminal } | null)?.term) ?? null;
    } catch {
      return null;
    }
  }

  function helperTextarea(): HTMLTextAreaElement | null {
    try {
      return (
        (iframe.contentDocument?.querySelector('.xterm-helper-textarea') as HTMLTextAreaElement | null) ||
        (iframe.contentDocument?.querySelector('textarea') as HTMLTextAreaElement | null)
      );
    } catch {
      return null;
    }
  }

  function sendKey(key: string, code: number, ctrl?: boolean, shift?: boolean): void {
    const ta = helperTextarea();
    const win = iframe.contentWindow as (Window & typeof globalThis) | null;
    if (!ta || !win) return;
    ta.focus();
    const event = new win.KeyboardEvent('keydown', {
      key,
      ctrlKey: !!ctrl,
      shiftKey: !!shift,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(event, 'keyCode', { get: () => code });
    Object.defineProperty(event, 'which', { get: () => code });
    ta.dispatchEvent(event);
  }

  // Sticky Ctrl/Shift: the next key is sent with the armed modifiers held.
  // Ctrl also applies to letters typed on the phone keyboard, which arrive as
  // input/composition events rather than keydowns, so those are intercepted
  // ahead of xterm. Shift applies to bar keys (Shift+Tab, Shift+arrows); typed
  // text clears it, since the phone keyboard has its own shift.
  const CTRL_CODES: Record<string, number> = { ' ': 32, '[': 219, '\\': 220, ']': 221 };

  function setModifiers(ctrl: boolean, shift: boolean): void {
    ctrlArmed = ctrl;
    shiftArmed = shift;
    onModifiersChange({ ctrl, shift });
  }

  function ctrlCode(ch: string): number | undefined {
    return /^[a-z]$/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : CTRL_CODES[ch];
  }

  function pressKey(key: string, code: number, ctrl?: boolean): void {
    const withCtrl = !!ctrl || ctrlArmed;
    const withShift = shiftArmed;
    setModifiers(false, false);
    sendKey(key, code, withCtrl, withShift);
  }

  function sendCtrlChar(data: string): void {
    const ch = data.slice(-1);
    const code = ctrlCode(ch);
    const withShift = shiftArmed;
    setModifiers(false, false);
    if (code) sendKey(ch.toLowerCase(), code, true, withShift);
  }

  function clearHelper(): void {
    const ta = helperTextarea();
    if (ta) ta.value = '';
  }

  function onCtrlKeydown(event: KeyboardEvent): void {
    if (shiftArmed && !ctrlArmed && event.isTrusted && event.key.length === 1) setModifiers(false, false);
    // Our own synthetic keydowns pass; 'Unidentified'/'Process' fall to onCtrlInput.
    if (!ctrlArmed || !event.isTrusted || event.ctrlKey || event.key.length !== 1 || !ctrlCode(event.key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    sendCtrlChar(event.key);
  }

  function onCtrlComposition(event: CompositionEvent): void {
    if (event.type === 'compositionstart' && ctrlArmed) swallowComposition = true;
    if (!swallowComposition) return;
    event.stopImmediatePropagation();
    if (event.type === 'compositionend') {
      swallowComposition = false;
      clearHelper();
    }
    if (ctrlArmed && event.data) {
      sendCtrlChar(event.data);
      // Blur/refocus makes the IME commit, so its compositionend is swallowed.
      const ta = helperTextarea();
      if (ta && swallowComposition) { ta.blur(); ta.focus(); }
    }
  }

  function onCtrlInput(event: InputEvent): void {
    if (shiftArmed && !ctrlArmed && event.data) setModifiers(false, false);
    if (!ctrlArmed && !swallowComposition) return;
    event.stopImmediatePropagation();
    if (ctrlArmed && event.data && !event.isComposing) {
      sendCtrlChar(event.data);
      clearHelper();
    }
  }

  function setSelecting(enabled: boolean): void {
    selecting = enabled;
    selectionStart = null;
    onSelectingChange(enabled);
  }

  function touchCell(term: Terminal, touch: Touch): { column: number; row: number } | null {
    const screen = term.element?.querySelector('.xterm-screen');
    if (!screen) return null;
    const rect = screen.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const column = Math.max(0, Math.min(
      term.cols - 1,
      Math.floor((touch.clientX - rect.left) * term.cols / rect.width),
    ));
    const viewportRow = Math.max(0, Math.min(
      term.rows - 1,
      Math.floor((touch.clientY - rect.top) * term.rows / rect.height),
    ));
    return { column, row: term.buffer.active.viewportY + viewportRow };
  }

  function updateTouchSelection(term: Terminal, end: { column: number; row: number }): void {
    if (!selectionStart) return;
    const startIndex = selectionStart.row * term.cols + selectionStart.column;
    const endIndex = end.row * term.cols + end.column;
    const first = Math.min(startIndex, endIndex);
    const last = Math.max(startIndex, endIndex);
    term.select(first % term.cols, Math.floor(first / term.cols), last - first + 1);
  }

  function handleSelectionTouch(event: TouchEvent, ending: boolean): void {
    const term = terminal();
    const touches = ending ? event.changedTouches : event.touches;
    const cell = term && touches.length ? touchCell(term, touches[0]) : null;
    if (!term || !cell) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!selectionStart) selectionStart = cell;
    updateTouchSelection(term, cell);
    if (ending) setSelecting(false);
  }

  // Touch scrollback sends tmux Ctrl+wheel mouse events (bindings in the
  // companion tmux config). tmux owns the copy-mode state -- wheel-up enters
  // it, scrolling back to the bottom leaves it, a wheel-down on the live pane
  // is dropped -- so a drag can never leak arrow keys to the agent as
  // prompt-history navigation. One event per line, one line per cell height,
  // so the text tracks the finger; a flick keeps coasting with momentum.
  const SCROLL_FRICTION = 0.997; // velocity kept per millisecond of coasting
  const SCROLL_MIN_VELOCITY = 0.05; // px/ms below which coasting stops
  let scrollRemainder = 0;
  let scrollSamples: { y: number; t: number }[] = [];
  let momentumFrame: number | null = null;

  function lineHeight(term: Terminal): number {
    const screen = term.element?.querySelector('.xterm-screen');
    const height = screen ? screen.getBoundingClientRect().height / term.rows : 0;
    return Math.max(8, height || 16);
  }
  // px > 0 (finger moving down) scrolls up into history.
  function scrollPixels(px: number): void {
    const term = terminal();
    if (!term?.input) return;
    scrollRemainder += px;
    const step = lineHeight(term);
    const lines = Math.trunc(scrollRemainder / step);
    if (!lines) return;
    scrollRemainder -= lines * step;
    // Point at mid-screen: Codex ignores the wheel over its pinned prompt
    // header (top row) and over its input box (bottom rows).
    const at = `${Math.ceil(term.cols / 2)};${Math.ceil(term.rows / 2)}`;
    const seq = `\x1b[<${lines > 0 ? 80 : 81};${at}M`;
    term.input(seq.repeat(Math.min(Math.abs(lines), 200)), false);
  }
  function stopMomentum(): void {
    if (momentumFrame !== null) iframe.contentWindow?.cancelAnimationFrame(momentumFrame);
    momentumFrame = null;
  }
  function startMomentum(initialVelocity: number): void {
    const view = iframe.contentWindow;
    if (!view) return;
    let velocity = initialVelocity;
    let last = view.performance.now();
    const frame = (now: number): void => {
      const dt = Math.min(now - last, 50);
      last = now;
      velocity *= Math.pow(SCROLL_FRICTION, dt);
      if (Math.abs(velocity) < SCROLL_MIN_VELOCITY) {
        momentumFrame = null;
        return;
      }
      scrollPixels(velocity * dt);
      momentumFrame = view.requestAnimationFrame(frame);
    };
    momentumFrame = view.requestAnimationFrame(frame);
  }

  function startScrollTouch(event: TouchEvent): void {
    stopMomentum();
    scrollRemainder = 0;
    scrollSamples = [];
    scrollY = event.touches.length === 1 ? event.touches[0].clientY : null;
  }
  function handleScrollTouch(event: TouchEvent): void {
    if (scrollY === null || event.touches.length !== 1) return;
    const y = event.touches[0].clientY;
    const now = event.timeStamp;
    scrollSamples.push({ y, t: now });
    while (scrollSamples.length && now - scrollSamples[0].t > 100) scrollSamples.shift();
    scrollPixels(y - scrollY);
    scrollY = y;
    event.preventDefault();
    event.stopImmediatePropagation();
  }
  function endScrollTouch(): void {
    if (scrollY !== null && scrollSamples.length > 1) {
      const first = scrollSamples[0];
      const last = scrollSamples[scrollSamples.length - 1];
      const dt = last.t - first.t;
      const velocity = dt > 0 ? (last.y - first.y) / dt : 0;
      if (Math.abs(velocity) > 0.3) startMomentum(velocity);
    }
    scrollY = null;
    scrollSamples = [];
  }

  function onStart(event: TouchEvent): void {
    if (selecting) handleSelectionTouch(event, false);
    else startScrollTouch(event);
  }
  function onMove(event: TouchEvent): void {
    if (selecting) handleSelectionTouch(event, false);
    else handleScrollTouch(event);
  }
  function onEnd(event: TouchEvent): void {
    if (selecting) handleSelectionTouch(event, true);
    else endScrollTouch();
  }
  function onCancel(): void {
    if (selecting) setSelecting(false);
    else endScrollTouch();
  }

  const COMPOSITION_EVENTS = ['compositionstart', 'compositionupdate', 'compositionend'];
  function detach(): void {
    stopMomentum();
    if (!doc) return;
    doc.removeEventListener('touchstart', onStart as EventListener, true);
    doc.removeEventListener('touchmove', onMove as EventListener, true);
    doc.removeEventListener('touchend', onEnd as EventListener, true);
    doc.removeEventListener('touchcancel', onCancel as EventListener, true);
    doc.removeEventListener('keydown', onCtrlKeydown as EventListener, true);
    doc.removeEventListener('input', onCtrlInput as EventListener, true);
    for (const type of COMPOSITION_EVENTS) doc.removeEventListener(type, onCtrlComposition as EventListener, true);
    doc = null;
  }
  function attach(): void {
    try {
      const nextDoc = iframe.contentDocument;
      if (!nextDoc || nextDoc === doc) return;
      detach();
      doc = nextDoc;
      const options = { capture: true, passive: false } as AddEventListenerOptions;
      doc.addEventListener('touchstart', onStart as EventListener, options);
      doc.addEventListener('touchmove', onMove as EventListener, options);
      doc.addEventListener('touchend', onEnd as EventListener, options);
      doc.addEventListener('touchcancel', onCancel as EventListener, { capture: true });
      doc.addEventListener('keydown', onCtrlKeydown as EventListener, true);
      doc.addEventListener('input', onCtrlInput as EventListener, true);
      for (const type of COMPOSITION_EVENTS) doc.addEventListener(type, onCtrlComposition as EventListener, true);
    } catch {
      /* iframe not ready or not same-origin */
    }
  }

  const URL_START = /^\s*https?:\/\//i;

  function terminalText(term: Terminal): string {
    const selected = term.getSelection();
    if (selected) {
      // A URL selected across terminal rows can contain line breaks.
      return URL_START.test(selected) ? selected.replace(/\s+/g, '') : selected;
    }
    const buffer = term.buffer.active;
    const lines: string[] = [];
    const end = Math.min(buffer.length, buffer.viewportY + term.rows);
    for (let row = buffer.viewportY; row < end; row += 1) {
      lines.push(buffer.getLine(row)?.translateToString(true) ?? '');
    }
    while (lines.length && !lines[lines.length - 1]) lines.pop();
    return lines.join('\n');
  }

  // The selected URL, else the last URL anywhere in the buffer (Agent UI's
  // latestUrl). tmux redraws a long URL as separate full-width rows whose
  // isWrapped flag is false, so a URL reaching the row edge is joined too.
  function latestUrl(term: Terminal): string | null {
    const selected = term.getSelection();
    if (selected && URL_START.test(selected)) return selected.replace(/\s+/g, '');
    const buffer = term.buffer.active;
    let latest: string | null = null;
    for (let row = 0; row < buffer.length; row += 1) {
      const line = buffer.getLine(row);
      if (!line) continue;
      const text = line.translateToString(true);
      const urls = /https?:\/\/[^\s<>"']+/gi;
      let match: RegExpExecArray | null;
      while ((match = urls.exec(text))) {
        let url = match[0];
        let part = text;
        let nextRow = row + 1;
        const atEnd = match.index + url.length === text.length;
        while (atEnd && nextRow < buffer.length) {
          const nextLine = buffer.getLine(nextRow);
          if (!nextLine) break;
          const nextText = nextLine.translateToString(true);
          if (!(nextLine.isWrapped || part.length >= term.cols) ||
              !/^[^\s<>"']+$/.test(nextText) || URL_START.test(nextText)) break;
          url += nextText;
          part = nextText;
          nextRow += 1;
        }
        latest = url.replace(/[.,;:!?)]*$/, '');
      }
    }
    return latest;
  }

  // Synchronous so window.open stays inside the click's user activation.
  function openUrl(): 'No URL' | 'Not ready' | null {
    const term = terminal();
    if (!term) return 'Not ready';
    const url = latestUrl(term);
    if (!url) return 'No URL';
    window.open(url, '_blank', 'noopener,noreferrer');
    return null;
  }

  function legacyCopy(text: string): boolean {
    const field = document.createElement('textarea');
    field.value = text;
    field.style.position = 'fixed';
    field.style.top = '0';
    field.style.left = '0';
    field.style.opacity = '0';
    document.body.appendChild(field);
    field.contentEditable = 'true';
    field.readOnly = false;

    const range = document.createRange();
    range.selectNodeContents(field);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    field.setSelectionRange(0, text.length);
    let copied = false;
    try {
      copied = document.execCommand('copy');
    } catch {
      copied = false;
    }
    selection?.removeAllRanges();
    field.remove();
    return copied;
  }

  async function copy(): Promise<'Copied!' | 'Empty' | 'Not ready'> {
    const term = terminal();
    if (!term) return 'Not ready';
    const text = terminalText(term);
    if (!text) {
      term.focus();
      return 'Empty';
    }
    try {
      if (window.isSecureContext && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      } else if (!legacyCopy(text)) {
        window.prompt('Copy the terminal text:', text);
      }
    } catch {
      if (!legacyCopy(text)) window.prompt('Copy the terminal text:', text);
    }
    term.focus();
    return 'Copied!';
  }

  async function paste(): Promise<'Pasted!' | 'Cancelled' | 'Not ready'> {
    const term = terminal();
    if (!term) return 'Not ready';
    let text: string | null;
    try {
      text = window.isSecureContext && navigator.clipboard?.readText
        ? await navigator.clipboard.readText()
        : window.prompt('Paste clipboard text into the terminal:');
    } catch {
      text = window.prompt('Paste clipboard text into the terminal:');
    }
    if (text === null) {
      term.focus();
      return 'Cancelled';
    }
    term.paste(text);
    term.focus();
    return 'Pasted!';
  }

  const controls: TerminalControls = {
    copy,
    openUrl,
    paste,
    sendKey,
    pressKey,
    toggleCtrl() { setModifiers(!ctrlArmed, shiftArmed); },
    toggleShift() { setModifiers(ctrlArmed, !shiftArmed); },
    toggleSelection() {
      const term = terminal();
      if (!term) return;
      term.clearSelection();
      setSelecting(!selecting);
    },
  };

  iframe.addEventListener('load', attach);
  attach();
  return {
    controls,
    cleanup: () => {
      iframe.removeEventListener('load', attach);
      detach();
      if (selecting) setSelecting(false);
      if (ctrlArmed || shiftArmed) setModifiers(false, false);
    },
  };
}

// Phone keyboards cover the page instead of resizing it (iOS always, Android
// Chrome by default), which hides the composer and key bar at the bottom. Pad
// the full-height host down to the part of the screen still visible, so its
// flexible iframe shrinks and the controls sit just above the keyboard.
// Returns a cleanup function.
export function keepAboveKeyboard(host: HTMLElement): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  host.style.boxSizing = 'border-box';
  const pad = (side: 'paddingTop' | 'paddingBottom', px: number) => {
    const value = px > 1 ? Math.round(px) + 'px' : '';
    if (host.style[side] !== value) host.style[side] = value;
  };
  const update = () => {
    const rect = host.getBoundingClientRect();
    // Undo pinch zoom, which also shrinks the visual viewport.
    const visible = viewport.height * viewport.scale;
    const covered = rect.height > 0 && rect.bottom - visible > 1;
    // The browser may also pan the page up under the keyboard; while zoomed,
    // the pan is the user's own and is left alone.
    const pan = viewport.scale > 1.01 ? 0 : viewport.offsetTop;
    host.classList.toggle('keyboard-open', covered);
    pad('paddingTop', covered ? pan - rect.top : 0);
    pad('paddingBottom', covered ? rect.bottom - pan - visible : 0);
  };
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  window.addEventListener('scroll', update);
  update();
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
    window.removeEventListener('scroll', update);
    host.classList.remove('keyboard-open');
    host.style.paddingTop = '';
    host.style.paddingBottom = '';
  };
}
