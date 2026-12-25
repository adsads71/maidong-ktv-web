import { expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { loadKtvApi } from './loader.js';

const jsPath = fileURLToPath(new URL('./ktv_api.js', import.meta.url));

it('loads ktv_api.js in vm and resolves a song url through the async bridge', async () => {
  const urls: string[] = [];
  const android = {
    rsaEncryptPkcs1: () => 'ENC',
    httpGet: async (url: string) => {
      urls.push(url);
      if (url.includes('/i.php')) return JSON.stringify({ status: 200, body: JSON.stringify({ code: 200, token: 'tok' }) });
      if (url.includes('/music/do.php')) {
        return JSON.stringify({ status: 200, body: JSON.stringify({ code: 200, data: 'http://cdn.test/7303235.ts?x=1' }) });
      }
      return JSON.stringify({ status: 404, body: '' });
    },
    httpPost: async () => JSON.stringify({ status: 200, body: '{}' }),
    reportSongResult: () => {},
  };
  const mod = loadKtvApi({ jsPath, android });
  mod.CONFIG.VER = '2.0';
  mod.CONFIG.VN = '4.1.3.03281430';
  const api = new mod.KtvApi({ mac: '001122334455', sn: '2d7bb4a7d7f8', maxDeviceRetries: 0 });
  expect(await api.getSongUrl('7303235', '720', false)).toBe('http://cdn.test/7303235.ts?x=1');
  expect(urls[0]).toContain('/i.php?');
  expect(urls[0]).toContain('ver=2.0');
  expect(urls[0]).toContain('vn=4.1.3.03281430');
  expect(urls[1]).toContain('/music/do.php?');
  expect(urls[1]).toContain('musicno=7303235');
});
