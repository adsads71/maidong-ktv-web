import type { FastifyInstance } from 'fastify';
import { ApiError } from '../errors.js';
import type { LibraryService } from '../library/service.js';
import type { Room } from '../room/room.js';
import { toSongJson, type VocalMode } from '../types.js';

export interface ApiRouteDeps {
  room: Room;
  library: LibraryService;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function intParam(value: unknown, fallback: number): number {
  if (typeof value !== 'string' || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.trunc(parsed) : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function bodyObject(body: unknown): Record<string, unknown> {
  return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
}

export function registerApiRoutes(app: FastifyInstance, deps: ApiRouteDeps): void {
  app.get('/api/v1/state', async () => ({ ok: true, ...deps.room.snapshot() }));

  app.get('/api/v1/songs', async (request) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const q = typeof query.q === 'string' ? query.q.trim() : '';
    const type: 'song' | 'singer' = String(query.type ?? '').toLowerCase() === 'singer' ? 'singer' : 'song';
    const page = Math.max(1, intParam(query.page, 1));
    const pageSize = clamp(intParam(query.pageSize, 20), 1, 50);
    if (!q) return { ok: true, songs: [], page, pageSize, type, hasMore: false };
    const result = await deps.library.search({ q, type, page, pageSize });
    return { ok: true, songs: result.songs.map(toSongJson), page, pageSize, type, hasMore: result.hasMore };
  });

  app.get('/api/v1/hot', async (request) => {
    const query = (request.query ?? {}) as Record<string, unknown>;
    const page = Math.max(1, intParam(query.page, 1));
    const pageSize = clamp(intParam(query.pageSize, 10), 1, 30);
    const result = await deps.library.hot({ page, pageSize });
    return {
      ok: true,
      songs: result.songs.map(toSongJson),
      page,
      pageSize,
      hasPrevious: page > 1,
      hasMore: result.hasMore,
    };
  });

  app.get('/api/v1/queue', async () => ({ ok: true, queue: deps.room.snapshot().queue }));

  app.post('/api/v1/queue', async (request, reply) => {
    const body = bodyObject(request.body);
    const songId = typeof body.songId === 'string' ? body.songId.trim() : '';
    if (!songId) throw new ApiError(400, 'MISSING_SONG_ID', '缺少歌曲 ID');
    const song = await deps.library.getSong(songId);
    if (!song) throw new ApiError(404, 'SONG_NOT_FOUND', '歌曲不存在或搜索结果已过期');
    deps.room.addSong(song);
    return reply.code(201).send({ ok: true, message: '点歌成功' });
  });

  app.patch('/api/v1/queue/:id', async (request) => {
    const { id } = request.params as { id: string };
    deps.room.topSong(id);
    return { ok: true, message: '已置顶' };
  });

  app.delete('/api/v1/queue/:id', async (request) => {
    const { id } = request.params as { id: string };
    deps.room.removeSong(id);
    return { ok: true, message: '已删除' };
  });

  app.post('/api/v1/player/actions', async (request) => {
    const body = bodyObject(request.body);
    const action = body.action;
    if (
      action !== 'pause' &&
      action !== 'resume' &&
      action !== 'next' &&
      action !== 'replay' &&
      action !== 'seek'
    ) {
      throw new ApiError(400, 'BAD_ACTION', '不支持的播放操作');
    }
    if (action === 'seek') deps.room.action('seek', body.position as number | undefined);
    else deps.room.action(action);
    return { ok: true, message: '操作已执行' };
  });

  app.patch('/api/v1/player/audio', async (request) => {
    const body = bodyObject(request.body);
    const input: { vocalMode?: VocalMode; musicVolume?: number } = {};
    if (body.vocalMode !== undefined) input.vocalMode = body.vocalMode as VocalMode;
    if (body.musicVolume !== undefined) input.musicVolume = body.musicVolume as number;
    deps.room.setAudio(input);
    return { ok: true, message: '音频设置已更新' };
  });

  app.post('/api/v1/player/progress', async (request) => {
    const body = bodyObject(request.body);
    if (!isFiniteNumber(body.epoch) || !isFiniteNumber(body.positionSec) || !isFiniteNumber(body.durationSec)) {
      throw new ApiError(400, 'BAD_REQUEST', '请求参数错误');
    }
    deps.room.progress(body.epoch, body.positionSec, body.durationSec);
    return { ok: true };
  });

  app.post('/api/v1/player/ended', async (request) => {
    const body = bodyObject(request.body);
    if (!isFiniteNumber(body.epoch)) throw new ApiError(400, 'BAD_REQUEST', '请求参数错误');
    deps.room.ended(body.epoch);
    return { ok: true };
  });

  app.post('/api/v1/library/sync', async (request, reply) => {
    const body = bodyObject(request.body);
    const result = await deps.library.sync({ force: body.force === true });
    return reply
      .code(202)
      .send(result.started ? { ok: true, started: true } : { ok: true, started: false, message: '同步进行中' });
  });

  app.get('/api/v1/library/status', async () => ({ ok: true, library: deps.library.state() }));

  app.get('/api/v1/health', async () => ({ ok: true, library: { ready: deps.library.state().ready } }));
}
