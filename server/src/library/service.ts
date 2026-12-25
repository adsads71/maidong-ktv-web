import fs from 'node:fs';
import path from 'node:path';
import { ApiError } from '../errors.js';
import type { LibraryState, Song } from '../types.js';
import type { LibraryWorker } from './workerClient.js';
import type { MuseSyncer } from './sync.js';

export interface LibraryServiceOptions {
  dataDir: string;
  ttlDays: number;
  worker: LibraryWorker;
  syncer: MuseSyncer;
  now?: () => number;
  log?: (message: string) => void;
}

export interface SearchResult {
  songs: Song[];
  hasMore: boolean;
}

export interface LibraryService {
  state(): LibraryState;
  start(): Promise<void>;
  stop(): Promise<void>;
  search(p: { q: string; type: 'song' | 'singer'; page: number; pageSize: number }): Promise<SearchResult>;
  hot(p: { page: number; pageSize: number }): Promise<SearchResult>;
  getSong(id: string): Promise<Song | null>;
  sync(opts?: { force?: boolean }): Promise<{ started: boolean }>;
  onChange(cb: (s: LibraryState) => void): () => void;
}

const SEARCH_CACHE_TTL_MS = 60_000;
const SEARCH_CACHE_MAX = 24;

export function createLibraryService(opts: LibraryServiceOptions): LibraryService {
  const { dataDir, ttlDays, worker, syncer } = opts;
  const now = opts.now ?? (() => Date.now());
  const log = opts.log ?? (() => {});
  const dbPath = path.join(dataDir, 'muse.db');
  const versionPath = path.join(dataDir, 'db_version.txt');
  const syncAtPath = path.join(dataDir, 'db_sync_at.txt');
  const dbDownloadPath = `${dbPath}.download`;
  const dbBackupPath = `${dbPath}.backup`;

  let state: LibraryState = { ready: false, syncing: false, progress: 0, message: '', error: null };
  const listeners = new Set<(s: LibraryState) => void>();
  const searchCache = new Map<string, { at: number; value: SearchResult }>();

  function notify(): void {
    const snap = { ...state };
    for (const cb of listeners) cb(snap);
  }

  function patch(next: Partial<LibraryState>): void {
    let changed = false;
    for (const key of Object.keys(next) as (keyof LibraryState)[]) {
      if (state[key] !== next[key]) {
        changed = true;
        break;
      }
    }
    if (!changed) return;
    state = { ...state, ...next };
    notify();
  }

  function readText(filePath: string): string {
    try {
      return fs.readFileSync(filePath, 'utf8').trim();
    } catch {
      return '';
    }
  }

  function cacheGet(key: string): SearchResult | null {
    const hit = searchCache.get(key);
    if (!hit) return null;
    if (now() - hit.at >= SEARCH_CACHE_TTL_MS) {
      searchCache.delete(key);
      return null;
    }
    // Refresh LRU order.
    searchCache.delete(key);
    searchCache.set(key, hit);
    return hit.value;
  }

  function cacheSet(key: string, value: SearchResult): void {
    searchCache.delete(key);
    searchCache.set(key, { at: now(), value });
    while (searchCache.size > SEARCH_CACHE_MAX) {
      const first = searchCache.keys().next().value;
      if (first === undefined) break;
      searchCache.delete(first);
    }
  }

  async function runSync(force: boolean): Promise<void> {
    try {
      const file = await syncer.fetchFile();
      if (!file) throw new Error('曲库同步失败或无可用文件');
      const currentVersion = readText(versionPath);
      const shouldInstall = force || !state.ready || !currentVersion || currentVersion !== file.version;
      if (!shouldInstall) {
        fs.writeFileSync(syncAtPath, String(now()));
        patch({ syncing: false, progress: 100, message: '曲库已是最新', error: null });
        return;
      }

      await syncer.install(file, dbPath, (pct, message) => {
        const progress = Math.max(0, Math.min(100, Math.round(pct)));
        patch(message ? { progress, message } : { progress });
      });

      await worker.call('close').catch(() => {});
      fs.rmSync(dbBackupPath, { force: true });
      if (fs.existsSync(dbPath)) fs.renameSync(dbPath, dbBackupPath);
      try {
        fs.renameSync(dbDownloadPath, dbPath);
      } catch (error) {
        if (fs.existsSync(dbBackupPath)) fs.renameSync(dbBackupPath, dbPath);
        throw error;
      }
      fs.rmSync(dbBackupPath, { force: true });
      await worker.call('open', { path: dbPath });
      fs.writeFileSync(versionPath, file.version);
      fs.writeFileSync(syncAtPath, String(now()));
      searchCache.clear();
      patch({ ready: true, syncing: false, progress: 100, message: '曲库就绪', error: null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(`library sync failed: ${message}`);
      fs.rmSync(dbDownloadPath, { force: true });
      if (state.ready) {
        // The swap may have closed the worker; make sure the old DB is still open.
        await worker.call('open', { path: dbPath }).catch(() => {});
      }
      patch({ syncing: false, error: message });
    }
  }

  function launchSync(force: boolean): void {
    if (state.syncing) return;
    patch({
      syncing: true,
      error: null,
      ...(state.ready ? {} : { progress: 0, message: '正在初始化曲库' }),
    });
    void runSync(force);
  }

  async function start(): Promise<void> {
    fs.mkdirSync(dataDir, { recursive: true });
    let opened = false;
    if (fs.existsSync(dbPath)) {
      try {
        await worker.call('open', { path: dbPath });
        opened = true;
      } catch (error) {
        log(`library open failed: ${error instanceof Error ? error.message : String(error)}`);
        try {
          fs.renameSync(dbPath, `${dbPath}.corrupt`);
        } catch {
          /* ignore */
        }
      }
    }

    if (opened) {
      patch({ ready: true, error: null, message: '曲库就绪' });
      const syncedAt = Number(readText(syncAtPath)) || 0;
      const expired = !syncedAt || now() - syncedAt > ttlDays * 86_400_000;
      if (expired) launchSync(false);
    } else {
      launchSync(false);
    }
  }

  async function stop(): Promise<void> {
    await worker.close().catch(() => {});
  }

  function ensureReady(): void {
    if (!state.ready) throw new ApiError(503, 'LIBRARY_NOT_READY', '曲库正在初始化');
  }

  async function search(p: {
    q: string;
    type: 'song' | 'singer';
    page: number;
    pageSize: number;
  }): Promise<SearchResult> {
    ensureReady();
    const q = p.q.trim();
    if (!q) return { songs: [], hasMore: false };
    const key = `${p.type}|${q}|${p.page}|${p.pageSize}`;
    const hit = cacheGet(key);
    if (hit) return hit;
    const value = await worker.call<SearchResult>('search', { q, type: p.type, page: p.page, pageSize: p.pageSize });
    cacheSet(key, value);
    return value;
  }

  async function hot(p: { page: number; pageSize: number }): Promise<SearchResult> {
    ensureReady();
    const key = `hot|${p.page}|${p.pageSize}`;
    const hit = cacheGet(key);
    if (hit) return hit;
    const value = await worker.call<SearchResult>('hot', { page: p.page, pageSize: p.pageSize });
    cacheSet(key, value);
    return value;
  }

  async function getSong(id: string): Promise<Song | null> {
    ensureReady();
    return worker.call<Song | null>('getSong', { id });
  }

  async function sync(syncOpts: { force?: boolean } = {}): Promise<{ started: boolean }> {
    if (state.syncing) return { started: false };
    launchSync(syncOpts.force === true);
    return { started: true };
  }

  return {
    state: () => ({ ...state }),
    start,
    stop,
    search,
    hot,
    getSong,
    sync,
    onChange(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
}
