// engine/adapters/input-keyboard.ts
// DOM input adapter — translates keyboard state into InputCommands. Lives OUTSIDE the
// pure core: no combat formulas, no game rules, just device → command mapping.
// (Browser-only territory: may touch window/document, but only via injected handlers so
// it also works in tests with a fake event target.)

import { commandFromKeys, type InputCommand, type KeyMapping } from '../sim/input.js';

export interface KeyboardAdapterOptions {
  actorId: string;
  mapping?: KeyMapping;
  /** Optional ability hotkeys: key token → ability id. */
  actionKeys?: Record<string, string>;
}

export class KeyboardInputAdapter {
  private keys = new Set<string>();
  private readonly actorId: string;
  private readonly mapping?: KeyMapping;
  private readonly actionKeys: Record<string, string>;

  constructor(opts: KeyboardAdapterOptions) {
    this.actorId = opts.actorId;
    this.mapping = opts.mapping;
    this.actionKeys = opts.actionKeys ?? {};
  }

  /** Feed a raw keydown. Returns an action list for hotkeys (queued by the caller). */
  onKeyDown(key: string): string[] {
    this.keys.add(key);
    const action = this.actionKeys[key];
    return action ? [action] : [];
  }

  onKeyUp(key: string): void {
    this.keys.delete(key);
  }

  /** Current command snapshot (pure mapping from the held-key set). */
  currentCommand(): InputCommand {
    const cmd = commandFromKeys(this.actorId, this.keys, this.mapping);
    return cmd;
  }

  clear(): void {
    this.keys.clear();
  }

  /** Convenience for browser use: attach to window/document. Returns a detach fn. */
  attach(target: { addEventListener: Function; removeEventListener: Function }): () => void {
    const down = (e: { key: string }) => this.onKeyDown(e.key);
    const up = (e: { key: string }) => this.onKeyUp(e.key);
    target.addEventListener('keydown', down);
    target.addEventListener('keyup', up);
    return () => {
      target.removeEventListener('keydown', down);
      target.removeEventListener('keyup', up);
    };
  }
}
