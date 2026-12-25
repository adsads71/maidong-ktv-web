import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createRoomStore } from './store.js';

const song = {
  id: 'a',
  musicno: 'a',
  title: '歌a',
  singer: '歌手',
  category: '国语',
  language: '国语',
  filename: 'a.ts',
  accomp: 0,
};

describe('createRoomStore', () => {
  it('round-trips persisted room state', () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'room-')), 'state.db');
    const store = createRoomStore(dbPath);
    expect(store.load()).toBeNull();
    store.save({ queue: [song], vocalMode: 'accompany', musicVolume: 40 });
    expect(createRoomStore(dbPath).load()).toEqual({
      queue: [song],
      vocalMode: 'accompany',
      musicVolume: 40,
    });
  });

  it('returns null for corrupt json or wrong shape without throwing', () => {
    const dbPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'room-')), 'state.db');
    const store = createRoomStore(dbPath);
    store.save({ queue: [], vocalMode: 'original', musicVolume: 85 });
    const db = new Database(dbPath);
    db.prepare('UPDATE room_state SET json = ? WHERE id = 1').run('{bad');
    db.close();
    expect(store.load()).toBeNull();
    store.save({ queue: 'nope' as any, vocalMode: 'x' as any, musicVolume: 999 });
    expect(store.load()).toBeNull();
  });
});
