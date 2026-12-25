import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAndroidBridge } from '../src/songapi/bridge.js';
import { createSongResolver, loadOrCreateDeviceIdentity } from '../src/songapi/resolver.js';
import { createStreamPipeline } from '../src/stream/pipeline.js';

const musicno = process.argv[2] ?? '7303235';
const accomp = Number(process.argv[3] ?? '0') || 0;
const dataDir = process.env.KTV_DATA_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'ktv-try-'));
const identity = loadOrCreateDeviceIdentity(dataDir);
const bridge = createAndroidBridge({ log: (m) => console.log('[bridge]', m) });
const resolver = createSongResolver({ identity, bridge });
const pipeline = createStreamPipeline({
  dataDir,
  cacheMaxBytes: 5 * 1024 ** 3,
  resolver,
  log: (m) => console.log('[pipeline]', m),
  onFinished: (job) => console.log('[finished]', JSON.stringify(job)),
});

console.log('dataDir', dataDir);
try {
  const prepared = await pipeline.prepare({ musicno, accomp });
  console.log('prepared', JSON.stringify(prepared));
  await pipeline.waitForBackground();
  const dir = pipeline.cache.dirFor(musicno);
  console.log('files', fs.existsSync(dir) ? fs.readdirSync(dir).sort().join(', ') : '(none)');
} catch (error) {
  console.error('FAILED:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await pipeline.shutdown();
}
