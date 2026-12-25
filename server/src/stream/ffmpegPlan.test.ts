import { describe, expect, it } from 'vitest';
import { buildFfmpegArgs, planFfmpeg, UnsupportedMediaError } from './ffmpegPlan.js';

const probe = (audio: number, channels = 2, videoCodec = 'h264') => ({
  videoCodec,
  audioStreams: Array.from({ length: audio }, (_, i) => ({ index: i + 1, codec: 'mp2', channels })),
});

describe('ffmpegPlan', () => {
  it('dual audio tracks become original + accompany', () => {
    expect(planFfmpeg(probe(2), 0)).toEqual({
      layout: 'dual',
      hasAccompany: true,
      filterComplex: null,
      audioMap: ['0:a:0', '0:a:1'],
    });
  });

  it('single track with accomp=1 splits right=original, left=accompany', () => {
    const p = planFfmpeg(probe(1), 1);
    expect(p.layout).toBe('split');
    expect(p.filterComplex).toBe(
      '[0:a:0]pan=stereo|c0=c1|c1=c1[original];[0:a:0]pan=stereo|c0=c0|c1=c0[accompany]',
    );
    expect(p.audioMap).toEqual(['[original]', '[accompany]']);
  });

  it('accomp=2 swaps channels; mono or accomp=0 degrades to single', () => {
    expect(planFfmpeg(probe(1), 2).filterComplex).toContain('[0:a:0]pan=stereo|c0=c0|c1=c0[original]');
    expect(planFfmpeg(probe(1), 0)).toMatchObject({ layout: 'single', hasAccompany: false, audioMap: ['0:a:0'] });
    expect(planFfmpeg(probe(1, 1), 1)).toMatchObject({ layout: 'single', hasAccompany: false });
  });

  it('rejects non-h264 video and missing audio', () => {
    expect(() => planFfmpeg(probe(1, 2, 'hevc'), 0)).toThrowError(UnsupportedMediaError);
    expect(() => planFfmpeg(probe(0), 0)).toThrowError(UnsupportedMediaError);
  });

  it('args copy video, transcode aac, emit hls files', () => {
    const args = buildFfmpegArgs({ plan: planFfmpeg(probe(2), 0), outDir: '/out' }).join(' ');
    expect(args).toContain('-c:v copy');
    expect(args).toContain('-c:a aac');
    expect(args).toContain('-hls_time 4');
    expect(args).toContain('%v.m3u8');
    expect(args).toContain('name:video');
    expect(args).toContain('name:audio_original');
    expect(args).toContain('name:audio_accompany');
    const single = buildFfmpegArgs({ plan: planFfmpeg(probe(1), 0), outDir: '/out' }).join(' ');
    expect(single).not.toContain('audio_accompany.m3u8');
    expect(single).toContain('video.m3u8');
    const splitArgs = buildFfmpegArgs({ plan: planFfmpeg(probe(1), 1), outDir: '/out' }).join(' ');
    expect(splitArgs).toContain('-filter_complex');
    expect(splitArgs).toContain('[original]');
  });
});
