import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { StreamCache } from './cache.js';
import { TsStreamDecryptor, detectEncryption } from './decryptor.js';
import { HLS_FILES, buildFfmpegArgs, planFfmpeg } from './ffmpegPlan.js';
import { probeTsFile } from './probe.js';
import { TsPacketChecker } from './tsIntegrity.js';

const HEADER_BYTES = 512;
const DEFAULT_PROBE_BYTES = 2 * 1024 * 1024;
const DEFAULT_POLL_MS = 200;
const STDERR_TAIL = 8192;

export type SongRef = { musicno: string; accomp: number };
export type PreparedStream = { url: string; hasAccompany: boolean; cached: boolean };
export type JobFinished = { musicno: string; ok: boolean; error?: string };

export interface StreamResolverLike {
  resolve(musicno: string, resolution?: string, h265?: boolean): Promise<string | null>;
}

export interface StreamPipelineOptions {
  dataDir: string;
  cacheMaxBytes: number;
  resolver: StreamResolverLike;
  fetchImpl?: typeof fetch;
  ffmpegBin?: string;
  ffprobeBin?: string;
  probeBytes?: number;
  pollMs?: number;
  log?: (message: string) => void;
  onFinished?: (job: JobFinished) => void;
}

export interface StreamPipeline {
  prepare(song: SongRef): Promise<PreparedStream>;
  cancel(): void;
  hasAccompany(musicno: string): boolean;
  readonly cache: StreamCache;
  waitForBackground(): Promise<void>;
  shutdown(): Promise<void>;
}

interface Job {
  musicno: string;
  dir: string;
  abort: AbortController;
  cancelled: boolean;
  child: ChildProcess | null;
  promise: Promise<PreparedStream>;
  rejectPending: (error: Error) => void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createStreamPipeline(opts: StreamPipelineOptions): StreamPipeline {
  const cache = new StreamCache(path.join(opts.dataDir, 'cache', 'songs'), opts.cacheMaxBytes);
  const tmpDir = path.join(opts.dataDir, 'tmp');
  const fetchImpl = opts.fetchImpl ?? fetch;
  const ffmpegBin = opts.ffmpegBin ?? 'ffmpeg';
  const ffprobeBin = opts.ffprobeBin ?? 'ffprobe';
  const probeBytes = opts.probeBytes ?? DEFAULT_PROBE_BYTES;
  const pollMs = opts.pollMs ?? DEFAULT_POLL_MS;
  const log = opts.log ?? (() => {});

  let currentJob: Job | null = null;
  let background: Promise<void> | null = null;

  function readMeta(musicno: string): { hasAccompany: boolean } | null {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(cache.dirFor(musicno), 'meta.json'), 'utf8')) as {
        hasAccompany?: unknown;
      };
      return { hasAccompany: parsed?.hasAccompany === true };
    } catch {
      return null;
    }
  }

  function hasAccompany(musicno: string): boolean {
    return readMeta(musicno)?.hasAccompany ?? false;
  }

  function cancel(): void {
    const job = currentJob;
    if (!job) return;
    currentJob = null;
    job.cancelled = true;
    try {
      job.abort.abort();
    } catch {
      /* ignore */
    }
    try {
      job.child?.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(job.dir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
    job.rejectPending(new Error('cancelled'));
  }

  async function runJob(
    job: Job,
    song: SongRef,
    resolvePrepared: (value: PreparedStream) => void,
    rejectPrepared: (error: Error) => void,
  ): Promise<void> {
    const { musicno, accomp } = song;
    const dir = job.dir;
    let preparedSettled = false;
    let probePath: string | null = null;
    let child: ChildProcess | null = null;

    const settleResolve = (value: PreparedStream) => {
      if (preparedSettled) return;
      preparedSettled = true;
      resolvePrepared(value);
    };
    const settleReject = (error: unknown) => {
      const err = error instanceof Error ? error : new Error(String(error));
      if (job.cancelled) return;
      if (!preparedSettled) {
        preparedSettled = true;
        rejectPrepared(err);
      } else {
        log(`job failed after ready musicno=${musicno}: ${err.message}`);
        opts.onFinished?.({ musicno, ok: false, error: err.message });
      }
    };

    try {
      const url = await opts.resolver.resolve(musicno, '720', false);
      if (job.cancelled) return;
      if (!url) throw new Error('无法取到歌曲地址');
      log(`resolved musicno=${musicno}`);

      const res = await fetchImpl(url, { headers: { Accept: '*/*' }, signal: job.abort.signal });
      if (res.status !== 200) throw new Error(`歌曲下载失败 HTTP ${res.status}`);
      if (!res.body) throw new Error('歌曲下载失败：响应为空');
      const rawLength = res.headers.get('content-length');
      const expectedLength =
        rawLength != null && rawLength.trim() !== '' && Number.isFinite(Number(rawLength)) && Number(rawLength) >= 0
          ? Number(rawLength)
          : -1;
      let receivedBytes = 0;
      const reader = res.body.getReader();
      const readChunk = async (): Promise<{ done: boolean; value?: Uint8Array }> => {
        const { done, value } = await reader.read();
        if (!done && value && value.byteLength) receivedBytes += value.byteLength;
        return { done, value };
      };
      const checker = new TsPacketChecker();
      let integrityFinalized = false;
      let verified = false;
      const emitDecrypted = (buf: Buffer): Buffer => {
        if (buf.length) checker.push(buf);
        return buf;
      };
      const verifyComplete = (): void => {
        if (verified) return;
        verified = true;
        if (!integrityFinalized) {
          integrityFinalized = true;
          checker.end();
        }
        if (expectedLength >= 0 && receivedBytes !== expectedLength) {
          throw new Error('歌曲流被截断（Content-Length 不匹配）');
        }
      };

      // 1) Read the first 512 bytes to detect encryption.
      const headerChunks: Buffer[] = [];
      let headerLen = 0;
      let streamDone = false;
      while (headerLen < HEADER_BYTES) {
        const { done, value } = await readChunk();
        if (done) {
          streamDone = true;
          break;
        }
        if (value && value.byteLength) {
          const chunk = Buffer.from(value);
          headerChunks.push(chunk);
          headerLen += chunk.length;
        }
      }
      if (headerLen < HEADER_BYTES) throw new Error('歌曲流响应过短');
      const combined = Buffer.concat(headerChunks);
      const header = combined.subarray(0, HEADER_BYTES);
      const decryptor = new TsStreamDecryptor(header, detectEncryption(header));

      // 2) Collect decrypted probe bytes.
      const probeChunks: Buffer[] = [];
      let probeLen = 0;
      const collect = (buf: Buffer) => {
        if (!buf.length) return;
        probeChunks.push(buf);
        probeLen += buf.length;
      };
      collect(emitDecrypted(decryptor.push(combined.subarray(HEADER_BYTES))));
      while (probeLen < probeBytes && !streamDone) {
        const { done, value } = await readChunk();
        if (done) {
          streamDone = true;
          break;
        }
        if (value && value.byteLength) collect(emitDecrypted(decryptor.push(Buffer.from(value))));
      }
      if (streamDone) {
        collect(emitDecrypted(decryptor.end()));
        verifyComplete();
      }
      const probeBuffer = Buffer.concat(probeChunks);
      if (!probeBuffer.length) throw new Error('解密后的歌曲流为空');

      // 3) Probe and plan.
      fs.mkdirSync(tmpDir, { recursive: true });
      probePath = path.join(tmpDir, `probe-${musicno}-${process.pid}-${Date.now()}.ts`);
      fs.writeFileSync(probePath, probeBuffer);
      const probe = await probeTsFile(probePath, undefined, ffprobeBin);
      fs.rmSync(probePath, { force: true });
      probePath = null;
      if (job.cancelled) return;
      const plan = planFfmpeg(probe, accomp);
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ hasAccompany: plan.hasAccompany }));

      // 4) Spawn ffmpeg and feed it decrypted TS on stdin.
      const args = buildFfmpegArgs({ plan, outDir: dir });
      const spawned = spawn(ffmpegBin, args, { stdio: ['pipe', 'ignore', 'pipe'] });
      child = spawned;
      job.child = spawned;
      const proc: {
        exit: { code: number | null; signal: NodeJS.Signals | null } | null;
        error: Error | null;
      } = { exit: null, error: null };
      let stderr = '';
      spawned.stderr?.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_TAIL);
      });
      const exitPromise = new Promise<void>((resolve) => {
        spawned.once('error', (err) => {
          proc.error = err instanceof Error ? err : new Error(String(err));
          resolve();
        });
        spawned.once('close', (code, signal) => {
          proc.exit = { code, signal };
          resolve();
        });
      });
      const stdin = spawned.stdin!;
      stdin.on('error', () => {
        /* EPIPE when ffmpeg exits early; surfaced through exitPromise/feedPromise */
      });

      const writeStdin = async (buf: Buffer): Promise<void> => {
        if (!buf.length) return;
        if (job.cancelled) throw new Error('cancelled');
        if (proc.error) throw proc.error;
        if (!stdin.write(buf)) {
          await Promise.race([
            once(stdin, 'drain'),
            exitPromise.then(() => {
              if (proc.error) throw proc.error;
              throw new Error('ffmpeg 输入流已关闭');
            }),
          ]);
        }
      };

      const feedPromise = (async () => {
        try {
          await writeStdin(probeBuffer);
          while (!streamDone) {
            const { done, value } = await readChunk();
            if (done) {
              streamDone = true;
              break;
            }
            if (value && value.byteLength) await writeStdin(emitDecrypted(decryptor.push(Buffer.from(value))));
          }
          if (!integrityFinalized) {
            await writeStdin(emitDecrypted(decryptor.end()));
          }
          verifyComplete();
          stdin.end();
        } catch (error) {
          try {
            stdin.destroy();
          } catch {
            /* ignore */
          }
          throw error;
        }
      })();
      feedPromise.catch(() => {});

      const requiredPlaylists = plan.hasAccompany
        ? [HLS_FILES.video, HLS_FILES.original, HLS_FILES.accompany]
        : [HLS_FILES.video];
      const isPlayable = (): boolean => {
        for (const file of requiredPlaylists) {
          if (!fs.existsSync(path.join(dir, file))) return false;
        }
        try {
          return fs.readFileSync(path.join(dir, HLS_FILES.video), 'utf8').includes('#EXTINF');
        } catch {
          return false;
        }
      };

      // 5) Resolve prepare() as soon as the stream is playable.
      for (;;) {
        if (job.cancelled) return;
        if (proc.error) throw proc.error;
        if (isPlayable()) break;
        if (proc.exit) {
          if (isPlayable() && proc.exit.code === 0) break;
          throw new Error(
            `ffmpeg 退出异常(${proc.exit.code ?? proc.exit.signal}): ${stderr.trim().slice(-300)}`,
          );
        }
        await delay(pollMs);
      }
      settleResolve({ url: `/hls/${musicno}/master.m3u8`, hasAccompany: plan.hasAccompany, cached: false });
      log(`ready musicno=${musicno} hasAccompany=${plan.hasAccompany}`);

      // 6) Background completion.
      await Promise.all([feedPromise, exitPromise]);
      if (job.cancelled) return;
      if (proc.error) throw proc.error;
      const exit = proc.exit as { code: number | null; signal: NodeJS.Signals | null } | null;
      if (exit && exit.code !== 0) {
        throw new Error(`ffmpeg 退出异常(${exit.code ?? exit.signal}): ${stderr.trim().slice(-300)}`);
      }
      cache.markDone(musicno);
      cache.touch(musicno);
      cache.evictIfNeeded(musicno);
      if (currentJob === job) currentJob = null;
      opts.onFinished?.({ musicno, ok: true });
    } catch (error) {
      if (job.cancelled) return;
      try {
        job.abort.abort();
      } catch {
        /* ignore */
      }
      try {
        child?.kill('SIGKILL');
      } catch {
        /* ignore */
      }
      if (!cache.hasDone(musicno)) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch {
          /* ignore */
        }
      }
      if (currentJob === job) currentJob = null;
      settleReject(error);
    } finally {
      if (probePath) {
        try {
          fs.rmSync(probePath, { force: true });
        } catch {
          /* ignore */
        }
      }
    }
  }

  function prepare(song: SongRef): Promise<PreparedStream> {
    const { musicno } = song;
    if (currentJob && currentJob.musicno === musicno && !currentJob.cancelled) {
      return currentJob.promise;
    }
    // Any other in-flight job must stop now, even when this request is served from cache.
    cancel();
    const meta = readMeta(musicno);
    if (cache.hasDone(musicno) && meta) {
      cache.touch(musicno);
      return Promise.resolve({
        url: `/hls/${musicno}/master.m3u8`,
        hasAccompany: meta.hasAccompany,
        cached: true,
      });
    }

    fs.mkdirSync(tmpDir, { recursive: true });
    fs.mkdirSync(path.dirname(cache.dirFor(musicno)), { recursive: true });
    cache.cleanupIncomplete();
    const dir = cache.dirFor(musicno);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });

    let resolvePrepared!: (value: PreparedStream) => void;
    let rejectPrepared!: (error: Error) => void;
    const promise = new Promise<PreparedStream>((resolve, reject) => {
      resolvePrepared = resolve;
      rejectPrepared = reject;
    });
    promise.catch(() => {});

    const job: Job = {
      musicno,
      dir,
      abort: new AbortController(),
      cancelled: false,
      child: null,
      promise,
      rejectPending: (error) => rejectPrepared(error),
    };
    currentJob = job;
    const run = runJob(job, song, resolvePrepared, rejectPrepared);
    background = run;
    void run.finally(() => {
      if (background === run) background = null;
    });
    return promise;
  }

  async function waitForBackground(): Promise<void> {
    while (background) {
      await background;
    }
  }

  async function shutdown(): Promise<void> {
    cancel();
    await waitForBackground();
  }

  return {
    prepare,
    cancel,
    hasAccompany,
    cache,
    waitForBackground,
    shutdown,
  };
}
