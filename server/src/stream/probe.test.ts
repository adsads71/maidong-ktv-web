import { describe, expect, it } from 'vitest';
import { parseProbeJson, probeTsFile } from './probe.js';

const sample = JSON.stringify({
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264' },
    { index: 1, codec_type: 'audio', codec_name: 'mp2', channels: 2 },
    { index: 2, codec_type: 'audio', codec_name: 'mp2', channels: 2 },
  ],
});

describe('probe', () => {
  it('parses video and audio streams from ffprobe json', () => {
    expect(parseProbeJson(sample)).toEqual({
      videoCodec: 'h264',
      audioStreams: [
        { index: 1, codec: 'mp2', channels: 2 },
        { index: 2, codec: 'mp2', channels: 2 },
      ],
    });
    expect(parseProbeJson(JSON.stringify({ streams: [] }))).toEqual({ videoCodec: null, audioStreams: [] });
  });

  it('runs ffprobe through the injected runner', async () => {
    const calls: Array<{ bin: string; args: string[] }> = [];
    const result = await probeTsFile('/tmp/probe.ts', async (bin, args) => {
      calls.push({ bin, args });
      return sample;
    });
    expect(result.videoCodec).toBe('h264');
    expect(calls[0]!.bin).toBe('ffprobe');
    expect(calls[0]!.args).toContain('-show_streams');
    expect(calls[0]!.args).toContain('/tmp/probe.ts');
  });
});
