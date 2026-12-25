import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openMuseDb, toMusicno } from './queries.js';

function fixtureFile(): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'muse-')), 'muse.db');
  const db = new Database(file);
  db.exec(`
    CREATE TABLE songs (id TEXT PRIMARY KEY, name TEXT, name_cap TEXT, name_full TEXT, name_trim TEXT, lang TEXT,
      filename TEXT, path TEXT, accomp TEXT, hot_score INTEGER, local_hot_score INTEGER, rec_score REAL,
      lyrics TEXT, original TEXT, o_mode_channels_str TEXT, deleted_at TEXT);
    CREATE TABLE singers (id TEXT PRIMARY KEY, name TEXT, name_cap TEXT, name_full TEXT, name_trim TEXT, deleted_at TEXT);
    CREATE TABLE song_singer_relations (song_id TEXT, singer_id TEXT);
    INSERT INTO songs VALUES ('s1','月亮代表我的心','YLDWDWX','yueliangdaibiaowodexin','月亮代表我的心','国语','1001.ts','','1',90,0,100,'','','',NULL);
    INSERT INTO songs VALUES ('s2','后来','HL','houlai','后来','国语','1002','','2',80,0,90,'','','',NULL);
    INSERT INTO songs VALUES ('s3','删除的歌','SCDG','shanchudege','删除的歌','国语','1003.ts','','0',99,0,99,'','','','2026-01-01');
    INSERT INTO songs VALUES ('s4','Hello','HELLO','hello','Hello','英语',NULL,'','0',70,0,80,'','','',NULL);
    INSERT INTO singers VALUES ('g1','邓丽君','DLJ','denglijun','邓丽君',NULL),('g2','刘若英','LRY','liuruoying','刘若英',NULL);
    INSERT INTO song_singer_relations VALUES ('s1','g1'),('s2','g2');
  `);
  db.close();
  return file;
}

describe('MuseDb', () => {
  let db: ReturnType<typeof openMuseDb>;
  beforeEach(() => {
    db = openMuseDb(fixtureFile());
  });

  it('derives musicno from filename or id', () => {
    expect(toMusicno('1001.ts', 's1')).toBe('1001');
    expect(toMusicno('1002', 's2')).toBe('1002');
    expect(toMusicno(null, 's4')).toBe('s4');
    expect(toMusicno('', 's5')).toBe('s5');
    expect(toMusicno('abc.tar.ts', 's6')).toBe('abc.tar');
  });

  it('searches Chinese title and maps row fields', () => {
    const rows = db.searchSongs('月亮', 0, 10);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 's1',
      musicno: '1001',
      title: '月亮代表我的心',
      singer: '邓丽君',
      language: '国语',
      category: '国语',
      filename: '1001.ts',
      accomp: 1,
    });
  });

  it('searches latin by pinyin prefix (case-insensitive)', () => {
    expect(db.searchSongs('hl', 0, 10).map((s) => s.id)).toEqual(['s2']);
    expect(db.searchSongs('zzz', 0, 10)).toEqual([]);
  });

  it('searches songs by singer keyword (Chinese and pinyin)', () => {
    expect(db.searchSongsBySingerKeyword('刘', 0, 10).map((s) => s.id)).toEqual(['s2']);
    expect(db.searchSongsBySingerKeyword('lry', 0, 10).map((s) => s.id)).toEqual(['s2']);
  });

  it('hot songs honor rec_score order and exclude deleted', () => {
    expect(db.hotSongs(0, 10).map((s) => s.id)).toEqual(['s1', 's2', 's4']);
    expect(db.hotSongs(1, 1).map((s) => s.id)).toEqual(['s2']);
  });

  it('gets song by id and excludes deleted', () => {
    expect(db.songById('s2')?.title).toBe('后来');
    expect(db.songById('s3')).toBeNull();
    expect(db.songById('nope')).toBeNull();
  });
});
