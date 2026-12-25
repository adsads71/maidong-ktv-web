import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ProbeResult {
  videoCodec: string | null;
  audioStreams: Array<{ index: number; codec: string; channels: number }>;
}

export type ProbeRunner = (bin: string, args: string[]) => Promise<string>;

export function parseProbeJson(json: string): ProbeResult {
  const data = JSON.parse(json) as { streams?: Array<Record<string, unknown>> };
  const streams = Array.isArray(data.streams) ? data.streams : [];
  let videoCodec: string | null = null;
  const audioStreams: ProbeResult['audioStreams'] = [];
  for (const stream of streams) {
    if (stream.codec_type === 'video' && videoCodec === null) {
      videoCodec = typeof stream.codec_name === 'string' ? stream.codec_name : null;
    } else if (stream.codec_type === 'audio') {
      audioStreams.push({
        index: Number(stream.index ?? 0),
        codec: typeof stream.codec_name === 'string' ? stream.codec_name : '',
        channels: Number(stream.channels ?? 0),
      });
    }
  }
  return { videoCodec, audioStreams };
}

export async function probeTsFile(
  filePath: string,
  run?: ProbeRunner,
  bin = 'ffprobe',
): Promise<ProbeResult> {
  const runner: ProbeRunner =
    run ?? (async (b, args) => (await execFileAsync(b, args, { maxBuffer: 4 * 1024 * 1024 })).stdout);
  const stdout = await runner(bin, ['-v', 'error', '-show_streams', '-of', 'json', filePath]);
  return parseProbeJson(stdout);
}
