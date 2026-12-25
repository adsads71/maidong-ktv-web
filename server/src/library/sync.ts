import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createReadStream, createWriteStream } from 'node:fs';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';

export const MUSE_RSA_PUBLIC_KEY =
  'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAucL0oFErd7REM6TSNa3EZdN1YaOs4J1eCybLPyoQ9ru3q1HU67agC9FzhrCG/RvAQUya5iPmQ8Caed05vqcCVcyJChmkSOGQ7DVShe2rGuTMNlpoRV6UzfcraaVS++7m2K/+kSZJ8OAhhhVuqPruMjsFYpdtstAwvyZT28b+eENwzpp9UHqsooZc7FZ0H8kTbs6XMkw4nIWo+4HoPAhNLEY+xdHvwY6drF/3WDTvsaoMrs73TVQCEEHzZNIz2H/is9VLMnIyOfnfcJi9br78Fj2xHzxu3sAySBOTVLmUMxqYh/g1ox5OXGcW93HJkQLkBi42tFAEkWYlYyl93+jbbQIDAQAB';
export const MUSE_DEVICE_ID = 's00e04b021b2d';

const DEFAULT_LOGIN_URL = 'https://mconn.cherryonline.cn/mls-api/v1/login';
const DEFAULT_SYNC_URL = 'https://mconn.cherryonline.cn/mls-api/v1/sqlite/sync';
const MUSIC_FILE_TYPE = 214;

export interface MuseFile {
  url: string;
  md5: string;
  version: string;
}

export interface MuseSyncer {
  fetchFile(): Promise<MuseFile | null>;
  fetchVersion(): Promise<string | null>;
  install(file: MuseFile, targetDbPath: string, onProgress: (pct: number, message: string) => void): Promise<void>;
}

export interface MuseSyncerOptions {
  fetchImpl?: typeof fetch;
  loginUrl?: string;
  syncUrl?: string;
}

function pemFromBase64(b64: string): string {
  const clean = b64.replace(/\s+/g, '');
  const lines = clean.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join('\n')}\n-----END PUBLIC KEY-----\n`;
}

function rsaEncrypt(plaintext: string): string {
  return crypto
    .publicEncrypt(
      { key: pemFromBase64(MUSE_RSA_PUBLIC_KEY), padding: crypto.constants.RSA_PKCS1_PADDING },
      Buffer.from(plaintext, 'utf8'),
    )
    .toString('base64');
}

function findSessionCookie(headers: Headers): string | null {
  const withGetSetCookie = headers as Headers & { getSetCookie?: () => string[] };
  const rawList = typeof withGetSetCookie.getSetCookie === 'function'
    ? withGetSetCookie.getSetCookie()
    : [headers.get('set-cookie')].filter((v): v is string => Boolean(v));
  for (const raw of rawList) {
    const first = raw.split(';')[0]?.trim() ?? '';
    if (first.startsWith('muse-portal-connector=')) return first;
  }
  return null;
}

function fileMd5(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    const input = createReadStream(filePath);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('error', reject);
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

export function createMuseSyncer(opts: MuseSyncerOptions = {}): MuseSyncer {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const loginUrl = opts.loginUrl ?? DEFAULT_LOGIN_URL;
  const syncUrl = opts.syncUrl ?? DEFAULT_SYNC_URL;

  async function login(): Promise<string | null> {
    try {
      const body = JSON.stringify({
        encrypted_data: rsaEncrypt(JSON.stringify({ device_id: MUSE_DEVICE_ID })),
        ip: '172.16.32.15',
        dns: '',
        router: '',
        subnet_mask: '255.255.255.0',
        channel: 'common',
        mode: 'ott',
      });
      const res = await fetchImpl(loginUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=UTF-8', Accept: '*/*', 'User-Agent': 'MaidongKTV/1.2' },
        body,
      });
      if (!res.ok) return null;
      await res.text();
      return findSessionCookie(res.headers);
    } catch {
      return null;
    }
  }

  async function sync(cookie: string): Promise<MuseFile | null> {
    try {
      const res = await fetchImpl(syncUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          Accept: '*/*',
          'User-Agent': 'MaidongKTV/1.2',
          Cookie: cookie,
        },
        body: JSON.stringify({ last_sync_at: 0, music_file_type: MUSIC_FILE_TYPE }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { files?: Array<Record<string, unknown>> };
      const files = Array.isArray(data?.files) ? data.files : [];
      if (!files.length) return null;
      const f = files[0] ?? {};
      const url = typeof f.url === 'string' ? f.url : '';
      if (!url) return null;
      const date = Number(f.date);
      let version = '0';
      if (Number.isFinite(date) && date > 0) version = String(date);
      else if (typeof f.day === 'string' && f.day.trim()) version = f.day;
      else if (Number(f.db_vc) > 0) version = String(f.db_vc);
      return { url, md5: typeof f.md5 === 'string' ? f.md5 : '', version };
    } catch {
      return null;
    }
  }

  async function fetchFile(): Promise<MuseFile | null> {
    const cookie = await login();
    if (!cookie) return null;
    return sync(cookie);
  }

  async function install(
    file: MuseFile,
    targetDbPath: string,
    onProgress: (pct: number, message: string) => void,
  ): Promise<void> {
    const gzPath = `${targetDbPath}.gz.download`;
    const dbPath = `${targetDbPath}.download`;
    const cleanup = () => {
      fs.rmSync(gzPath, { force: true });
      fs.rmSync(dbPath, { force: true });
    };
    let completed = false;
    try {
      fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
      onProgress(0, '');
      const res = await fetchImpl(file.url, { headers: { Accept: '*/*', 'User-Agent': 'MaidongKTV/1.2' } });
      if (!res.ok || !res.body) throw new Error(`下载曲库失败 HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length') ?? 0);
      let received = 0;
      let lastPct = -1;
      const downloadProgress = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          received += chunk.length;
          if (total > 0) {
            const pct = Math.min(80, Math.floor((received / total) * 80));
            if (pct !== lastPct) {
              lastPct = pct;
              onProgress(pct, '');
            }
          }
          callback(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]),
        downloadProgress,
        createWriteStream(gzPath),
      );

      onProgress(80, '正在校验曲库文件');
      if (file.md5 && (await fileMd5(gzPath)) !== file.md5.toLowerCase()) {
        throw new Error('曲库文件校验失败');
      }

      onProgress(84, '正在解压曲库 0MB');
      let written = 0;
      let lastStep = -1;
      const unzipProgress = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          written += chunk.length;
          const step = Math.floor(written / (64 * 1024 * 1024));
          if (step !== lastStep) {
            lastStep = step;
            onProgress(84, `正在解压曲库 ${Math.floor(written / 1048576)}MB`);
          }
          callback(null, chunk);
        },
      });
      await pipeline(createReadStream(gzPath), createGunzip(), unzipProgress, createWriteStream(dbPath));

      onProgress(96, '正在安装曲库');
      fs.rmSync(gzPath, { force: true });
      completed = true;
    } finally {
      if (!completed) cleanup();
    }
  }

  return {
    fetchFile,
    async fetchVersion() {
      return (await fetchFile())?.version ?? null;
    },
    install,
  };
}
