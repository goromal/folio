// The agent terminal code shared with Agent UI, Budget and Assistant. The .js
// files here are exact copies of flasks/shared: change them there, then run
// `npm run sync-shared`. anixpkgs always builds with the current flasks version.
import './agent_composer.js';
import './agent_secret.js';
import './agent_terminal.js';

export interface TerminalControls {
  copy(): Promise<string>;
  /** Opens the selected URL, else the latest one; null once a tab is opened. */
  openUrl(): string | null;
  paste(): Promise<string>;
  /** Sends an on-screen key with any armed sticky modifiers, then releases them. */
  pressKey(key: string, code: number, ctrl?: boolean): void;
  toggleCtrl(): void;
  toggleShift(): void;
  toggleSelection(): string | null;
  onCtrlChange?: (armed: boolean) => void;
  onShiftChange?: (armed: boolean) => void;
}

interface Shared {
  AgentTerminal: {
    install(iframe: HTMLIFrameElement, onSelectingChange: (selecting: boolean) => void):
      { controls: TerminalControls; cleanup: () => void };
    /** install plus the on-screen key bar; append `nav` anywhere. */
    mount(iframe: HTMLIFrameElement, options?: { className?: string }):
      { nav: HTMLElement; controls: TerminalControls; cleanup: () => void };
    keepAboveKeyboard(host: HTMLElement): () => void;
  };
  AgentComposer: {
    mount(container: HTMLElement, options: { draftKey: string; send: (text: string) => Promise<unknown> }):
      { form: HTMLFormElement; textarea: HTMLTextAreaElement; button: HTMLButtonElement };
  };
  AgentSecret: {
    /** Turns an input into a password field; read the typed value from `secret`. */
    mask(input: HTMLInputElement): HTMLInputElement & { secret: string };
  };
}

export const { AgentTerminal, AgentComposer, AgentSecret } = window as unknown as Shared;
