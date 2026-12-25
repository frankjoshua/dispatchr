import { store } from './store';
import type { LimitAccount } from './limits';

export type LimitsSnapshot =
  | { state: 'ready'; accounts: LimitAccount[] }
  | { state: 'unavailable' | 'forbidden' };

export interface LimitsSource {
  limits(): Promise<LimitsSnapshot>;
}

export type LimitsState = 'loading' | LimitsSnapshot['state'];

// Limits change without an event; computers read them every few minutes.
const POLL_MS = 60_000;

export class Limits {
  accounts: readonly LimitAccount[] = [];
  state: LimitsState = 'loading';
  /** Why the last refresh failed; the accounts before it stay, each with its own reading time. */
  error: string | null = null;
  private changeListeners = new Set<() => void>();
  private request: Promise<void> | null = null;

  onChange(fn: () => void): void { this.changeListeners.add(fn); }

  /** Call once: polls for the life of the tab. */
  start(source: LimitsSource): void {
    const refresh = () => { void this.refresh(source); };
    store.onOpen(refresh);
    setInterval(refresh, POLL_MS);
    refresh();
  }

  refresh(source: LimitsSource): Promise<void> {
    this.request ??= this.load(source).finally(() => { this.request = null; });
    return this.request;
  }

  private async load(source: LimitsSource): Promise<void> {
    try {
      const snapshot = await source.limits();
      this.accounts = snapshot.state === 'ready' ? snapshot.accounts : [];
      this.state = snapshot.state;
      this.error = null;
    } catch (err: unknown) {
      this.error = err instanceof Error ? err.message : String(err);
    }
    for (const fn of this.changeListeners) fn();
  }
}

export const limits = new Limits();
