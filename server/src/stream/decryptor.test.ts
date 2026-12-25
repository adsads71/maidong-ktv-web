import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { DecryptError, TsStreamDecryptor, detectEncryption } from './decryptor.js';
import { encryptTsFixture } from './testUtils.js';

function plainTs(size = 40_000): Buffer {
  const b = crypto.randomBytes(size);
  b[0] = 0x47;
  return b;
}

function feed(enc: Buffer, chunkSize: number): Buffer {
  const d = new TsStreamDecryptor(enc.subarray(0, 512));
  const out: Buffer[] = [];
  for (let i = 512; i < enc.length; i += chunkSize) {
    out.push(d.push(enc.subarray(i, Math.min(i + chunkSize, enc.length))));
  }
  out.push(d.end());
  return Buffer.concat(out);
}

describe('TsStreamDecryptor', () => {
  it('round-trips THUNDERCRYP3 with sparse interval and odd chunking', () => {
    const plain = plainTs(40_003);
    const enc = encryptTsFixture(plain, { scheme: 'THUNDERCRYP3', keyIndex: 5, segmentSizeKiB: 8, interval: 4, first: 2 });
    expect(feed(enc, 777).equals(plain)).toBe(true);
  });

  it('round-trips all schemes and interval=0 mode', () => {
    for (const scheme of ['THUNDERCRYP3', 'HHCMUSECRYP1', 'HHCMUSECRYP2']) {
      const plain = plainTs(20_000);
      const enc = encryptTsFixture(plain, { scheme, keyIndex: 3, interval: 0, first: 0 });
      expect(feed(enc, 4096).equals(plain)).toBe(true);
    }
  });

  it('passes plain TS through and strips the 512 header', () => {
    const plain = plainTs(5000);
    const withHeader = Buffer.concat([plain.subarray(0, 512), plain.subarray(512)]);
    expect(detectEncryption(withHeader.subarray(0, 512)).scheme).toBe('plain');
    expect(feed(withHeader, 999).equals(plain)).toBe(true);
  });

  it('throws on unknown signature and unsupported mode', () => {
    const header = Buffer.alloc(512, 1);
    expect(() => detectEncryption(header)).toThrowError(DecryptError);
    const good = encryptTsFixture(plainTs(2000), { mode: 1 });
    expect(() => new TsStreamDecryptor(good.subarray(0, 512))).toThrowError(/UNSUPPORTED|mode/i);
  });
});
