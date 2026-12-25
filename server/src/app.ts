import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { registerHlsRoutes } from './api/hls.js';
import { registerApiRoutes } from './api/routes.js';
import { ApiError } from './errors.js';
import { registerRealtime } from './ws.js';
import type { Config } from './config.js';
import type { LibraryService } from './library/service.js';
import type { Room } from './room/room.js';
import type { StreamCache } from './stream/cache.js';

export interface AppDeps {
  config: Config;
  room: Room;
  library: LibraryService;
  pipeline: { hasAccompany(musicno: string): boolean; cache: StreamCache };
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const app = Fastify({ logger: false });

  // Same-origin guard for state-changing requests (mirrors upstream LocalRemoteServer.validOrigin).
  app.addHook('onRequest', async (request) => {
    if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'OPTIONS') return;
    const origin = request.headers.origin;
    if (!origin) return;
    let parsed: URL;
    try {
      parsed = new URL(origin);
    } catch {
      throw new ApiError(403, 'BAD_ORIGIN', '请求来源无效');
    }
    if (parsed.host !== request.headers.host) {
      throw new ApiError(403, 'BAD_ORIGIN', '请求来源无效');
    }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ApiError) {
      void reply.code(error.status).send({ ok: false, code: error.code, error: error.message });
      return;
    }
    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    if (statusCode >= 400 && statusCode < 500) {
      void reply.code(400).send({ ok: false, code: 'BAD_REQUEST', error: '请求参数错误' });
      return;
    }
    app.log.error(error);
    void reply.code(500).send({ ok: false, code: 'INTERNAL_ERROR', error: '服务器内部错误' });
  });

  registerApiRoutes(app, { room: deps.room, library: deps.library });
  registerHlsRoutes(app, { room: deps.room, pipeline: deps.pipeline });

  const realtime = registerRealtime(app, { room: deps.room, library: deps.library });
  app.addHook('onClose', async () => {
    await realtime.close();
  });

  if (fs.existsSync(deps.config.staticDir)) {
    app.register(fastifyStatic, { root: deps.config.staticDir, prefix: '/' });
    app.get('/', async (_request, reply) => reply.sendFile('index.html'));
    app.get('/remote', async (_request, reply) => reply.sendFile('index.html'));
  }

  return app;
}
