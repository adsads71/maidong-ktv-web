import { HLS_FILES } from './ffmpegPlan.js';

export interface MasterOptions {
  hasAccompany: boolean;
  defaultVocal?: 'original' | 'accompany';
}

export function buildMasterPlaylist(opts: MasterOptions): string {
  const defaultOriginal = (opts.defaultVocal ?? 'original') === 'original';
  const lines = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-INDEPENDENT-SEGMENTS'];

  if (opts.hasAccompany) {
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="原唱",LANGUAGE="zh",DEFAULT=${defaultOriginal ? 'YES' : 'NO'},AUTOSELECT=YES,URI="${HLS_FILES.original}"`,
    );
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="伴唱",LANGUAGE="zh",DEFAULT=${defaultOriginal ? 'NO' : 'YES'},AUTOSELECT=YES,URI="${HLS_FILES.accompany}"`,
    );
    lines.push('#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO="aud"');
    lines.push(HLS_FILES.video);
  } else {
    lines.push('#EXT-X-STREAM-INF:BANDWIDTH=2000000');
    lines.push(HLS_FILES.video);
  }
  return lines.join('\n') + '\n';
}
