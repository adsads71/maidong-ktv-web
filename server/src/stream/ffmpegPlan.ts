import type { ProbeResult } from './probe.js';

export type UnsupportedMediaCode = 'NO_AUDIO' | 'NO_VIDEO' | 'VIDEO_CODEC';

export class UnsupportedMediaError extends Error {
  readonly code: UnsupportedMediaCode;

  constructor(code: UnsupportedMediaCode, message: string) {
    super(message);
    this.name = 'UnsupportedMediaError';
    this.code = code;
  }
}

export const HLS_FILES = {
  video: 'video.m3u8',
  original: 'audio_original.m3u8',
  accompany: 'audio_accompany.m3u8',
} as const;

export interface FfmpegPlan {
  layout: 'dual' | 'split' | 'single';
  hasAccompany: boolean;
  filterComplex: string | null;
  audioMap: string[];
}

/**
 * Audio layout decisions (ported from upstream KtvVideoView / MainActivity):
 * - 2+ audio tracks: a:0 = original, a:1 = accompaniment
 * - 1 audio track with accomp=1/2 (stereo): split channels via pan filters
 * - otherwise: single audio track
 */
export function planFfmpeg(probe: ProbeResult, accomp: number): FfmpegPlan {
  if (!probe.videoCodec) throw new UnsupportedMediaError('NO_VIDEO', '歌曲流没有视频轨');
  if (probe.videoCodec !== 'h264') {
    throw new UnsupportedMediaError('VIDEO_CODEC', `不支持的视频编码: ${probe.videoCodec}`);
  }
  const audioStreams = probe.audioStreams;
  if (!audioStreams.length) throw new UnsupportedMediaError('NO_AUDIO', '歌曲流没有音频轨');

  if (audioStreams.length >= 2) {
    return { layout: 'dual', hasAccompany: true, filterComplex: null, audioMap: ['0:a:0', '0:a:1'] };
  }

  const channels = audioStreams[0]?.channels ?? 0;
  if ((accomp === 1 || accomp === 2) && channels >= 2) {
    const originalChannel = accomp === 1 ? 1 : 0;
    const accompanyChannel = accomp === 1 ? 0 : 1;
    const filterComplex =
      `[0:a:0]pan=stereo|c0=c${originalChannel}|c1=c${originalChannel}[original];` +
      `[0:a:0]pan=stereo|c0=c${accompanyChannel}|c1=c${accompanyChannel}[accompany]`;
    return {
      layout: 'split',
      hasAccompany: true,
      filterComplex,
      audioMap: ['[original]', '[accompany]'],
    };
  }

  return { layout: 'single', hasAccompany: false, filterComplex: null, audioMap: ['0:a:0'] };
}

const VAR_STREAM_MAP =
  'v:0,agroup:aud,name:video,default:yes ' +
  'a:0,agroup:aud,name:audio_original,default:yes ' +
  'a:1,agroup:aud,name:audio_accompany';

export function buildFfmpegArgs(opts: { plan: FfmpegPlan; outDir: string }): string[] {
  const dir = opts.outDir.replace(/\\/g, '/').replace(/\/+$/, '');
  const { plan } = opts;
  const args: string[] = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'mpegts',
    '-i',
    'pipe:0',
    '-map',
    '0:v:0',
  ];
  for (const stream of plan.audioMap) args.push('-map', stream);
  if (plan.filterComplex) args.push('-filter_complex', plan.filterComplex);
  args.push(
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-ar',
    '44100',
    '-ac',
    '2',
    '-f',
    'hls',
    '-hls_time',
    '4',
    '-hls_playlist_type',
    'event',
    '-hls_list_size',
    '0',
  );
  if (plan.hasAccompany) {
    args.push(
      '-hls_segment_filename',
      `${dir}/%v_%05d.ts`,
      '-var_stream_map',
      VAR_STREAM_MAP,
      `${dir}/%v.m3u8`,
    );
  } else {
    args.push('-hls_segment_filename', `${dir}/v_%05d.ts`, `${dir}/${HLS_FILES.video}`);
  }
  return args;
}
