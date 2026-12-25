import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { buildMasterPlaylist } from './master.js';
import { encryptTsFixture } from './testUtils.js';
import { createStreamPipeline } from './pipeline.js';

const hasFfmpeg =
  spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;

const describeIfFfmpeg = hasFfmpeg ? describe : describe.skip;

describeIfFfmpeg('StreamPipeline (real ffmpeg integration)', () => {
  let encrypted: Buffer;
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-fixture-'));
    const ts = path.join(dir, 'in.ts');
    execFileSync('ffmpeg', [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=25',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
      '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100',
      '-map', '0:v', '-map', '1:a', '-map', '2:a', '-t', '5',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '25',
      '-c:a', 'mp2', '-b:a', '128k', '-f', 'mpegts', ts,
    ]);
    encrypted = encryptTsFixture(fs.readFileSync(ts), {
      scheme: 'THUNDERCRYP3',
      keyIndex: 5,
      segmentSizeKiB: 8,
      interval: 64,
      first: 3,
    });
    server = http.createServer((req, res) => {
      if (req.url === '/song/123.ts') {
        res.writeHead(200, { 'Content-Type': 'video/MP2T' });
        res.end(encrypted);
      } else if (req.url === '/bad1') {
        res.writeHead(200, { 'Content-Type': 'video/MP2T' });
        res.end();
      } else if (req.url === '/slow') {
        res.writeHead(200, { 'Content-Type': 'video/MP2T' });
        res.write(encrypted.subarray(0, 100));
      } else if (req.url === '/trunc') {
        // Chunked 200 without Content-Length, cut in the middle of a TS packet after decryption.
        let cut = Math.floor(encrypted.length * 0.6);
        if ((cut - 512) % 188 === 0) cut -= 1;
        res.writeHead(200, { 'Content-Type': 'video/MP2T' });
        res.end(encrypted.subarray(0, cut));
      } else if (req.url === '/partial') {
        res.writeHead(206, { 'Content-Type': 'video/MP2T', 'Content-Range': `bytes 0-${encrypted.length - 1}/${encrypted.length}` });
        res.end(encrypted);
      } else {
        res.writeHead(404);
        res.end('nope');
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function makePipeline() {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-data-'));
    const pipeline = createStreamPipeline({
      dataDir,
      cacheMaxBytes: 1024 * 1024 * 1024,
      resolver: {
        resolve: async (musicno: string) =>
          musicno === '123' ? `${baseUrl}/song/123.ts` : `${baseUrl}/${musicno}`,
      },
    });
    return { dataDir, pipeline };
  }

  it('turns an encrypted TS into playable dual-audio HLS and serves cache hits', async () => {
    const { pipeline } = makePipeline();
    const prepared = await pipeline.prepare({ musicno: '123', accomp: 0 });
    expect(prepared).toEqual({ url: '/hls/123/master.m3u8', hasAccompany: true, cached: false });
    await pipeline.waitForBackground();

    const dir = pipeline.cache.dirFor('123');
    expect(pipeline.cache.hasDone('123')).toBe(true);
    expect(pipeline.hasAccompany('123')).toBe(true);
    for (const file of ['video.m3u8', 'audio_original.m3u8', 'audio_accompany.m3u8', 'meta.json', 'done']) {
      expect(fs.existsSync(path.join(dir, file)), file).toBe(true);
    }
    expect(fs.readFileSync(path.join(dir, 'audio_original.m3u8'), 'utf8')).toContain('#EXT-X-ENDLIST');
    expect(fs.readFileSync(path.join(dir, 'audio_accompany.m3u8'), 'utf8')).toContain('#EXT-X-ENDLIST');
    const master = buildMasterPlaylist({ hasAccompany: true });
    expect(master).toContain('原唱');
    expect(master).toContain('伴唱');

    const probeJson = execFileSync('ffprobe', [
      '-v', 'error', '-show_streams', '-of', 'json', path.join(dir, 'audio_original.m3u8'),
    ]).toString();
    expect(probeJson).toContain('"codec_name": "aac"');

    const again = await pipeline.prepare({ musicno: '123', accomp: 0 });
    expect(again).toEqual({ url: '/hls/123/master.m3u8', hasAccompany: true, cached: true });
    await pipeline.shutdown();
  }, 60000);

  it('rejects empty or non-200 responses and cleans partial cache dirs', async () => {
    const { pipeline } = makePipeline();
    await expect(pipeline.prepare({ musicno: 'bad1', accomp: 0 })).rejects.toThrow();
    expect(fs.existsSync(pipeline.cache.dirFor('bad1'))).toBe(false);
    await expect(pipeline.prepare({ musicno: 'bad2', accomp: 0 })).rejects.toThrow();
    expect(fs.existsSync(pipeline.cache.dirFor('bad2'))).toBe(false);
    await pipeline.shutdown();
  }, 30000);

  it('rejects non-200 2xx responses such as 206 Partial Content (Critical #2)', async () => {
    const { pipeline } = makePipeline();
    await expect(pipeline.prepare({ musicno: 'partial', accomp: 0 })).rejects.toThrow(/206/);
    expect(fs.existsSync(pipeline.cache.dirFor('partial'))).toBe(false);
    expect(pipeline.cache.hasDone('partial')).toBe(false);
    await pipeline.shutdown();
  }, 30000);

  it('rejects a truncated chunked stream and never caches it as done (Critical #2)', async () => {
    const { pipeline } = makePipeline();
    await expect(pipeline.prepare({ musicno: 'trunc', accomp: 0 })).rejects.toThrow(/TS|截断|不完整/i);
    expect(fs.existsSync(pipeline.cache.dirFor('trunc'))).toBe(false);
    expect(pipeline.cache.hasDone('trunc')).toBe(false);
    await pipeline.waitForBackground();
    await pipeline.shutdown();
  }, 30000);

  it('cancels an in-flight job when the next requested song is already cached (Critical #3)', async () => {
    const { pipeline } = makePipeline();
    await pipeline.prepare({ musicno: '123', accomp: 0 });
    await pipeline.waitForBackground();

    const slow = pipeline.prepare({ musicno: 'slow', accomp: 0 });
    slow.catch(() => {});
    await vi.waitFor(() => expect(fs.existsSync(pipeline.cache.dirFor('slow'))).toBe(true));

    const cached = await pipeline.prepare({ musicno: '123', accomp: 0 });
    expect(cached.cached).toBe(true);
    await expect(slow).rejects.toThrow(/cancel/i);
    expect(fs.existsSync(pipeline.cache.dirFor('slow'))).toBe(false);
    await pipeline.waitForBackground();
    await pipeline.shutdown();
  }, 60000);
});
