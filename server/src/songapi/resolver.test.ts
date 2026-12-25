import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXED_DEVICE_SN, createPinnedApi, createSongResolver, loadOrCreateDeviceIdentity } from './resolver.js';
import { loadKtvApi } from './loader.js';

const jsPath = fileURLToPath(new URL('./ktv_api.js', import.meta.url));

it('creates and reuses a 12-hex mac and fixed sn', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-'));
  const a = loadOrCreateDeviceIdentity(dir);
  expect(a.mac).toMatch(/^[0-9a-f]{12}$/);
  expect(a.sn).toBe(FIXED_DEVICE_SN);
  expect(loadOrCreateDeviceIdentity(dir)).toEqual(a);
  fs.writeFileSync(path.join(dir, 'device.json'), '{bad');
  expect(loadOrCreateDeviceIdentity(dir).mac).toMatch(/^[0-9a-f]{12}$/);
});

it('pins identity even when regenerateDevice is called', () => {
  const android = {
    rsaEncryptPkcs1: () => '',
    httpGet: async () => '{"status":404,"body":""}',
    httpPost: async () => '{"status":200,"body":"{}"}',
    reportSongResult: () => {},
  };
  const mod = loadKtvApi({ jsPath, android });
  const identity = { mac: '001122334455', sn: FIXED_DEVICE_SN };
  const api = createPinnedApi(mod, identity);
  api.regenerateDevice();
  expect(api.mac).toBe('001122334455');
  expect(api.sn).toBe(FIXED_DEVICE_SN);
});

it('resolves http(s) urls only and returns null otherwise', async () => {
  const android = {
    rsaEncryptPkcs1: () => 'E',
    httpGet: async (url: string) =>
      JSON.stringify({
        status: 200,
        body: JSON.stringify(url.includes('/i.php') ? { code: 200, token: 't' } : { code: 200, data: 'ftp://bad/1.ts' }),
      }),
    httpPost: async () => '{"status":200,"body":"{}"}',
    reportSongResult: () => {},
  };
  const resolver = createSongResolver({
    identity: { mac: '001122334455', sn: FIXED_DEVICE_SN },
    bridge: android,
    jsPath,
  });
  expect(await resolver.resolve('7303235')).toBeNull();
});

it('returns a resolved http url and applies bridge version overrides', async () => {
  const urls: string[] = [];
  const android = {
    rsaEncryptPkcs1: () => 'E',
    httpGet: async (url: string) => {
      urls.push(url);
      return JSON.stringify({
        status: 200,
        body: JSON.stringify(
          url.includes('/i.php')
            ? { code: 200, token: 't' }
            : { code: 200, data: 'https://cdn.test/7303235.ts?token=x' },
        ),
      });
    },
    httpPost: async () => '{"status":200,"body":"{}"}',
    reportSongResult: () => {},
  };
  const resolver = createSongResolver({
    identity: { mac: '001122334455', sn: FIXED_DEVICE_SN },
    bridge: android,
    jsPath,
  });
  expect(await resolver.resolve('7303235')).toBe('https://cdn.test/7303235.ts?token=x');
  expect(urls[0]).toContain('ver=2.0');
  expect(urls[0]).toContain('vn=4.1.3.03281430');
  expect(urls[0]).toContain('mac=001122334455_2d7bb4a7d7f8');
});
