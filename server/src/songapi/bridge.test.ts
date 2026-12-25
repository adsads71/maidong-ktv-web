import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import http from 'node:http';
import { pemFromBase64, rsaEncryptPkcs1Public, createAndroidBridge } from './bridge.js';

describe('bridge', () => {
  it('rsaEncryptPkcs1Public matches node private decrypt', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    const b64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const enc = rsaEncryptPkcs1Public(b64, '{"device_id":"abc"}');
    const dec = crypto
      .privateDecrypt(
        { key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING },
        Buffer.from(enc, 'base64'),
      )
      .toString();
    expect(dec).toBe('{"device_id":"abc"}');
    expect(pemFromBase64(b64)).toMatch(/^-----BEGIN PUBLIC KEY-----\n/);
  });

  it('nodeHttpRequest sends only given headers and returns status/body', async () => {
    let seen: http.IncomingHttpHeaders = {};
    const server = http.createServer((req, res) => {
      seen = req.headers;
      res.end('{"code":200}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const bridge = createAndroidBridge();
      const raw = await bridge.httpGet(`http://127.0.0.1:${port}/i.php?x=1`, JSON.stringify({ Accept: '*/*' }), 3000);
      expect(JSON.parse(raw)).toEqual({ status: 200, body: '{"code":200}' });
      expect(seen.accept).toBe('*/*');
      expect(seen['user-agent']).toBeUndefined();
    } finally {
      server.close();
    }
  });
});
