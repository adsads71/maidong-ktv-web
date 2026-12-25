import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planFfmpeg, buildFfmpegArgs } from '../src/stream/ffmpegPlan.js';
import { probeTsFile } from '../src/stream/probe.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-'));
const ts = path.join(dir, 'in.ts');
execFileSync('ffmpeg', [
  '-y', '-v', 'error',
  '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=25',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
  '-f', 'lavfi', '-i', 'sine=frequency=660:sample_rate=44100',
  '-map', '0:v', '-map', '1:a', '-map', '2:a', '-t', '5',
  '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '25',
  '-c:a', 'mp2', '-b:a', '128k', '-f', 'mpegts', ts,
]);
const probe = await probeTsFile(ts);
console.log('probe', JSON.stringify(probe));
const outDir = path.join(dir, 'out');
fs.mkdirSync(outDir);
const plan = planFfmpeg(probe, 0);
console.log('plan', JSON.stringify(plan));
const args = buildFfmpegArgs({ plan, outDir });
const r = spawnSync('ffmpeg', args, { input: fs.readFileSync(ts) });
console.log('status', r.status, 'stderr', r.stderr.toString().slice(0, 800));
console.log('files', fs.readdirSync(outDir).sort());
for (const f of fs.readdirSync(outDir).filter((x) => x.endsWith('.m3u8'))) {
  console.log('---', f, '\n' + fs.readFileSync(path.join(outDir, f), 'utf8').slice(0, 400));
}
