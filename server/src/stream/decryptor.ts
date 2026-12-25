import crypto from 'node:crypto';
import { HHC1_KEYS, HHC2_KEYS, THUNDER_KEYS } from './keys.js';

export type Scheme = 'THUNDERCRYP3' | 'HHCMUSECRYP1' | 'HHCMUSECRYP2' | 'plain';
export type DecryptErrorCode = 'UNKNOWN_ENCRYPTION' | 'UNSUPPORTED_MODE' | 'BAD_HEADER';

export class DecryptError extends Error {
  readonly code: DecryptErrorCode;

  constructor(code: DecryptErrorCode, message: string) {
    super(message);
    this.name = 'DecryptError';
    this.code = code;
  }
}

export interface EncryptionInfo {
  scheme: Scheme;
  keyIndex?: number;
  segmentSize?: number;
  interval?: number;
  firstEncryptedSegment?: number;
}

const HEADER_SIZE = 512;

const SIGNATURES: Array<{ sig: string; scheme: Exclude<Scheme, 'plain'>; keys: readonly string[] }> = [
  { sig: 'THUNDERCRYP3', scheme: 'THUNDERCRYP3', keys: THUNDER_KEYS },
  { sig: 'HHCMUSECRYP1', scheme: 'HHCMUSECRYP1', keys: HHC1_KEYS },
  { sig: 'HHCMUSECRYP2', scheme: 'HHCMUSECRYP2', keys: HHC2_KEYS },
];

/** Ported from upstream TsDecryptor.kt (isEncrypted + header field parsing). */
export function detectEncryption(header: Uint8Array): EncryptionInfo {
  if (header.length < HEADER_SIZE) {
    throw new DecryptError('BAD_HEADER', 'TS header is shorter than 512 bytes');
  }
  if (header[0] === 0x47) return { scheme: 'plain' };
  const sigText = Buffer.from(header.subarray(500, 512)).toString('latin1');
  const match = SIGNATURES.find((entry) => entry.sig === sigText);
  if (!match) {
    throw new DecryptError('UNKNOWN_ENCRYPTION', `Unknown encryption signature: ${JSON.stringify(sigText)}`);
  }
  const keyIndex = header[53]! & 0x0f;
  const segmentSize = header[452]! * 1024;
  const mode = header[453]!;
  const interval = header[454]!;
  const firstEncryptedSegment = header[457]!;
  if (!segmentSize) throw new DecryptError('BAD_HEADER', 'Invalid encrypted segment size');
  if (mode !== 0) throw new DecryptError('UNSUPPORTED_MODE', `Unsupported Thunder encryption mode: ${mode}`);
  return { scheme: match.scheme, keyIndex, segmentSize, interval, firstEncryptedSegment };
}

function shouldDecrypt(segmentIndex: number, firstEncryptedSegment: number, interval: number): boolean {
  if (interval === 0) return true;
  return (
    segmentIndex === firstEncryptedSegment ||
    (segmentIndex > firstEncryptedSegment && segmentIndex % interval === 1)
  );
}

/**
 * Streaming TS decryptor. The first 512 bytes (header) are consumed by the constructor;
 * push() the remaining body chunks and call end() to flush the last partial segment.
 */
export class TsStreamDecryptor {
  readonly info: EncryptionInfo;
  private readonly decipher: ReturnType<typeof crypto.createDecipheriv> | null;
  private readonly segmentSize: number;
  private readonly interval: number;
  private readonly firstEncryptedSegment: number;
  private pending: Buffer = Buffer.alloc(0);
  private plainPrefix: Buffer | null = null;
  private segmentIndex = 0;

  constructor(header: Uint8Array, info?: EncryptionInfo) {
    this.info = info ?? detectEncryption(header);
    if (this.info.scheme === 'plain') {
      this.decipher = null;
      this.segmentSize = 0;
      this.interval = 0;
      this.firstEncryptedSegment = 0;
      // Plain TS keeps its first 512 bytes as media data; emit them on the first push/end.
      this.plainPrefix = Buffer.from(header.subarray(0, HEADER_SIZE));
      return;
    }
    const entry = SIGNATURES.find((candidate) => candidate.scheme === this.info.scheme);
    if (!entry) throw new DecryptError('UNKNOWN_ENCRYPTION', `Unknown scheme: ${this.info.scheme}`);
    const keyHex = entry.keys[this.info.keyIndex ?? 0];
    if (!keyHex) throw new DecryptError('BAD_HEADER', `Invalid key index: ${this.info.keyIndex}`);
    this.segmentSize = this.info.segmentSize ?? 0;
    if (!this.segmentSize) throw new DecryptError('BAD_HEADER', 'Invalid encrypted segment size');
    this.interval = this.info.interval ?? 0;
    this.firstEncryptedSegment = this.info.firstEncryptedSegment ?? 0;
    this.decipher = crypto.createDecipheriv('aes-256-ecb', Buffer.from(keyHex, 'hex'), null);
    this.decipher.setAutoPadding(false);
  }

  push(chunk: Uint8Array): Buffer {
    if (this.info.scheme === 'plain') {
      const prefix = this.plainPrefix;
      this.plainPrefix = null;
      const body = Buffer.from(chunk);
      return prefix ? Buffer.concat([prefix, body]) : body;
    }
    if (chunk.length === 0) return Buffer.alloc(0);
    this.pending = this.pending.length
      ? Buffer.concat([this.pending, Buffer.from(chunk)])
      : Buffer.from(chunk);
    const out: Buffer[] = [];
    while (this.pending.length >= this.segmentSize) {
      const segment = this.pending.subarray(0, this.segmentSize);
      this.pending = this.pending.subarray(this.segmentSize);
      out.push(this.processSegment(segment));
    }
    return out.length ? Buffer.concat(out) : Buffer.alloc(0);
  }

  end(): Buffer {
    if (this.info.scheme === 'plain') {
      const prefix = this.plainPrefix;
      this.plainPrefix = null;
      return prefix ?? Buffer.alloc(0);
    }
    if (!this.pending.length) return Buffer.alloc(0);
    const segment = this.pending;
    this.pending = Buffer.alloc(0);
    return this.processSegment(segment);
  }

  private processSegment(segment: Buffer): Buffer {
    const index = this.segmentIndex;
    this.segmentIndex += 1;
    if (!shouldDecrypt(index, this.firstEncryptedSegment, this.interval)) return segment;
    const encryptedLength = segment.length - (segment.length % 16);
    if (encryptedLength <= 0) return segment;
    const decrypted = this.decipher!.update(segment.subarray(0, encryptedLength));
    return encryptedLength < segment.length
      ? Buffer.concat([decrypted, segment.subarray(encryptedLength)])
      : decrypted;
  }
}
