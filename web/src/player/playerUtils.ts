import type { LibraryState, VocalMode } from '../types';

export function formatTime(sec: number | null | undefined): string {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return '0:00';
  const total = Math.floor(sec);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

export function buildStreamUrl(streamUrl: string, vocal: VocalMode): string {
  const separator = streamUrl.includes('?') ? '&' : '?';
  return `${streamUrl}${separator}vocal=${vocal}`;
}

export function clampSeek(positionSec: number, durationSec: number): number {
  const position = Number.isFinite(positionSec) ? Math.max(0, positionSec) : 0;
  if (Number.isFinite(durationSec) && durationSec > 0) return Math.min(position, durationSec);
  return position;
}

export function pickAudioTrackIndex(tracks: Array<{ name?: string }>, mode: VocalMode): number {
  if (!tracks.length) return 0;
  const index = tracks.findIndex((track) => {
    const name = track.name ?? '';
    if (mode === 'accompany') return name.includes('伴');
    return name.includes('原');
  });
  if (index >= 0) return index;
  return mode === 'accompany' ? Math.min(1, tracks.length - 1) : 0;
}

export type AudioSwitch =
  | { kind: 'inplace'; index: number }
  | { kind: 'reload'; vocal: VocalMode };

export function chooseAudioSwitch(
  tracks: Array<{ name?: string }> | null | undefined,
  mode: VocalMode,
): AudioSwitch {
  if (tracks && tracks.length >= 2) {
    return { kind: 'inplace', index: pickAudioTrackIndex(tracks, mode) };
  }
  return { kind: 'reload', vocal: mode };
}

export function libraryViewState(lib: LibraryState): 'gate' | 'updating' | 'ready' {
  if (!lib.ready) return 'gate';
  if (lib.syncing) return 'updating';
  return 'ready';
}
