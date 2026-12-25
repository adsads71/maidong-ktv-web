import crypto from 'node:crypto';
import { HHC1_KEYS, HHC2_KEYS, THUNDER_KEYS } from './keys.js';

const TABLES: Record<string, readonly string[]> = {
  THUNDERCRYP3: THUNDER_KEYS,
  HHCMUSECRYP1: HHC1_KEYS,
  HHCMUSECRYP2: HHC2_KEYS,
};

export interface EncryptFixtureOptions {
  scheme?: string;
  keyIndex?: number;
  segmentSizeKiB?: number;
  interval?: number;
  first?: number;
  mode?: number;
}

/** Test helper: builds a 512-byte header + body encrypted with the upstream Thunder/HHC scheme. */
export function encryptTsFixture(plain: Buffer, opts: EncryptFixtureOptions = {}): Buffer {
  const scheme = opts.scheme ?? 'THUNDERCRYP3';
  const table = TABLES[scheme];
  if (!table) throw new Error('unknown scheme ' + scheme);
  const keyIndex = opts.keyIndex ?? 5;
  const segmentSize = (opts.segmentSizeKiB ?? 8) * 1024;
  const interval = opts.interval ?? 64;
  const first = opts.first ?? 3;
  const mode = opts.mode ?? 0;

  const header = Buffer.alloc(512);
  header[53] = keyIndex;
  header[452] = segmentSize / 1024;
  header[453] = mode;
  header[454] = interval;
  header[457] = first;
  header.write(scheme, 500, 12, 'latin1');

  const cipher = crypto.createCipheriv('aes-256-ecb', Buffer.from(table[keyIndex]!, 'hex'), null);
  cipher.setAutoPadding(false);

  const out: Buffer[] = [header];
  for (let i = 0, seg = 0; i < plain.length; i += segmentSize, seg += 1) {
    const chunk = plain.subarray(i, Math.min(i + segmentSize, plain.length));
    const shouldEncrypt = interval === 0 || seg === first || (seg > first && seg % interval === 1);
    const encLen = chunk.length - (chunk.length % 16);
    if (shouldEncrypt && encLen > 0) {
      out.push(cipher.update(chunk.subarray(0, encLen)));
      if (encLen < chunk.length) out.push(chunk.subarray(encLen));
    } else {
      out.push(chunk);
    }
  }
  return Buffer.concat(out);
}
