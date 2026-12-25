import { describe, expect, it, vi } from 'vitest';
import { Room } from './room.js';
import type { Song, LibraryState } from '../types.js';
import { toSongJson } from '../types.js';

const lib = (): LibraryState => ({ ready: true, syncing: false, progress: 100, message: '', error: null });
const song = (id: string): Song => ({
  id,
  musicno: id,
  title: '歌' + id,
  singer: '歌手',
  category: '国语',
  language: '国语',
  filename: id + '.ts',
  accomp: 0,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: any) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(saved: any = null) {
  const store = { load: () => saved, save: vi.fn() };
  const prepares: Array<{
    song: Song;
    d: ReturnType<typeof deferred<{ url: string; hasAccompany: boolean }>>;
  }> = [];
  const room = new Room({
    store,
    getLibraryState: lib,
    prepare: (s) => {
      const d = deferred<{ url: string; hasAccompany: boolean }>();
      prepares.push({ song: s, d });
      return d.promise;
    },
  });
  return { room, store, prepares };
}

describe('Room', () => {
  it('queues and plays songs; duplicate add is rejected; top/remove rules', async () => {
    const { room, prepares } = setup();
    expect(room.snapshot()).toMatchObject({
      phase: 'idle',
      playing: false,
      epoch: 0,
      seekSeq: 0,
      queueSize: 0,
      vocalMode: 'original',
      musicVolume: 85,
      stateVersion: 0,
    });

    room.addSong(song('a'));
    expect(room.snapshot()).toMatchObject({ phase: 'preparing', playing: true, epoch: 1, queueSize: 1 });
    prepares[0]!.d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    expect(room.snapshot()).toMatchObject({
      streamUrl: '/hls/a/master.m3u8',
      hasAccompany: true,
      playing: true,
    });

    room.addSong(song('b'));
    room.addSong(song('c'));
    expect(room.snapshot().next?.id).toBe('b');
    expect(() => room.addSong(song('b'))).toThrowError(
      expect.objectContaining({ code: 'ALREADY_QUEUED', status: 409 }),
    );
    room.topSong('c');
    expect(room.snapshot().queue.map((s) => s.id)).toEqual(['a', 'c', 'b']);
    expect(() => room.topSong('a')).toThrowError(expect.objectContaining({ code: 'CURRENT_SONG' }));
    expect(() => room.topSong('z')).toThrowError(
      expect.objectContaining({ code: 'QUEUE_ITEM_NOT_FOUND', status: 404 }),
    );
    expect(() => room.removeSong('a')).toThrowError(expect.objectContaining({ code: 'CURRENT_SONG' }));
    expect(() => room.removeSong('z')).toThrowError(
      expect.objectContaining({ code: 'QUEUE_ITEM_NOT_FOUND' }),
    );
    room.removeSong('c');
    expect(room.snapshot().queue.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('ignores a stale prepare result after the user skipped ahead', async () => {
    const { room, prepares } = setup();
    room.addSong(song('a'));
    room.addSong(song('b'));
    room.action('next');
    expect(room.snapshot().current?.id).toBe('b');
    prepares[0]!.d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(room.snapshot()).toMatchObject({
      current: toSongJson(song('b')),
      phase: 'preparing',
      streamUrl: null,
      epoch: 2,
    });
    prepares[1]!.d.resolve({ url: '/hls/b/master.m3u8', hasAccompany: false });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    expect(room.snapshot().streamUrl).toBe('/hls/b/master.m3u8');
    expect(room.snapshot().hasAccompany).toBe(false);
  });

  it('advances on ended only for the current epoch and goes idle when the queue drains', async () => {
    const { room, prepares } = setup();
    room.addSong(song('a'));
    room.addSong(song('b'));
    prepares[0]!.d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: false });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));

    room.ended(999);
    expect(room.snapshot().current?.id).toBe('a');

    room.ended(room.snapshot().epoch);
    expect(room.snapshot()).toMatchObject({ phase: 'preparing', playing: true, epoch: 2 });
    expect(room.snapshot().current?.id).toBe('b');
    prepares[1]!.d.resolve({ url: '/hls/b/master.m3u8', hasAccompany: false });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));

    room.action('next');
    expect(room.snapshot()).toMatchObject({
      phase: 'idle',
      playing: false,
      current: null,
      next: null,
      queue: [],
      queueSize: 0,
      streamUrl: null,
      hasAccompany: false,
    });
  });

  it('bumps seekSeq only on seek and not on progress reports', async () => {
    const { room, prepares } = setup();
    room.addSong(song('a'));
    prepares[0]!.d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    room.action('seek', 30);
    expect(room.snapshot()).toMatchObject({ positionSec: 30, seekSeq: 1 });
    const versionBefore = room.snapshot().stateVersion;
    room.progress(room.snapshot().epoch, 35, 200);
    expect(room.snapshot()).toMatchObject({ positionSec: 35, durationSec: 200, seekSeq: 1 });
    expect(room.snapshot().stateVersion).toBe(versionBefore);
    expect(() => room.action('seek', NaN)).toThrowError(expect.objectContaining({ code: 'BAD_POSITION' }));
    room.action('seek', 999);
    expect(room.snapshot().positionSec).toBe(200);
  });

  it('handles replay, pause/resume, prepare failure and streamFailed', async () => {
    const { room, prepares } = setup();
    expect(() => room.action('pause')).toThrowError(expect.objectContaining({ code: 'NO_CURRENT' }));
    expect(() => room.action('replay')).toThrowError(expect.objectContaining({ code: 'NO_CURRENT' }));
    expect(() => room.action('seek', 1)).toThrowError(expect.objectContaining({ code: 'NO_CURRENT' }));
    expect(() => room.action('bogus' as any)).toThrowError(expect.objectContaining({ code: 'BAD_ACTION' }));

    room.addSong(song('a'));
    expect(() => room.action('seek', 1)).toThrowError(expect.objectContaining({ code: 'NOT_READY' }));
    prepares[0]!.d.reject(new Error('boom'));
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('error'));
    expect(room.snapshot()).toMatchObject({ error: 'boom', playing: false, current: { id: 'a' } });

    room.action('replay');
    expect(room.snapshot().phase).toBe('preparing');
    expect(prepares).toHaveLength(2);
    prepares[1]!.d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));

    room.action('pause');
    expect(room.snapshot().playing).toBe(false);
    room.action('resume');
    expect(room.snapshot().playing).toBe(true);

    const epoch = room.snapshot().epoch;
    room.progress(epoch, 30, 200);
    room.action('replay');
    expect(room.snapshot()).toMatchObject({ epoch: epoch + 1, positionSec: 0, playing: true, phase: 'ready' });
    expect(room.snapshot().streamUrl).toBe('/hls/a/master.m3u8');
    expect(prepares).toHaveLength(2);

    room.streamFailed('other', 'ignored');
    expect(room.snapshot().phase).toBe('ready');
    room.streamFailed('a', '网络中断');
    expect(room.snapshot()).toMatchObject({ phase: 'error', error: '网络中断', playing: false });
  });

  it('validates audio settings and persists them', () => {
    const { room, store } = setup();
    expect(() => room.setAudio({})).toThrowError(expect.objectContaining({ code: 'MISSING_AUDIO_VALUE' }));
    expect(() => room.setAudio({ vocalMode: 'x' as any })).toThrowError(
      expect.objectContaining({ code: 'BAD_VOCAL_MODE' }),
    );
    expect(() => room.setAudio({ musicVolume: 101 })).toThrowError(
      expect.objectContaining({ code: 'BAD_VOLUME' }),
    );
    room.setAudio({ vocalMode: 'accompany', musicVolume: 40 });
    expect(room.snapshot()).toMatchObject({ vocalMode: 'accompany', musicVolume: 40 });
    expect(store.save).toHaveBeenLastCalledWith({ queue: [], vocalMode: 'accompany', musicVolume: 40 });
  });

  it('restores a saved queue and audio settings without auto-playing', async () => {
    const { room, prepares } = setup({
      queue: [song('a'), song('b')],
      vocalMode: 'accompany',
      musicVolume: 50,
    });
    room.start();
    expect(room.snapshot()).toMatchObject({
      current: toSongJson(song('a')),
      next: toSongJson(song('b')),
      vocalMode: 'accompany',
      musicVolume: 50,
      playing: false,
      phase: 'preparing',
      epoch: 1,
    });
    expect(prepares[0]!.song.id).toBe('a');
    prepares[0]!.d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    expect(room.snapshot().playing).toBe(false);
    expect(room.snapshot().streamUrl).toBe('/hls/a/master.m3u8');
  });

  it('treats corrupt persisted state as defaults and still starts', () => {
    const { room } = setup({ queue: 'bad', vocalMode: 'x', musicVolume: 999 });
    room.start();
    expect(room.snapshot()).toMatchObject({
      queue: [],
      current: null,
      phase: 'idle',
      vocalMode: 'original',
      musicVolume: 85,
    });
  });

  it('calls cancelPrepare before each prepare and when the queue drains to idle (Critical #3)', async () => {
    const cancelPrepare = vi.fn();
    const store = { load: () => null, save: vi.fn() };
    const prepares: Array<{ song: Song; d: ReturnType<typeof deferred<{ url: string; hasAccompany: boolean }>> }> = [];
    const room = new Room({
      store,
      getLibraryState: lib,
      cancelPrepare,
      prepare: (s) => {
        const d = deferred<{ url: string; hasAccompany: boolean }>();
        prepares.push({ song: s, d });
        return d.promise;
      },
    });

    room.addSong(song('a'));
    expect(cancelPrepare).toHaveBeenCalledTimes(1);
    prepares[0]!.d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));

    room.addSong(song('b'));
    room.action('next');
    expect(cancelPrepare).toHaveBeenCalledTimes(2);
    prepares[1]!.d.resolve({ url: '/hls/b/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));

    room.action('next');
    expect(cancelPrepare).toHaveBeenCalledTimes(3);
    expect(room.snapshot().phase).toBe('idle');
  });

  it('notifies subscribers on state changes', async () => {
    const { room, prepares } = setup();
    const seen: string[] = [];
    const unsubscribe = room.subscribe((snap) => seen.push(snap.phase));
    room.addSong(song('a'));
    prepares[0]!.d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    expect(seen).toContain('preparing');
    expect(seen).toContain('ready');
    unsubscribe();
    const count = seen.length;
    room.action('pause');
    expect(seen.length).toBe(count);
  });
});
