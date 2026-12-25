import { describe, expect, it } from 'vitest';
import { TsIntegrityError, TsPacketChecker } from './tsIntegrity.js';

function packets(count: number): Buffer {
  const out = Buffer.alloc(count * 188);
  for (let i = 0; i < count; i += 1) out[i * 188] = 0x47;
  return out;
}

describe('TsPacketChecker', () => {
  it('accepts valid packets split at arbitrary chunk boundaries', () => {
    const checker = new TsPacketChecker();
    const data = packets(5);
    let offset = 0;
    for (const size of [1, 100, 187, 189, 300, 1000]) {
      if (offset >= data.length) break;
      checker.push(data.subarray(offset, Math.min(offset + size, data.length)));
      offset += size;
    }
    if (offset < data.length) checker.push(data.subarray(offset));
    expect(() => checker.end()).not.toThrow();
    expect(checker.packetCount).toBe(5);
  });

  it('rejects a packet with a missing sync byte', () => {
    const checker = new TsPacketChecker();
    const bad = packets(2);
    bad[188] = 0x00;
    expect(() => checker.push(bad)).toThrowError(TsIntegrityError);
  });

  it('rejects a stream that ends mid-packet or empty', () => {
    const trailing = new TsPacketChecker();
    trailing.push(packets(1));
    trailing.push(Buffer.from([0x47, 0x00, 0x01]));
    expect(() => trailing.end()).toThrowError(/mid-packet/i);

    const empty = new TsPacketChecker();
    expect(() => empty.end()).toThrowError(/no packets/i);
  });
});
