import { renderToString } from 'preact-render-to-string';
import { describe, expect, it } from 'vitest';
import { RemotePage } from './RemotePage';
import { roomStore } from '../state/store';
import type { RoomSnapshot, SongJson } from '../types';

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

const baseState = (overrides: Partial<RoomSnapshot> = {}): RoomSnapshot => ({
  stateVersion: 1,
  epoch: 1,
  seekSeq: 0,
  current: song,
  next: null,
  queue: [],
  queueSize: 0,
  playing: true,
  phase: 'ready',
  error: null,
  positionSec: 0,
  durationSec: 0,
  streamUrl: '/hls/1001/master.m3u8',
  hasAccompany: true,
  vocalMode: 'original',
  musicVolume: 85,
  library: { ready: true, syncing: false, progress: 100, message: '曲库就绪', error: null },
  ...overrides,
});

describe('RemotePage', () => {
  it('renders remote controls, tabs and now playing info', () => {
    roomStore.setState(baseState({ queue: [song], queueSize: 1 }));
    roomStore.setConnected(true);
    const html = renderToString(<RemotePage />);
    expect(html).toContain('月亮代表我的心');
    expect(html).toContain('已点');
    expect(html).toContain('原唱');
    expect(html).toContain('伴唱');
    expect(html).toContain('切歌');
    expect(html).toContain('重唱');
  });

  it('shows the gate card while the library is not ready', () => {
    roomStore.setState(
      baseState({ library: { ready: false, syncing: true, progress: 42, message: '正在初始化曲库', error: null } }),
    );
    roomStore.setConnected(true);
    const html = renderToString(<RemotePage />);
    expect(html).toContain('曲库初始化中');
    expect(html).toContain('42%');
  });

  it('shows the reconnect banner when disconnected', () => {
    roomStore.setState(baseState());
    roomStore.setConnected(false);
    const html = renderToString(<RemotePage />);
    expect(html).toContain('连接中断，正在重新连接');
  });

  it('shows library errors with a retry button in the gate and when an update fails on an existing library', () => {
    roomStore.setState(
      baseState({
        library: { ready: false, syncing: false, progress: 30, message: '正在初始化曲库', error: '曲库同步失败或无可用文件' },
      }),
    );
    roomStore.setConnected(true);
    const gateHtml = renderToString(<RemotePage />);
    expect(gateHtml).toContain('曲库同步失败或无可用文件');
    expect(gateHtml).toContain('重试');

    roomStore.setState(
      baseState({
        library: { ready: true, syncing: false, progress: 50, message: '正在初始化曲库', error: '曲库同步失败或无可用文件' },
      }),
    );
    const readyHtml = renderToString(<RemotePage />);
    expect(readyHtml).toContain('曲库更新失败');
    expect(readyHtml).toContain('重试');
  });
});
