import { ApiError } from '../errors.js';
import type { LibraryState, Phase, RoomSnapshot, Song, VocalMode } from '../types.js';
import { toSongJson } from '../types.js';
import type { PersistedRoom, RoomStore } from './store.js';

export interface RoomOptions {
  store: RoomStore;
  getLibraryState: () => LibraryState;
  prepare: (song: Song) => Promise<{ url: string; hasAccompany: boolean }>;
  /** Stops any in-flight stream preparation (wired to pipeline.cancel in index.ts). */
  cancelPrepare?: () => void;
  log?: (message: string) => void;
}

export type RoomAction = 'pause' | 'resume' | 'next' | 'replay' | 'seek';

const DEFAULT_MUSIC_VOLUME = 85;
const DEFAULT_VOCAL_MODE: VocalMode = 'original';

function sanitizePersisted(saved: Partial<PersistedRoom> | null | undefined): PersistedRoom {
  const rawQueue = Array.isArray(saved?.queue) ? saved!.queue : [];
  const queue: Song[] = [];
  for (const raw of rawQueue) {
    if (!raw || typeof raw !== 'object') continue;
    const song = raw as Partial<Song>;
    if (typeof song.id !== 'string' || !song.id) continue;
    const accomp = Number(song.accomp);
    queue.push({
      id: song.id,
      musicno: typeof song.musicno === 'string' && song.musicno ? song.musicno : song.id,
      title: typeof song.title === 'string' ? song.title : '',
      singer: typeof song.singer === 'string' ? song.singer : '',
      category: typeof song.category === 'string' ? song.category : '',
      language: typeof song.language === 'string' ? song.language : '',
      filename: typeof song.filename === 'string' ? song.filename : null,
      accomp: Number.isFinite(accomp) ? accomp : 0,
    });
  }
  const vocalMode: VocalMode = saved?.vocalMode === 'accompany' ? 'accompany' : DEFAULT_VOCAL_MODE;
  const rawVolume = saved?.musicVolume;
  const musicVolume =
    typeof rawVolume === 'number' && Number.isInteger(rawVolume) && rawVolume >= 0 && rawVolume <= 100
      ? rawVolume
      : DEFAULT_MUSIC_VOLUME;
  return { queue, vocalMode, musicVolume };
}

export class Room {
  private queue: Song[] = [];
  private vocalMode: VocalMode = DEFAULT_VOCAL_MODE;
  private musicVolume = DEFAULT_MUSIC_VOLUME;
  private stateVersion = 0;
  private epoch = 0;
  private seekSeq = 0;
  private playing = false;
  private phase: Phase = 'idle';
  private error: string | null = null;
  private positionSec = 0;
  private durationSec = 0;
  private streamUrl: string | null = null;
  private hasAccompany = false;
  private jobId = 0;
  private readonly listeners = new Set<(snapshot: RoomSnapshot) => void>();

  constructor(private readonly opts: RoomOptions) {}

  private get current(): Song | null {
    return this.queue[0] ?? null;
  }

  snapshot(): RoomSnapshot {
    const queue = this.queue.map(toSongJson);
    return {
      stateVersion: this.stateVersion,
      epoch: this.epoch,
      seekSeq: this.seekSeq,
      current: queue[0] ?? null,
      next: queue[1] ?? null,
      queue,
      queueSize: queue.length,
      playing: this.playing,
      phase: this.phase,
      error: this.error,
      positionSec: this.positionSec,
      durationSec: this.durationSec,
      streamUrl: this.streamUrl,
      hasAccompany: this.hasAccompany,
      vocalMode: this.vocalMode,
      musicVolume: this.musicVolume,
      library: this.opts.getLibraryState(),
    };
  }

  subscribe(listener: (snapshot: RoomSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.snapshot();
    for (const listener of this.listeners) listener(snap);
  }

  private persist(): void {
    this.stateVersion += 1;
    this.opts.store.save({
      queue: this.queue.map((song) => ({ ...song })),
      vocalMode: this.vocalMode,
      musicVolume: this.musicVolume,
    });
    this.emit();
  }

  start(): void {
    const sanitized = sanitizePersisted(this.opts.store.load());
    this.queue = sanitized.queue;
    this.vocalMode = sanitized.vocalMode;
    this.musicVolume = sanitized.musicVolume;
    if (this.queue.length > 0) {
      this.epoch += 1;
      this.playing = false;
      this.error = null;
      this.startPrepare();
    } else {
      this.phase = 'idle';
      this.playing = false;
    }
  }

  private startPrepare(): void {
    const song = this.current;
    this.jobId += 1;
    const jobId = this.jobId;
    if (!song) {
      this.phase = 'idle';
      return;
    }
    this.phase = 'preparing';
    this.error = null;
    this.streamUrl = null;
    this.hasAccompany = false;
    this.positionSec = 0;
    this.durationSec = 0;
    try {
      this.opts.cancelPrepare?.();
    } catch {
      /* ignore cancellation errors */
    }

    let pending: Promise<{ url: string; hasAccompany: boolean }>;
    try {
      pending = Promise.resolve(this.opts.prepare({ ...song }));
    } catch (error) {
      pending = Promise.reject(error);
    }
    void pending
      .then((result) => {
        if (jobId !== this.jobId) return;
        const current = this.current;
        if (!current || current.id !== song.id) return;
        this.phase = 'ready';
        this.streamUrl = result.url;
        this.hasAccompany = result.hasAccompany;
        this.error = null;
        this.emit();
      })
      .catch((error: unknown) => {
        if (jobId !== this.jobId) return;
        const current = this.current;
        if (!current || current.id !== song.id) return;
        const message = error instanceof Error ? error.message : String(error);
        this.opts.log?.(`prepare failed for ${song.id}: ${message}`);
        this.phase = 'error';
        this.error = message;
        this.playing = false;
        this.emit();
      });
  }

  addSong(song: Song): void {
    if (this.queue.some((item) => item.id === song.id)) {
      throw new ApiError(409, 'ALREADY_QUEUED', '歌曲已在已点列表中');
    }
    const wasEmpty = this.queue.length === 0;
    this.queue.push({ ...song });
    if (wasEmpty) {
      this.epoch += 1;
      this.playing = true;
      this.error = null;
      this.startPrepare();
    }
    this.persist();
  }

  topSong(id: string): void {
    const index = this.queue.findIndex((item) => item.id === id);
    if (index < 0) throw new ApiError(404, 'QUEUE_ITEM_NOT_FOUND', '已点歌曲不存在');
    if (index === 0) throw new ApiError(409, 'CURRENT_SONG', '正在播放的歌曲不能修改');
    if (index > 1) {
      const [song] = this.queue.splice(index, 1);
      if (song) this.queue.splice(1, 0, song);
    }
    this.persist();
  }

  removeSong(id: string): void {
    const index = this.queue.findIndex((item) => item.id === id);
    if (index < 0) throw new ApiError(404, 'QUEUE_ITEM_NOT_FOUND', '已点歌曲不存在');
    if (index === 0) throw new ApiError(409, 'CURRENT_SONG', '正在播放的歌曲不能修改');
    this.queue.splice(index, 1);
    this.persist();
  }

  private advance(): void {
    if (this.queue.length <= 1) {
      this.queue = [];
      this.epoch += 1;
      this.jobId += 1;
      this.playing = false;
      this.phase = 'idle';
      this.error = null;
      this.positionSec = 0;
      this.durationSec = 0;
      this.streamUrl = null;
      this.hasAccompany = false;
      try {
        this.opts.cancelPrepare?.();
      } catch {
        /* ignore cancellation errors */
      }
      this.persist();
      return;
    }
    this.queue.shift();
    this.epoch += 1;
    this.playing = true;
    this.error = null;
    this.startPrepare();
    this.persist();
  }

  action(action: RoomAction, positionSec?: number): void {
    switch (action) {
      case 'next':
        this.advance();
        return;
      case 'pause':
      case 'resume': {
        if (!this.current) throw new ApiError(400, 'NO_CURRENT', '当前没有播放中的歌曲');
        this.playing = action === 'resume';
        this.persist();
        return;
      }
      case 'replay': {
        if (!this.current) throw new ApiError(400, 'NO_CURRENT', '当前没有播放中的歌曲');
        this.epoch += 1;
        this.positionSec = 0;
        this.durationSec = 0;
        this.playing = true;
        this.error = null;
        if (this.phase === 'error' || this.phase === 'idle') this.startPrepare();
        this.persist();
        return;
      }
      case 'seek': {
        if (!this.current) throw new ApiError(400, 'NO_CURRENT', '当前没有播放中的歌曲');
        if (typeof positionSec !== 'number' || !Number.isFinite(positionSec) || positionSec < 0) {
          throw new ApiError(400, 'BAD_POSITION', '播放位置无效');
        }
        if (this.phase !== 'ready') throw new ApiError(409, 'NOT_READY', '歌曲尚未就绪');
        this.positionSec = this.durationSec > 0 ? Math.min(positionSec, this.durationSec) : positionSec;
        this.seekSeq += 1;
        this.persist();
        return;
      }
      default:
        throw new ApiError(400, 'BAD_ACTION', '不支持的播放操作');
    }
  }

  setAudio(input: { vocalMode?: VocalMode; musicVolume?: number }): void {
    const hasVocal = input.vocalMode !== undefined;
    const hasVolume = input.musicVolume !== undefined;
    if (!hasVocal && !hasVolume) throw new ApiError(400, 'MISSING_AUDIO_VALUE', '缺少音频参数');
    if (hasVocal && input.vocalMode !== 'original' && input.vocalMode !== 'accompany') {
      throw new ApiError(400, 'BAD_VOCAL_MODE', '原伴唱参数无效');
    }
    if (
      hasVolume &&
      (typeof input.musicVolume !== 'number' ||
        !Number.isInteger(input.musicVolume) ||
        input.musicVolume < 0 ||
        input.musicVolume > 100)
    ) {
      throw new ApiError(400, 'BAD_VOLUME', '音量必须在 0 到 100 之间');
    }
    if (hasVocal) this.vocalMode = input.vocalMode as VocalMode;
    if (hasVolume) this.musicVolume = input.musicVolume as number;
    this.persist();
  }

  progress(epoch: number, positionSec: number, durationSec: number): void {
    if (epoch !== this.epoch) return;
    if (typeof positionSec === 'number' && Number.isFinite(positionSec) && positionSec >= 0) {
      this.positionSec = positionSec;
    }
    if (typeof durationSec === 'number' && Number.isFinite(durationSec) && durationSec > 0) {
      this.durationSec = durationSec;
    }
    this.emit();
  }

  ended(epoch: number): void {
    if (epoch !== this.epoch) return;
    this.advance();
  }

  streamFailed(musicno: string, message: string): void {
    if (!this.current || this.current.musicno !== musicno) return;
    if (this.phase !== 'ready') return;
    this.phase = 'error';
    this.error = message;
    this.playing = false;
    this.emit();
  }

  async stop(): Promise<void> {
    this.jobId += 1;
    this.listeners.clear();
  }
}
