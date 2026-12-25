import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLibraryService } from './service.js';
import type { LibraryWorker } from './workerClient.js';
import type { MuseSyncer, MuseFile } from './sync.js';

function fakeWorker(opened: { value: boolean }) {
  const calls: string[] = [];
  const worker: LibraryWorker = {
    async call(method: string, params?: any) {
      calls.push(method);
      if (method === 'open') {
        if (String(params?.path).includes('corrupt')) throw new Error('bad db');
        opened.value = true;
        return { ready: true };
      }
      if (method === 'close') {
        opened.value = false;
        return {};
      }
      if (!opened.value) throw new Error('db closed');
      if (method === 'search') return { songs: [], hasMore: false };
      if (method === 'hot') return { songs: [], hasMore: false };
      if (method === 'getSong') return null;
      throw new Error('unknown ' + method);
    },
    async close() {},
  };
  return { worker, calls };
}

function fakeSyncer(version = 'v1') {
  const file: MuseFile = { url: 'http://x/muse.gz', md5: 'm', version };
  const install = vi.fn(async (_f: MuseFile, target: string, onProgress: (p: number, m: string) => void) => {
    onProgress(50, '下载中');
    fs.writeFileSync(target + '.download', 'db-' + version);
  });
  const syncer: MuseSyncer = {
    async fetchFile() {
      return file;
    },
    async fetchVersion() {
      return version;
    },
    install,
  };
  return { syncer, install, setVersion: (v: string) => { file.version = v; } };
}

function tempDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lib-'));
}

describe('LibraryService', () => {
  it('first run: ready=false, auto sync, then ready and swaps db', async () => {
    const dataDir = tempDataDir();
    const opened = { value: false };
    const { worker, calls } = fakeWorker(opened);
    const { syncer } = fakeSyncer('v1');
    const now = 1_700_000_000_000;
    const svc = createLibraryService({ dataDir, ttlDays: 30, worker, syncer, now: () => now });
    const p = svc.start();
    expect(svc.state().ready).toBe(false);
    await p;
    await vi.waitFor(() => expect(svc.state().ready).toBe(true));
    expect(svc.state().syncing).toBe(false);
    expect(fs.readFileSync(path.join(dataDir, 'muse.db'), 'utf8')).toBe('db-v1');
    expect(fs.readFileSync(path.join(dataDir, 'db_version.txt'), 'utf8')).toBe('v1');
    expect(fs.readFileSync(path.join(dataDir, 'db_sync_at.txt'), 'utf8')).toBe(String(now));
    expect(calls).toEqual(['close', 'open']);
  });

  it('search throws LIBRARY_NOT_READY before first db exists', async () => {
    const dataDir = tempDataDir();
    const { worker } = fakeWorker({ value: false });
    const syncer: MuseSyncer = {
      fetchFile: () => new Promise(() => {}),
      fetchVersion: () => new Promise(() => {}),
      install: async () => {},
    };
    const svc = createLibraryService({ dataDir, ttlDays: 30, worker, syncer });
    void svc.start();
    await expect(svc.search({ q: 'x', type: 'song', page: 1, pageSize: 20 })).rejects.toMatchObject({
      status: 503,
      code: 'LIBRARY_NOT_READY',
    });
  });

  it('update with existing db keeps ready=true and search working; failure keeps old db', async () => {
    const dataDir = tempDataDir();
    fs.writeFileSync(path.join(dataDir, 'muse.db'), 'old');
    fs.writeFileSync(path.join(dataDir, 'db_version.txt'), 'v0');
    fs.writeFileSync(path.join(dataDir, 'db_sync_at.txt'), '0');
    const opened = { value: false };
    const { worker } = fakeWorker(opened);
    const { syncer, install } = fakeSyncer('v1');
    install.mockRejectedValueOnce(new Error('boom'));
    const svc = createLibraryService({ dataDir, ttlDays: 30, worker, syncer, now: () => 1_700_000_000_000 });
    await svc.start();
    expect(svc.state().ready).toBe(true);
    await vi.waitFor(() => expect(svc.state().error).toContain('boom'));
    expect(svc.state().ready).toBe(true);
    expect(fs.readFileSync(path.join(dataDir, 'muse.db'), 'utf8')).toBe('old');
    expect((await svc.sync({ force: true })).started).toBe(true);
    await vi.waitFor(() => expect(svc.state().syncing).toBe(false));
    expect(fs.readFileSync(path.join(dataDir, 'muse.db'), 'utf8')).toBe('db-v1');
  });

  it('manual sync without force skips install when version is unchanged; force installs', async () => {
    const dataDir = tempDataDir();
    fs.writeFileSync(path.join(dataDir, 'muse.db'), 'old');
    fs.writeFileSync(path.join(dataDir, 'db_version.txt'), 'v1');
    fs.writeFileSync(path.join(dataDir, 'db_sync_at.txt'), '1000');
    const opened = { value: false };
    const { worker } = fakeWorker(opened);
    const { syncer, install } = fakeSyncer('v1');
    let nowMs = 1_700_000_000_000;
    const svc = createLibraryService({ dataDir, ttlDays: 30, worker, syncer, now: () => nowMs });
    await svc.start();
    expect(svc.state().ready).toBe(true);
    expect((await svc.sync()).started).toBe(true);
    await vi.waitFor(() => expect(svc.state().syncing).toBe(false));
    expect(install).not.toHaveBeenCalled();
    expect(fs.readFileSync(path.join(dataDir, 'db_sync_at.txt'), 'utf8')).toBe(String(nowMs));
    nowMs += 5000;
    expect((await svc.sync({ force: true })).started).toBe(true);
    await vi.waitFor(() => expect(svc.state().syncing).toBe(false));
    expect(install).toHaveBeenCalledTimes(1);
    expect(fs.readFileSync(path.join(dataDir, 'muse.db'), 'utf8')).toBe('db-v1');
  });

  it('caches identical searches and clears the cache after a database swap', async () => {
    const dataDir = tempDataDir();
    fs.writeFileSync(path.join(dataDir, 'muse.db'), 'old');
    fs.writeFileSync(path.join(dataDir, 'db_version.txt'), 'v1');
    const now = 1_700_000_000_000;
    fs.writeFileSync(path.join(dataDir, 'db_sync_at.txt'), String(now));
    const calls: string[] = [];
    const worker: LibraryWorker = {
      async call(method: string) {
        calls.push(method);
        if (method === 'open' || method === 'close') return {};
        if (method === 'search') return { songs: [], hasMore: false };
        if (method === 'hot') return { songs: [], hasMore: false };
        return null;
      },
      async close() {},
    };
    const { syncer, install } = fakeSyncer('v2');
    const svc = createLibraryService({ dataDir, ttlDays: 30, worker, syncer, now: () => now });
    await svc.start();
    await svc.search({ q: 'a', type: 'song', page: 1, pageSize: 20 });
    await svc.search({ q: 'a', type: 'song', page: 1, pageSize: 20 });
    expect(calls.filter((m) => m === 'search')).toHaveLength(1);
    expect(install).not.toHaveBeenCalled();
    expect((await svc.sync({ force: true })).started).toBe(true);
    await vi.waitFor(() => expect(svc.state().syncing).toBe(false));
    expect(install).toHaveBeenCalledTimes(1);
    await svc.search({ q: 'a', type: 'song', page: 1, pageSize: 20 });
    expect(calls.filter((m) => m === 'search')).toHaveLength(2);
  });
});
