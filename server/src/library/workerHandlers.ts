import { openMuseDb, type MuseDb } from './queries.js';

export interface WorkerState {
  db: MuseDb | null;
}

function requireDb(state: WorkerState): MuseDb {
  if (!state.db) throw new Error('library db is not open');
  return state.db;
}

function clampInt(value: unknown, def: number, min: number, max: number): number {
  const parsed = Math.trunc(Number(value));
  if (!Number.isFinite(parsed)) return def;
  return Math.min(max, Math.max(min, parsed));
}

export function handleWorkerMethod(state: WorkerState, method: string, params: any = {}): unknown {
  switch (method) {
    case 'open': {
      state.db?.close();
      state.db = null;
      state.db = openMuseDb(String(params?.path ?? ''));
      return { ready: true };
    }
    case 'close': {
      state.db?.close();
      state.db = null;
      return {};
    }
    case 'search': {
      const db = requireDb(state);
      const type = params?.type === 'singer' ? 'singer' : 'song';
      const page = clampInt(params?.page, 1, 1, 100000);
      const pageSize = clampInt(params?.pageSize, 20, 1, 50);
      const q = typeof params?.q === 'string' ? params.q : '';
      const offset = (page - 1) * pageSize;
      const rows =
        type === 'singer'
          ? db.searchSongsBySingerKeyword(q, offset, pageSize + 1)
          : db.searchSongs(q, offset, pageSize + 1);
      return { songs: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
    }
    case 'hot': {
      const db = requireDb(state);
      const page = clampInt(params?.page, 1, 1, 100000);
      const pageSize = clampInt(params?.pageSize, 10, 1, 30);
      const offset = (page - 1) * pageSize;
      const rows = db.hotSongs(offset, pageSize + 1);
      return { songs: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
    }
    case 'getSong': {
      const db = requireDb(state);
      return db.songById(String(params?.id ?? ''));
    }
    default:
      throw new Error(`unknown worker method: ${method}`);
  }
}
