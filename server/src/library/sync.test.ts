import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createMuseSyncer } from './sync.js';

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');

function mockEnv(dbBytes = Buffer.from('hello-db')) {
  const gz = gzipSync(dbBytes);
  const calls: { url: string; init?: RequestInit }[] = [];
  let files: any[] = [{ url: 'http://cdn.test/muse.gz', md5: md5(gz), date: 1735000000000 }];
  const fetchImpl = (async (input: any, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes('/login')) return new Response('{}', { status: 200, headers: { 'set-cookie': 'muse-portal-connector=ck1; Path=/' } });
    if (url.includes('/sqlite/sync')) return new Response(JSON.stringify({ files }), { status: 200 });
    if (url === 'http://cdn.test/muse.gz') return new Response(gz, { status: 200 });
    return new Response('x', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls, gz, setFiles: (f: any[]) => { files = f; } };
}

describe('MuseSyncer', () => {
  it('logs in with RSA payload and passes cookie to sync', async () => {
    const env = mockEnv();
    const syncer = createMuseSyncer({ fetchImpl: env.fetchImpl });
    expect(await syncer.fetchVersion()).toBe('1735000000000');
    const login = env.calls[0];
    expect(login.url).toContain('/mls-api/v1/login');
    const body = JSON.parse(String(login.init?.body));
    expect(body).toMatchObject({ ip: '172.16.32.15', channel: 'common', mode: 'ott', subnet_mask: '255.255.255.0' });
    expect(typeof body.encrypted_data).toBe('string');
    expect((env.calls[1].init?.headers as Record<string, string>).Cookie).toBe('muse-portal-connector=ck1');
  });

  it('downloads, verifies md5, gunzips and reports progress', async () => {
    const env = mockEnv(Buffer.from('x'.repeat(70000)));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
    const target = path.join(dir, 'muse.db');
    const syncer = createMuseSyncer({ fetchImpl: env.fetchImpl });
    const file = await syncer.fetchFile();
    const progress: string[] = [];
    await syncer.install(file!, target, (pct, msg) => progress.push(`${pct}:${msg}`));
    expect(fs.readFileSync(target + '.download', 'utf8')).toBe('x'.repeat(70000));
    expect(fs.existsSync(target + '.gz.download')).toBe(false);
    expect(progress.at(-1)).toBe('96:正在安装曲库');
    expect(progress[0]?.startsWith('0:')).toBe(true);
  });

  it('rejects md5 mismatch and cleans temp files', async () => {
    const env = mockEnv();
    env.setFiles([{ url: 'http://cdn.test/muse.gz', md5: 'deadbeef', date: 1 }]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
    const target = path.join(dir, 'muse.db');
    const syncer = createMuseSyncer({ fetchImpl: env.fetchImpl });
    await expect(syncer.install((await syncer.fetchFile())!, target, () => {})).rejects.toThrow(/校验失败/);
    expect(fs.existsSync(target + '.gz.download')).toBe(false);
    expect(fs.existsSync(target + '.download')).toBe(false);
  });

  it('returns null when login fails', async () => {
    const fetchImpl = (async () => new Response('no', { status: 500 })) as typeof fetch;
    const syncer = createMuseSyncer({ fetchImpl });
    expect(await syncer.fetchVersion()).toBeNull();
  });
});
