import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { handleWorkerMethod, type WorkerState } from './workerHandlers.js';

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
    INSERT INTO songs VALUES ('s5','月亮之上','YLZS','yueliangzhishang','月亮之上','国语','1005.ts','','0',85,0,95,'','','',NULL);
    INSERT INTO songs VALUES ('s2','后来','HL','houlai','后来','国语','1002','','2',80,0,90,'','','',NULL);
    INSERT INTO songs VALUES ('s3','删除的歌','SCDG','shanchudege','删除的歌','国语','1003.ts','','0',99,0,99,'','','','2026-01-01');
    INSERT INTO songs VALUES ('s4','Hello','HELLO','hello','Hello','英语',NULL,'','0',70,0,80,'','','',NULL);
    INSERT INTO singers VALUES ('g1','邓丽君','DLJ','denglijun','邓丽君',NULL),('g2','刘若英','LRY','liuruoying','刘若英',NULL),('g3','凤凰传奇','FHCQ','fenghuangchuanqi','凤凰传奇',NULL);
    INSERT INTO song_singer_relations VALUES ('s1','g1'),('s2','g2'),('s5','g3');
  `);
  db.close();
  return file;
}

describe('handleWorkerMethod', () => {
  it('opens, searches with hasMore, serves hot/getSong and rejects after close', () => {
    const state: WorkerState = { db: null };
    expect(handleWorkerMethod(state, 'open', { path: fixtureFile() })).toEqual({ ready: true });

    const page1 = handleWorkerMethod(state, 'search', { q: '月亮', type: 'song', page: 1, pageSize: 1 }) as any;
    expect(page1.songs.map((s: any) => s.id)).toEqual(['s1']);
    expect(page1.hasMore).toBe(true);
    const page2 = handleWorkerMethod(state, 'search', { q: '月亮', type: 'song', page: 2, pageSize: 1 }) as any;
    expect(page2.songs.map((s: any) => s.id)).toEqual(['s5']);
    expect(page2.hasMore).toBe(false);

    const singer = handleWorkerMethod(state, 'search', { q: '刘', type: 'singer', page: 1, pageSize: 20 }) as any;
    expect(singer.songs.map((s: any) => s.id)).toEqual(['s2']);

    const hot = handleWorkerMethod(state, 'hot', { page: 1, pageSize: 2 }) as any;
    expect(hot.songs.map((s: any) => s.id)).toEqual(['s1', 's5']);
    expect(hot.hasMore).toBe(true);

    expect((handleWorkerMethod(state, 'getSong', { id: 's2' }) as any)?.title).toBe('后来');
    expect(handleWorkerMethod(state, 'getSong', { id: 'nope' })).toBeNull();

    expect(handleWorkerMethod(state, 'close')).toEqual({});
    expect(() => handleWorkerMethod(state, 'search', { q: '月亮', type: 'song', page: 1, pageSize: 20 })).toThrow();
  });
});
