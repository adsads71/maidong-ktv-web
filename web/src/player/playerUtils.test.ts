import { describe, expect, it } from 'vitest';
import {
  buildStreamUrl,
  chooseAudioSwitch,
  clampSeek,
  formatTime,
  libraryViewState,
  pickAudioTrackIndex,
} from './playerUtils';

describe('playerUtils', () => {
  it('formats times safely', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65.4)).toBe('1:05');
    expect(formatTime(-3)).toBe('0:00');
    expect(formatTime(NaN)).toBe('0:00');
    expect(formatTime(Infinity)).toBe('0:00');
  });

  it('appends vocal to stream urls', () => {
    expect(buildStreamUrl('/hls/123/master.m3u8', 'accompany')).toBe('/hls/123/master.m3u8?vocal=accompany');
    expect(buildStreamUrl('/hls/1/master.m3u8?x=1', 'original')).toBe('/hls/1/master.m3u8?x=1&vocal=original');
  });

  it('clamps seek positions', () => {
    expect(clampSeek(300, 200)).toBe(200);
    expect(clampSeek(-5, 200)).toBe(0);
    expect(clampSeek(50, NaN)).toBe(50);
    expect(clampSeek(NaN, 100)).toBe(0);
  });

  it('picks audio track by name and falls back by order', () => {
    const tracks = [{ name: '原唱' }, { name: '伴唱' }];
    expect(pickAudioTrackIndex(tracks, 'original')).toBe(0);
    expect(pickAudioTrackIndex(tracks, 'accompany')).toBe(1);
    expect(pickAudioTrackIndex([{ name: 'a' }, { name: 'b' }], 'accompany')).toBe(1);
    expect(pickAudioTrackIndex([{ name: '仅一条' }], 'accompany')).toBe(0);
    expect(pickAudioTrackIndex([], 'accompany')).toBe(0);
  });

  it('chooses reload strategy when audio tracks are unavailable (native HLS)', () => {
    expect(chooseAudioSwitch([{ name: '原唱' }, { name: '伴唱' }], 'accompany')).toEqual({ kind: 'inplace', index: 1 });
    expect(chooseAudioSwitch(null, 'original')).toEqual({ kind: 'reload', vocal: 'original' });
    expect(chooseAudioSwitch([{ name: '原唱' }], 'accompany')).toEqual({ kind: 'reload', vocal: 'accompany' });
  });

  it('maps library state to view state', () => {
    const base = { ready: true, syncing: false, progress: 100, message: '', error: null };
    expect(libraryViewState({ ...base, ready: false, syncing: true, progress: 30 })).toBe('gate');
    expect(libraryViewState({ ...base, syncing: true, progress: 30 })).toBe('updating');
    expect(libraryViewState(base)).toBe('ready');
  });
});
