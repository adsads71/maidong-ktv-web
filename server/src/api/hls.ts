import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Room } from '../room/room.js';
import type { StreamCache } from '../stream/cache.js';
import { buildMasterPlaylist } from '../stream/master.js';

export interface HlsRouteDeps {
  room: Room;
  pipeline: { hasAccompany(musicno: string): boolean; cache: StreamCache };
}

const MUSICNO_RE = /^[A-Za-z0-9_-]+$/;
const FILE_RE = /^[A-Za-z0-9_.-]+\.(m3u8|ts)$/;

function notFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).send({ ok: false, code: 'NOT_FOUND', error: '资源不存在' });
}

export function registerHlsRoutes(app: FastifyInstance, deps: HlsRouteDeps): void {
  app.get('/hls/:musicno/master.m3u8', async (request, reply) => {
    const { musicno } = request.params as { musicno: string };
    if (!MUSICNO_RE.test(musicno)) return notFound(reply);
    const dir = deps.pipeline.cache.dirFor(musicno);
    if (!fs.existsSync(path.join(dir, 'meta.json'))) return notFound(reply);
    const query = (request.query ?? {}) as Record<string, unknown>;
    const vocal = query.vocal === 'accompany' ? 'accompany' : 'original';
    const body = buildMasterPlaylist({
      hasAccompany: deps.pipeline.hasAccompany(musicno),
      defaultVocal: vocal,
    });
    return reply
      .header('Content-Type', 'application/vnd.apple.mpegurl')
      .header('Cache-Control', 'no-cache')
      .send(body);
  });

  app.get('/hls/:musicno/:file', async (request, reply) => {
    const { musicno, file } = request.params as { musicno: string; file: string };
    if (!MUSICNO_RE.test(musicno)) return notFound(reply);
    let decoded: string;
    try {
      decoded = decodeURIComponent(file);
    } catch {
      return notFound(reply);
    }
    if (decoded.includes('..') || !FILE_RE.test(decoded)) return notFound(reply);

    const dir = path.resolve(deps.pipeline.cache.dirFor(musicno));
    const filePath = path.resolve(dir, decoded);
    if (!filePath.startsWith(dir + path.sep)) return notFound(reply);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(filePath);
    } catch {
      return notFound(reply);
    }
    if (!stat.isFile()) return notFound(reply);

    const isPlaylist = decoded.endsWith('.m3u8');
    reply
      .header('Content-Type', isPlaylist ? 'application/vnd.apple.mpegurl' : 'video/mp2t')
      .header('Cache-Control', isPlaylist ? 'no-cache' : 'public, max-age=31536000, immutable')
      .header('Content-Length', stat.size);
    return reply.send(fs.createReadStream(filePath));
  });
}
