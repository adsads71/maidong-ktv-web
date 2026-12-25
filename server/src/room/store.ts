import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import type { Song, VocalMode } from '../types.js';

export interface PersistedRoom {
  queue: Song[];
  vocalMode: VocalMode;
  musicVolume: number;
}

export interface RoomStore {
  load(): PersistedRoom | null;
  save(data: PersistedRoom): void;
}

function isSong(value: unknown): value is Song {
  if (!value || typeof value !== 'object') return false;
  const song = value as Record<string, unknown>;
  return (
    typeof song.id === 'string' &&
    typeof song.musicno === 'string' &&
    typeof song.title === 'string' &&
    typeof song.singer === 'string' &&
    typeof song.category === 'string' &&
    typeof song.language === 'string' &&
    (song.filename === null || typeof song.filename === 'string') &&
    typeof song.accomp === 'number'
  );
}

export function createRoomStore(dbPath: string): RoomStore {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.exec(
    'CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)',
  );
  const selectStmt = db.prepare('SELECT json FROM room_state WHERE id = 1');
  const upsertStmt = db.prepare(
    'INSERT INTO room_state (id, json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json',
  );

  return {
    load(): PersistedRoom | null {
      try {
        const row = selectStmt.get() as { json?: string } | undefined;
        if (!row?.json) return null;
        const parsed = JSON.parse(row.json) as Record<string, unknown>;
        if (!parsed || typeof parsed !== 'object') return null;
        if (!Array.isArray(parsed.queue) || !parsed.queue.every(isSong)) return null;
        if (parsed.vocalMode !== 'original' && parsed.vocalMode !== 'accompany') return null;
        if (
          typeof parsed.musicVolume !== 'number' ||
          !Number.isInteger(parsed.musicVolume) ||
          parsed.musicVolume < 0 ||
          parsed.musicVolume > 100
        ) {
          return null;
        }
        return {
          queue: parsed.queue as Song[],
          vocalMode: parsed.vocalMode,
          musicVolume: parsed.musicVolume,
        };
      } catch {
        return null;
      }
    },
    save(data: PersistedRoom): void {
      upsertStmt.run(JSON.stringify(data));
    },
  };
}
