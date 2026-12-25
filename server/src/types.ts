export interface Song {
  id: string;
  musicno: string;
  title: string;
  singer: string;
  category: string;
  language: string;
  filename: string | null;
  accomp: number;
}

export interface SongJson extends Song {
  favorite: boolean;
  playCount: number;
  hasOriginal: boolean;
  hasAccompany: boolean;
  hasLyric: boolean;
}

export interface LibraryState {
  ready: boolean;
  syncing: boolean;
  progress: number;
  message: string;
  error: string | null;
}

export type Phase = 'idle' | 'preparing' | 'ready' | 'error';

export type VocalMode = 'original' | 'accompany';

export interface RoomSnapshot {
  stateVersion: number;
  epoch: number;
  seekSeq: number;
  current: SongJson | null;
  next: SongJson | null;
  queue: SongJson[];
  queueSize: number;
  playing: boolean;
  phase: Phase;
  error: string | null;
  positionSec: number;
  durationSec: number;
  streamUrl: string | null;
  hasAccompany: boolean;
  vocalMode: VocalMode;
  musicVolume: number;
  library: LibraryState;
}

export function toSongJson(song: Song): SongJson {
  return {
    ...song,
    favorite: false,
    playCount: 0,
    hasOriginal: false,
    hasAccompany: false,
    hasLyric: false,
  };
}
