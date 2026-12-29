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
import { pullSince } from '../lib/syncCursor';

const SYNC_INTERVAL_MS = 30_000;
const MAX_BACKOFF_MS = 10 * 60_000;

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
  private backoffTimer: ReturnType<typeof setTimeout> | null = null;
  private consecutiveFailures = 0;
  private nextAttemptAt = 0;
  private hasToken: () => boolean = () => false;

  start(hasToken: () => boolean): void {
    if (this.running) return;
    this.running = true;
    this.hasToken = hasToken;
    window.addEventListener('online', this.onConnectivityChange);
    window.addEventListener('offline', this.onConnectivityChange);
    this.intervalId = setInterval(() => {
      // A failed sync schedules its own retry with backoff; skip interval ticks
      // until that attempt is due.
      if (Date.now() < this.nextAttemptAt) return;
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
    if (this.backoffTimer !== null) clearTimeout(this.backoffTimer);
    this.backoffTimer = null;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private onConnectivityChange = (): void => {
    this.setState({ online: navigator.onLine });
    // Reconnecting is a user-visible change: try immediately, resetting backoff.
    if (navigator.onLine && this.hasToken()) {
      this.consecutiveFailures = 0;
      this.nextAttemptAt = 0;
      void this.syncNow();
    }
  };

  private scheduleRetry(): void {
    if (this.backoffTimer !== null) return;
    const delay = Math.min(SYNC_INTERVAL_MS * 2 ** this.consecutiveFailures, MAX_BACKOFF_MS);
    this.nextAttemptAt = Date.now() + delay;
    this.backoffTimer = setTimeout(() => {
      this.backoffTimer = null;
      if (navigator.onLine && this.hasToken()) void this.syncNow();
    }, delay);
  }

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

  /**
   * navigator.onLine only reports a network cable/Wi-Fi, so it still says true when the API
   * is asleep or the LAN is dead. The sign-in screen needs the truthful answer to pick which
   * unlock method to show, so it asks the server directly.
   */
  async probeReachability(): Promise<boolean> {
    if (!navigator.onLine) {
      this.setState({ online: false });
      return false;
    }
    try {
      await api.health();
      this.setState({ online: true });
      return true;
    } catch {
      this.setState({ online: false });
      return false;
    }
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
      const since = pullSince(await getMeta('last_synced_at'));
      const pull = await api.pull(since);
      await applyPull(pull);
      const serverTime = typeof pull.server_time === 'string' && pull.server_time ? pull.server_time : '';
      if (serverTime) await setMeta('last_synced_at', serverTime);
      this.consecutiveFailures = 0;
      this.nextAttemptAt = 0;
      this.setState({
        online: true,
        phase: 'idle',
        lastSyncAt: serverTime || this.state.lastSyncAt,
      });
    } catch (error) {
      this.consecutiveFailures += 1;
      this.setState({
        phase: 'idle',
        lastError: error instanceof Error ? error.message : 'Sync failed',
      });
      this.scheduleRetry();
    }
  }
}

export const syncEngine = new SyncEngine();
