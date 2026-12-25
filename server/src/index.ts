import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createLibraryService } from './library/service.js';
import { createMuseSyncer } from './library/sync.js';
import { spawnLibraryWorker } from './library/workerClient.js';
import { Room } from './room/room.js';
import { createRoomStore } from './room/store.js';
import { createAndroidBridge } from './songapi/bridge.js';
import { createSongResolver, loadOrCreateDeviceIdentity } from './songapi/resolver.js';
import { createStreamPipeline } from './stream/pipeline.js';

async function main(): Promise<void> {
  const config = loadConfig();
  fs.mkdirSync(config.dataDir, { recursive: true });
  fs.mkdirSync(path.join(config.dataDir, 'tmp'), { recursive: true });
  const log = (message: string) => console.log(`[${new Date().toISOString()}] ${message}`);

  let room: Room | null = null;

  const identity = loadOrCreateDeviceIdentity(config.dataDir);
  const bridge = createAndroidBridge({ log });
  const resolver = createSongResolver({ identity, bridge });
  const pipeline = createStreamPipeline({
    dataDir: config.dataDir,
    cacheMaxBytes: config.cacheMaxBytes,
    resolver,
    log,
    onFinished: (job) => {
      if (!job.ok) room?.streamFailed(job.musicno, job.error ?? '歌曲流中断');
    },
  });

  const library = createLibraryService({
    dataDir: config.dataDir,
    ttlDays: config.libraryTtlDays,
    worker: spawnLibraryWorker(),
    syncer: createMuseSyncer(),
    log,
  });

  room = new Room({
    store: createRoomStore(path.join(config.dataDir, 'state.db')),
    getLibraryState: () => library.state(),
    prepare: async (song) => {
      const prepared = await pipeline.prepare({ musicno: song.musicno, accomp: song.accomp });
      return { url: prepared.url, hasAccompany: prepared.hasAccompany };
    },
    cancelPrepare: () => pipeline.cancel(),
    log,
  });

  const app = buildApp({ config, room, library, pipeline });

  await library.start();
  room.start();
  await app.listen({ port: config.port, host: config.host });
  const shownHost = config.host === '0.0.0.0' ? 'localhost' : config.host;
  log(`麦动 KTV 网页版已启动: http://${shownHost}:${config.port}`);

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log(`收到 ${signal}，正在关闭…`);
    try {
      await room?.stop();
    } catch {
      /* ignore */
    }
    try {
      await pipeline.shutdown();
    } catch {
      /* ignore */
    }
    try {
      await library.stop();
    } catch {
      /* ignore */
    }
    try {
      await app.close();
    } catch {
      /* ignore */
    }
    process.exit(0);
  };
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
}

void main().catch((error) => {
  console.error(error);
  process.exit(1);
});
