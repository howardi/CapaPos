import { useSyncExternalStore } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { syncEngine, type SyncState } from '../services/syncEngine';
import { db } from '../db/dexie';

export function useSyncState(): SyncState {
  return useSyncExternalStore(
    (callback) => syncEngine.subscribe(callback),
    () => syncEngine.getState(),
  );
}

export function useSyncCounts(): { pending: number; conflicts: number } {
  return (
    useLiveQuery(async () => {
      const events = await db.sync_queue.toArray();
      return {
        pending: events.filter((e) => e.status === 'pending' || e.status === 'syncing').length,
        conflicts: events.filter((e) => e.status === 'conflict').length,
      };
    }, []) ?? { pending: 0, conflicts: 0 }
  );
}
