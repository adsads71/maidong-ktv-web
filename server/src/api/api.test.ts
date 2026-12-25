import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../app.js';
import { loadConfig } from '../config.js';
import { ApiError } from '../errors.js';
import { Room } from '../room/room.js';
import { createRoomStore } from '../room/store.js';
import { StreamCache } from '../stream/cache.js';
import type { LibraryService } from '../library/service.js';
import type { LibraryState, Song } from '../types.js';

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
const songB: Song = {
  id: 'b',
  musicno: '1002',
  title: '后来',
  singer: '刘若英',
  category: '国语',
  language: '国语',
  filename: '1002.ts',
  accomp: 2,
};

function makeLibrary(overrides: Partial<LibraryService> = {}): LibraryService {
  const state: LibraryState = { ready: true, syncing: false, progress: 100, message: '曲库就绪', error: null };
  return {
    state: () => ({ ...state }),
    start: async () => {},
    stop: async () => {},
    search: vi.fn(async () => ({ songs: [songA] as any, hasMore: false })),
    hot: vi.fn(async () => ({ songs: [] as any, hasMore: false })),
    getSong: vi.fn(async (id: string) => (id === 'a' ? songA : id === 'b' ? songB : null)),
    sync: vi.fn(async () => ({ started: true })),
    onChange: () => () => {},
    ...overrides,
  };
}

function makeApp(lib: LibraryService = makeLibrary()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-'));
  const config = loadConfig({ DATA_DIR: dir, STATIC_DIR: path.join(dir, 'no-static') });
  const room = new Room({
    store: createRoomStore(path.join(dir, 'state.db')),
    getLibraryState: () => lib.state(),
    prepare: async (song) => ({ url: `/hls/${song.musicno}/master.m3u8`, hasAccompany: true }),
  });
  const app = buildApp({
    config,
    room,
    library: lib,
    pipeline: { hasAccompany: () => false, cache: new StreamCache(path.join(dir, 'cache'), 1024 * 1024) },
  });
  return { app, room, lib };
}

describe('REST API', () => {
  it('returns room state', async () => {
    const { app } = makeApp();
    const res = await app.inject({ method: 'GET', url: '/api/v1/state' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true,
      vocalMode: 'original',
      musicVolume: 85,
      phase: 'idle',
      queueSize: 0,
      seekSeq: 0,
      library: { ready: true },
    });
    await app.close();
  });

  it('queues songs, rejects duplicates and unknown songs (Review Focus #4)', async () => {
    const { app } = makeApp();
    const added = await app.inject({ method: 'POST', url: '/api/v1/queue', payload: { songId: 'a' } });
    expect(added.statusCode).toBe(201);
    expect(added.json()).toMatchObject({ ok: true, message: '点歌成功' });

    const dup = await app.inject({ method: 'POST', url: '/api/v1/queue', payload: { songId: 'a' } });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ ok: false, code: 'ALREADY_QUEUED' });

    const missing = await app.inject({ method: 'POST', url: '/api/v1/queue', payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(missing.json().code).toBe('MISSING_SONG_ID');

    const notFound = await app.inject({ method: 'POST', url: '/api/v1/queue', payload: { songId: 'zzz' } });
    expect(notFound.statusCode).toBe(404);
    expect(notFound.json().code).toBe('SONG_NOT_FOUND');

    const queue = await app.inject({ method: 'GET', url: '/api/v1/queue' });
    expect(queue.json()).toMatchObject({ ok: true, queue: [{ id: 'a' }] });

    const addB = await app.inject({ method: 'POST', url: '/api/v1/queue', payload: { songId: 'b' } });
    expect(addB.statusCode).toBe(201);
    const topCurrent = await app.inject({ method: 'PATCH', url: '/api/v1/queue/a', payload: {} });
    expect(topCurrent.statusCode).toBe(409);
    expect(topCurrent.json().code).toBe('CURRENT_SONG');
    const topB = await app.inject({ method: 'PATCH', url: '/api/v1/queue/b', payload: {} });
    expect(topB.statusCode).toBe(200);
    const unknown = await app.inject({ method: 'DELETE', url: '/api/v1/queue/zzz' });
    expect(unknown.statusCode).toBe(404);
    expect(unknown.json().code).toBe('QUEUE_ITEM_NOT_FOUND');
    await app.close();
  });

  it('enforces same-origin on write requests', async () => {
    const { app } = makeApp();
    const evil = await app.inject({
      method: 'PATCH',
      url: '/api/v1/player/audio',
      payload: { musicVolume: 40 },
      headers: { host: 'ktv.local:8080', origin: 'http://evil.test' },
    });
    expect(evil.statusCode).toBe(403);
    expect(evil.json().code).toBe('BAD_ORIGIN');

    const okRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/player/audio',
      payload: { musicVolume: 40 },
      headers: { host: 'ktv.local:8080', origin: 'http://ktv.local:8080' },
    });
    expect(okRes.statusCode).toBe(200);
    const state = await app.inject({ method: 'GET', url: '/api/v1/state' });
    expect(state.json().musicVolume).toBe(40);
    await app.close();
  });

  it('searches, serves hot songs, and skips the library on empty queries', async () => {
    const lib = makeLibrary();
    const { app } = makeApp(lib);
    const empty = await app.inject({ method: 'GET', url: '/api/v1/songs?q=' });
    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toMatchObject({ ok: true, songs: [], page: 1, pageSize: 20, type: 'song', hasMore: false });
    expect(lib.search).not.toHaveBeenCalled();

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/songs?q=%E6%9C%88%E4%BA%AE&type=song&page=1&pageSize=20',
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      ok: true,
      songs: [{ id: 'a', title: '月亮代表我的心' }],
      hasMore: false,
      page: 1,
      pageSize: 20,
      type: 'song',
    });
    expect(lib.search).toHaveBeenCalledWith({ q: '月亮', type: 'song', page: 1, pageSize: 20 });

    const hot = await app.inject({ method: 'GET', url: '/api/v1/hot' });
    expect(hot.statusCode).toBe(200);
    expect(hot.json()).toMatchObject({ ok: true, songs: [], page: 1, pageSize: 10, hasPrevious: false, hasMore: false });
    expect(lib.hot).toHaveBeenCalledWith({ page: 1, pageSize: 10 });
    await app.close();
  });

  it('returns SongJson-compatible search and hot results', async () => {
    const lib = makeLibrary({ hot: vi.fn(async () => ({ songs: [songA] as any, hasMore: false })) });
    const { app } = makeApp(lib);
    const res = await app.inject({ method: 'GET', url: '/api/v1/songs?q=abc' });
    expect(res.json().songs[0]).toMatchObject({
      id: 'a',
      favorite: false,
      playCount: 0,
      hasOriginal: false,
      hasAccompany: false,
      hasLyric: false,
    });
    const hot = await app.inject({ method: 'GET', url: '/api/v1/hot' });
    expect(hot.json().songs[0]).toMatchObject({ id: 'a', favorite: false, hasOriginal: false });
    await app.close();
  });

  it('maps LIBRARY_NOT_READY errors to 503', async () => {
    const lib = makeLibrary({
      search: vi.fn(async () => {
        throw new ApiError(503, 'LIBRARY_NOT_READY', '曲库正在初始化');
      }),
    });
    const { app } = makeApp(lib);
    const res = await app.inject({ method: 'GET', url: '/api/v1/songs?q=abc' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ ok: false, code: 'LIBRARY_NOT_READY', error: '曲库正在初始化' });
    await app.close();
  });

  it('validates audio, actions, progress and library endpoints', async () => {
    const lib = makeLibrary();
    const { app } = makeApp(lib);

    const missingAudio = await app.inject({ method: 'PATCH', url: '/api/v1/player/audio', payload: {} });
    expect(missingAudio.statusCode).toBe(400);
    expect(missingAudio.json().code).toBe('MISSING_AUDIO_VALUE');
    const badVocal = await app.inject({ method: 'PATCH', url: '/api/v1/player/audio', payload: { vocalMode: 'wat' } });
    expect(badVocal.statusCode).toBe(400);
    expect(badVocal.json().code).toBe('BAD_VOCAL_MODE');
    const badVolume = await app.inject({ method: 'PATCH', url: '/api/v1/player/audio', payload: { musicVolume: 101 } });
    expect(badVolume.statusCode).toBe(400);
    expect(badVolume.json().code).toBe('BAD_VOLUME');
    const okAudio = await app.inject({ method: 'PATCH', url: '/api/v1/player/audio', payload: { musicVolume: 50 } });
    expect(okAudio.statusCode).toBe(200);
    expect(okAudio.json()).toMatchObject({ ok: true, message: '音频设置已更新' });

    const badAction = await app.inject({ method: 'POST', url: '/api/v1/player/actions', payload: { action: 'bogus' } });
    expect(badAction.statusCode).toBe(400);
    expect(badAction.json().code).toBe('BAD_ACTION');
    const noCurrent = await app.inject({ method: 'POST', url: '/api/v1/player/actions', payload: { action: 'seek', position: 10 } });
    expect(noCurrent.statusCode).toBe(400);
    expect(noCurrent.json().code).toBe('NO_CURRENT');

    const badProgress = await app.inject({
      method: 'POST',
      url: '/api/v1/player/progress',
      payload: { epoch: 'x', positionSec: 1, durationSec: 2 },
    });
    expect(badProgress.statusCode).toBe(400);
    expect(badProgress.json().code).toBe('BAD_REQUEST');
    const okProgress = await app.inject({
      method: 'POST',
      url: '/api/v1/player/progress',
      payload: { epoch: 0, positionSec: 1, durationSec: 2 },
    });
    expect(okProgress.statusCode).toBe(200);
    const ended = await app.inject({ method: 'POST', url: '/api/v1/player/ended', payload: { epoch: 0 } });
    expect(ended.statusCode).toBe(200);

    const sync = await app.inject({ method: 'POST', url: '/api/v1/library/sync', payload: { force: true } });
    expect(sync.statusCode).toBe(202);
    expect(sync.json()).toMatchObject({ ok: true, started: true });
    expect(lib.sync).toHaveBeenCalledWith({ force: true });

    const status = await app.inject({ method: 'GET', url: '/api/v1/library/status' });
    expect(status.json()).toMatchObject({ ok: true, library: { ready: true } });
    const health = await app.inject({ method: 'GET', url: '/api/v1/health' });
    expect(health.json()).toMatchObject({ ok: true, library: { ready: true } });
    await app.close();
  });

  it('maps malformed json bodies to BAD_REQUEST', async () => {
    const { app } = makeApp();
    const bad = await app.inject({
      method: 'POST',
      url: '/api/v1/queue',
      headers: { 'content-type': 'application/json' },
      payload: '{bad',
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    await app.close();
  });
});
