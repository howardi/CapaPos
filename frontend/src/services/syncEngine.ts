import { api } from './api';
import {
  applyPull,
  applyPushResults,
  getMeta,
  getPendingEvents,
  markEventsSyncing,
  retryPendingEvents,
  setMeta,
} from '../db/dexie';

const SYNC_INTERVAL_MS = 30_000;

export type SyncPhase = 'idle' | 'pushing' | 'pulling' | 'error';

export interface SyncState {
  online: boolean;
  phase: SyncPhase;
  lastSyncAt: string | null;
  lastError: string | null;
}

type Listener = (state: SyncState) => void;

class SyncEngine {
  private state: SyncState = { online: navigator.onLine, phase: 'idle', lastSyncAt: null, lastError: null };
  private listeners = new Set<Listener>();
  private running = false;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private hasToken: () => boolean = () => false;

  start(hasToken: () => boolean): void {
    if (this.running) return;
    this.running = true;
    this.hasToken = hasToken;
    window.addEventListener('online', this.onConnectivityChange);
    window.addEventListener('offline', this.onConnectivityChange);
    this.intervalId = setInterval(() => {
      if (navigator.onLine && this.hasToken()) void this.syncNow();
    }, SYNC_INTERVAL_MS);
    if (navigator.onLine && this.hasToken()) {
      // Fire-and-forget initial sync shortly after boot.
      setTimeout(() => void this.syncNow(), 1500);
    }
    void this.refreshLastSyncAt();
  }

  stop(): void {
    this.running = false;
    window.removeEventListener('online', this.onConnectivityChange);
    window.removeEventListener('offline', this.onConnectivityChange);
    if (this.intervalId !== null) clearInterval(this.intervalId);
    this.intervalId = null;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private onConnectivityChange = (): void => {
    this.setState({ online: navigator.onLine });
    if (navigator.onLine && this.hasToken()) void this.syncNow();
  };

  private setState(patch: Partial<SyncState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener(this.state);
  }

  private async refreshLastSyncAt(): Promise<void> {
    const value = await getMeta('last_synced_at');
    this.setState({ lastSyncAt: value ?? null });
  }

  getState(): SyncState {
    return this.state;
  }

  async syncNow(): Promise<void> {
    if (!navigator.onLine) {
      this.setState({ phase: 'error', lastError: 'You are offline' });
      return;
    }
    if (!this.hasToken()) return;
    if (this.state.phase !== 'idle') return;

    this.setState({ phase: 'pushing', lastError: null });
    try {
      await retryPendingEvents();
      const pending = await getPendingEvents(100);
      if (pending.length > 0) {
        await markEventsSyncing(pending.map((event) => event.client_event_id));
        const response = await api.push(pending);
        await applyPushResults(response);
        const remaining = await getPendingEvents(1);
        if (remaining.length > 0 && pending.length === 100) {
          // Still more queued events; run one more push cycle immediately.
          this.setState({ phase: 'idle' });
          void this.syncNow();
          return;
        }
      }

      this.setState({ phase: 'pulling' });
      const since = (await getMeta('last_synced_at')) ?? '';
      const pull = await api.pull(since);
      await applyPull(pull);
      await setMeta('last_synced_at', pull.server_time);
      this.setState({ phase: 'idle', lastSyncAt: pull.server_time });
    } catch (error) {
      this.setState({
        phase: 'idle',
        lastError: error instanceof Error ? error.message : 'Sync failed',
      });
    }
  }
}

export const syncEngine = new SyncEngine();
