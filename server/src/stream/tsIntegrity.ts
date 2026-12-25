const TS_PACKET_SIZE = 188;
const SYNC_BYTE = 0x47;

export class TsIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TsIntegrityError';
  }
}

/** Validates decrypted MPEG-TS framing across arbitrary chunk boundaries. */
export class TsPacketChecker {
  private carry: Buffer = Buffer.alloc(0);
  private packets = 0;

  get packetCount(): number {
    return this.packets;
  }

  push(chunk: Buffer): void {
    if (!chunk.length) return;
    const data = this.carry.length ? Buffer.concat([this.carry, chunk]) : chunk;
    let offset = 0;
    while (data.length - offset >= TS_PACKET_SIZE) {
      if (data[offset] !== SYNC_BYTE) {
        throw new TsIntegrityError('TS sync byte missing');
      }
      this.packets += 1;
      offset += TS_PACKET_SIZE;
    }
    this.carry = offset === data.length ? Buffer.alloc(0) : Buffer.from(data.subarray(offset));
  }

  end(): void {
    if (this.carry.length !== 0) {
      throw new TsIntegrityError('TS stream ended mid-packet');
    }
    if (this.packets === 0) {
      throw new TsIntegrityError('TS stream contains no packets');
    }
  }
}
