import fs from 'node:fs';
import path from 'node:path';

interface CacheDirInfo {
  name: string;
  dir: string;
  bytes: number;
  mtimeMs: number;
  done: boolean;
}

function directoryBytes(dir: string): number {
  let total = 0;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) total += directoryBytes(full);
    else {
      try {
        total += fs.statSync(full).size;
      } catch {
        /* ignore */
      }
    }
  }
  return total;
}

export class StreamCache {
  constructor(
    private readonly rootDir: string,
    private readonly maxBytes: number,
  ) {}

  dirFor(musicno: string): string {
    return path.join(this.rootDir, musicno);
  }

  hasDone(musicno: string): boolean {
    return fs.existsSync(path.join(this.dirFor(musicno), 'done'));
  }

  markDone(musicno: string): void {
    fs.mkdirSync(this.dirFor(musicno), { recursive: true });
    fs.writeFileSync(path.join(this.dirFor(musicno), 'done'), '');
  }

  touch(musicno: string): void {
    const dir = this.dirFor(musicno);
    try {
      const now = new Date();
      fs.utimesSync(dir, now, now);
    } catch {
      /* directory missing */
    }
  }

  cleanupIncomplete(protectedMusicno?: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.rootDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name === protectedMusicno) continue;
      const dir = path.join(this.rootDir, entry.name);
      if (!fs.existsSync(path.join(dir, 'done'))) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }

  totalBytes(): number {
    return this.listDirs().reduce((sum, entry) => sum + entry.bytes, 0);
  }

  evictIfNeeded(protectedMusicno?: string): void {
    let total = this.totalBytes();
    if (total <= this.maxBytes) return;
    const candidates = this.listDirs()
      .filter((entry) => entry.done && entry.name !== protectedMusicno)
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of candidates) {
      if (total <= this.maxBytes) break;
      fs.rmSync(entry.dir, { recursive: true, force: true });
      total -= entry.bytes;
    }
  }

  private listDirs(): CacheDirInfo[] {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(this.rootDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const result: CacheDirInfo[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dir = path.join(this.rootDir, entry.name);
      let mtimeMs = 0;
      try {
        mtimeMs = fs.statSync(dir).mtimeMs;
      } catch {
        continue;
      }
      result.push({
        name: entry.name,
        dir,
        bytes: directoryBytes(dir),
        mtimeMs,
        done: fs.existsSync(path.join(dir, 'done')),
      });
    }
    return result;
  }
}
