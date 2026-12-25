// @vitest-environment happy-dom
import { render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const apiMocks = vi.hoisted(() => ({
  reportProgress: vi.fn(async (_epoch: number, _positionSec: number, _durationSec: number) => {}),
  reportEnded: vi.fn(async (_epoch: number) => {}),
  patchAudio: vi.fn(async () => {}),
  playerAction: vi.fn(async () => {}),
  seekTo: vi.fn(async () => {}),
  triggerLibrarySync: vi.fn(async () => ({ started: true })),
  addToQueue: vi.fn(async () => {}),
  topQueue: vi.fn(async () => {}),
  removeQueue: vi.fn(async () => {}),
  getHot: vi.fn(async () => ({ ok: true, songs: [], page: 1, pageSize: 10, hasPrevious: false, hasMore: false })),
  searchSongs: vi.fn(async () => ({ ok: true, songs: [], page: 1, pageSize: 20, type: 'song', hasMore: false })),
}));

const hlsState = vi.hoisted(() => {
  class FakeHls {
    static supported = false;
    static isSupported() {
      return FakeHls.supported;
    }
    static Events = { MANIFEST_PARSED: 'hlsManifestParsed', ERROR: 'hlsError' };
    static ErrorTypes = { MEDIA_ERROR: 'mediaError', NETWORK_ERROR: 'networkError' };
    static instances: FakeHls[] = [];
    handlers: Record<string, Array<(event: string, data: any) => void>> = {};
    audioTracks: Array<{ name: string }> = [{ name: '原唱' }, { name: '伴唱' }];
    audioTrack = 0;
    loadSource = vi.fn();
    attachMedia = vi.fn();
    destroy = vi.fn();
    recoverMediaError = vi.fn();
    startLoad = vi.fn();
    constructor() {
      FakeHls.instances.push(this);
    }
    on(event: string, cb: (evt: string, data: any) => void) {
      (this.handlers[event] ||= []).push(cb);
    }
    emit(event: string, data: unknown = {}) {
      for (const cb of this.handlers[event] || []) cb(event, data);
    }
  }
  return { FakeHls };
});

vi.mock('hls.js', () => ({ default: hlsState.FakeHls }));
vi.mock('../api', () => apiMocks);

import { PlayerPage } from './PlayerPage';
import { roomStore } from '../state/store';
import type { RoomSnapshot, SongJson } from '../types';

const { FakeHls } = hlsState;

const song: SongJson = {
  id: 'a',
  musicno: '1001',
  title: '月亮代表我的心',
  singer: '邓丽君',
  category: '国语',
  language: '国语',
  filename: '1001.ts',
  accomp: 0,
  favorite: false,
  playCount: 0,
  hasOriginal: false,
  hasAccompany: false,
  hasLyric: false,
};

function snapshot(overrides: Partial<RoomSnapshot> = {}): RoomSnapshot {
  return {
    stateVersion: 1,
    epoch: 7,
    seekSeq: 0,
    current: song,
    next: null,
    queue: [song],
    queueSize: 1,
    playing: true,
    phase: 'ready',
    error: null,
    positionSec: 0,
    durationSec: 180,
    streamUrl: '/hls/1001/master.m3u8',
    hasAccompany: true,
    vocalMode: 'original',
    musicVolume: 85,
    library: { ready: true, syncing: false, progress: 100, message: '曲库就绪', error: null },
    ...overrides,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 50));

describe('PlayerPage lifecycle', () => {
  let container: HTMLElement;
  const playMock = vi.fn(() => Promise.resolve());
  const pauseMock = vi.fn();
  const loadMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    FakeHls.supported = false;
    FakeHls.instances.length = 0;
    roomStore.setConnected(true);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(playMock);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pauseMock);
    vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(loadMock);
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    render(null, container);
    container.remove();
    vi.restoreAllMocks();
  });

  // NOTE: must run first: roomStore starts with state = null.
  it('keeps the video mounted from the loading screen and reports progress and ended once state arrives', async () => {
    expect(roomStore.get().state).toBeNull();
    await act(() => {
      render(<PlayerPage />, container);
    });
    const video = container.querySelector('video');
    expect(video).not.toBeNull();

    await act(() => {
      roomStore.setState(snapshot({ epoch: 7 }));
    });
    await flush();
    expect(container.querySelector('video')).toBe(video);
    expect(playMock).toHaveBeenCalled();

    apiMocks.reportProgress.mockClear();
    apiMocks.reportEnded.mockClear();
    video!.dispatchEvent(new Event('timeupdate'));
    await flush();
    expect(apiMocks.reportProgress).toHaveBeenCalled();
    expect(apiMocks.reportProgress.mock.calls[0]![0]).toBe(7);

    video!.dispatchEvent(new Event('ended'));
    await flush();
    expect(apiMocks.reportEnded).toHaveBeenCalledWith(7);
  });

  it('retries reportEnded until the server accepts it', async () => {
    apiMocks.reportEnded
      .mockReset()
      .mockRejectedValueOnce(new Error('net'))
      .mockRejectedValueOnce(new Error('net'))
      .mockImplementation(async () => {});
    await act(() => {
      roomStore.setState(snapshot({ epoch: 11 }));
      render(<PlayerPage />, container);
    });
    await flush();
    const video = container.querySelector('video')!;
    video.dispatchEvent(new Event('ended'));
    await vi.waitFor(() => expect(apiMocks.reportEnded).toHaveBeenCalledTimes(3), { timeout: 3000 });
    expect(apiMocks.reportEnded.mock.calls.every((call) => call[0] === 11)).toBe(true);
  });

  it('surfaces fatal hls errors with a retry button that restarts playback', async () => {
    FakeHls.supported = true;
    await act(() => {
      roomStore.setState(snapshot({ epoch: 12 }));
      render(<PlayerPage />, container);
    });
    await flush();
    expect(FakeHls.instances.length).toBeGreaterThan(0);
    const hls = FakeHls.instances[FakeHls.instances.length - 1]!;
    await act(() => {
      hls.emit(FakeHls.Events.ERROR, { fatal: true, type: 'networkError', details: 'manifestLoadError' });
    });
    await flush();
    expect(container.textContent).toContain('播放出错');
    const retry = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === '重试');
    expect(retry).toBeTruthy();
    const before = FakeHls.instances.length;
    await act(() => {
      retry!.click();
    });
    await flush();
    expect(FakeHls.instances.length).toBe(before + 1);
  });

  it('shows library update errors even when the old library is still usable', async () => {
    await act(() => {
      roomStore.setState(
        snapshot({
          epoch: 13,
          library: { ready: true, syncing: false, progress: 50, message: '', error: '曲库同步失败或无可用文件' },
        }),
      );
      render(<PlayerPage />, container);
    });
    await flush();
    expect(container.textContent).toContain('曲库更新失败');
    expect(container.textContent).toContain('曲库同步失败或无可用文件');
    const retry = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('重试'));
    expect(retry).toBeTruthy();
    apiMocks.triggerLibrarySync.mockClear();
    await act(() => {
      retry!.click();
    });
    expect(apiMocks.triggerLibrarySync).toHaveBeenCalled();
  });
});
