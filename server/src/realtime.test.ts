import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { Room } from './room/room.js';
import { createRoomStore } from './room/store.js';
import { StreamCache } from './stream/cache.js';
import type { LibraryService } from './library/service.js';
import type { LibraryState, Song } from './types.js';

const songA: Song = {
  id: 'a',
  musicno: '1001',
  title: '月亮代表我的心',
  singer: '邓丽君',
  category: '国语',
  language: '国语',
  filename: '1001.ts',
  accomp: 1,
};

function makeLibrary() {
  let state: LibraryState = { ready: true, syncing: false, progress: 100, message: '曲库就绪', error: null };
  const listeners = new Set<(s: LibraryState) => void>();
  const lib: LibraryService = {
    state: () => ({ ...state }),
    start: async () => {},
    stop: async () => {},
    search: vi.fn(async () => ({ songs: [] as any, hasMore: false })),
    hot: vi.fn(async () => ({ songs: [] as any, hasMore: false })),
    getSong: vi.fn(async (id: string) => (id === 'a' ? songA : null)),
    sync: vi.fn(async () => ({ started: true })),
    onChange: (cb) => {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
  };
  return {
    lib,
    setLibrary: (patch: Partial<LibraryState>) => {
      state = { ...state, ...patch };
      for (const cb of listeners) cb({ ...state });
    },
  };
}

function makeApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'realtime-'));
  const staticDir = path.join(dir, 'static');
  fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><div id="app"></div>');
  fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log(1)');
  const config = loadConfig({ DATA_DIR: path.join(dir, 'data'), STATIC_DIR: staticDir });
  const { lib, setLibrary } = makeLibrary();
  const cache = new StreamCache(path.join(dir, 'data', 'cache', 'songs'), 1024 * 1024);
  const room = new Room({
    store: createRoomStore(path.join(dir, 'data', 'state.db')),
    getLibraryState: () => lib.state(),
    prepare: async (song) => ({ url: `/hls/${song.musicno}/master.m3u8`, hasAccompany: true }),
  });
  const app = buildApp({
    config,
    room,
    library: lib,
    pipeline: { hasAccompany: () => true, cache },
  });
  return { app, room, lib, setLibrary, cache, dir };
}

function waitForMessage(messages: any[], predicate: (m: any) => boolean, timeoutMs = 4000): Promise<any> {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const found = messages.find(predicate);
      if (found) {
        clearInterval(timer);
        resolve(found);
      } else if (Date.now() - startedAt > timeoutMs) {
        clearInterval(timer);
        reject(new Error('timed out waiting for ws message'));
      }
    }, 20);
  });
}

describe('realtime, static and HLS routes', () => {
  it('broadcasts state over /ws on connect, commands and library changes', async () => {
    const { app, setLibrary } = makeApp();
    await app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = app.server.address() as AddressInfo;
    const messages: any[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    ws.addEventListener('message', (event) => messages.push(JSON.parse(String(event.data))));
    await new Promise<void>((resolve, reject) => {
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', () => reject(new Error('ws error')));
    });

    const initial = await waitForMessage(messages, (m) => m.type === 'state');
    expect(initial.state.queue).toEqual([]);

    await app.inject({ method: 'PATCH', url: '/api/v1/player/audio', payload: { musicVolume: 30 } });
    const afterVolume = await waitForMessage(messages, (m) => m.type === 'state' && m.state.musicVolume === 30);
    expect(afterVolume.state.musicVolume).toBe(30);

    setLibrary({ syncing: true, progress: 10 });
    const afterLibrary = await waitForMessage(messages, (m) => m.type === 'state' && m.state.library.syncing === true);
    expect(afterLibrary.state.library.progress).toBe(10);

    ws.close();
    await app.close();
  });

  it('serves the SPA entry and static assets', async () => {
    const { app } = makeApp();
    const root = await app.inject({ method: 'GET', url: '/' });
    expect(root.statusCode).toBe(200);
    expect(root.headers['content-type']).toContain('text/html');
    expect(root.body).toContain('id="app"');
    const remote = await app.inject({ method: 'GET', url: '/remote' });
    expect(remote.statusCode).toBe(200);
    expect(remote.body).toContain('id="app"');
    const asset = await app.inject({ method: 'GET', url: '/assets/app.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.body).toContain('console.log(1)');
    await app.close();
  });

  it('serves master and HLS files and blocks internal or traversal paths (Review Focus #3)', async () => {
    const { app, cache } = makeApp();
    const dir = cache.dirFor('123');
    fs.mkdirSync(dir, { recursive: true });
    const outside = path.join(path.dirname(path.dirname(dir)), 'state.db');
    fs.writeFileSync(outside, 'secret');
    fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ hasAccompany: true }));
    fs.writeFileSync(path.join(dir, 'video.m3u8'), '#EXTM3U\n#EXTINF:1,\nv_00000.ts\n#EXT-X-ENDLIST\n');
    fs.writeFileSync(path.join(dir, 'audio_original.m3u8'), '#EXTM3U\n#EXTINF:1,\nao_00000.ts\n');
    fs.writeFileSync(path.join(dir, 'audio_accompany.m3u8'), '#EXTM3U\n#EXTINF:1,\naa_00000.ts\n');
    fs.writeFileSync(path.join(dir, 'v_00000.ts'), 'segment-bytes');
    fs.writeFileSync(path.join(dir, 'done'), '');

    const master = await app.inject({ method: 'GET', url: '/hls/123/master.m3u8?vocal=accompany' });
    expect(master.statusCode).toBe(200);
    expect(master.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    expect(master.body).toMatch(/NAME="伴唱".*DEFAULT=YES/);
    expect(master.headers['cache-control']).toBe('no-cache');

    const video = await app.inject({ method: 'GET', url: '/hls/123/video.m3u8' });
    expect(video.statusCode).toBe(200);
    expect(video.headers['content-type']).toContain('application/vnd.apple.mpegurl');
    expect(video.body).toContain('#EXT-X-ENDLIST');

    const seg = await app.inject({ method: 'GET', url: '/hls/123/v_00000.ts' });
    expect(seg.statusCode).toBe(200);
    expect(seg.headers['content-type']).toBe('video/mp2t');
    expect(seg.headers['cache-control']).toContain('max-age=31536000');

    for (const url of [
      '/hls/123/meta.json',
      '/hls/123/done',
      '/hls/123/..%2Fstate.db',
      '/hls/123/..%2F..%2Fstate.db',
      '/hls/123/..%5Cstate.db',
      '/hls/nope/master.m3u8',
      '/hls/123/not-there.ts',
    ]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(404);
    }
    await app.close();
  });
});
