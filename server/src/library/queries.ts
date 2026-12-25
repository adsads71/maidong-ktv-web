import Database from 'better-sqlite3';
import type { Song } from '../types.js';

export function toMusicno(filename: string | null | undefined, id: string): string {
  const name = (filename ?? '').trim();
  if (!name) return id;
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

// Ported from upstream MuseDatabase.kt (SONG_SELECT / RECOMMEND_ORDER).
const SONG_SELECT =
  'SELECT s.id, s.name, s.name_cap, s.name_full, s.lang, s.filename, ' +
  's.path, s.accomp, s.hot_score, s.local_hot_score, s.lyrics, ' +
  "s.original, s.accomp as accomp_path, '' as p_origin, '' as p_accomp, " +
  "(SELECT group_concat(sg.name,'、') FROM song_singer_relations ssr " +
  'INNER JOIN singers sg ON sg.id=ssr.singer_id WHERE ssr.song_id=s.id) AS singer_names, ' +
  's.o_mode_channels_str FROM songs s ';
const RECOMMEND_ORDER = 'ORDER BY s.rec_score DESC, s.local_hot_score DESC, s.hot_score DESC';

const SONG_COLUMNS = ['name', 'name_cap', 'name_full', 'name_trim'];
const SINGER_COLUMNS = ['name', 'name_cap', 'name_full', 'name_trim'];

interface SongRow {
  id: string;
  name: string | null;
  name_cap: string | null;
  name_full: string | null;
  lang: string | null;
  filename: string | null;
  path: string | null;
  accomp: string | number | null;
  hot_score: number | null;
  local_hot_score: number | null;
  lyrics: string | null;
  original: string | null;
  singer_names: string | null;
}

function songFromRow(row: SongRow): Song {
  const language = (row.lang ?? '').trim();
  const candidate = row.filename == null ? null : String(row.filename);
  return {
    id: String(row.id),
    musicno: toMusicno(candidate, String(row.id)),
    title: row.name == null ? '' : String(row.name),
    singer: row.singer_names && row.singer_names.trim() ? row.singer_names : '未知歌手',
    category: language || '国语',
    language,
    filename: candidate,
    accomp: Number.parseInt(String(row.accomp ?? '').trim(), 10) || 0,
  };
}

/**
 * Ported from textKeywordCondition in upstream MuseDatabase.kt.
 * Latin queries use indexed prefix GLOB on pinyin columns; Chinese queries use LIKE on text columns.
 */
function textKeywordCondition(
  query: string,
  tableAlias: string,
  columns: string[],
  args: unknown[],
): string {
  const latin = /^[\x00-\x7F]*$/.test(query);
  if (latin) {
    const pattern = query.toUpperCase().replaceAll('[', '[[]') + '*';
    const indexedFiltered = columns.filter((c) => c === 'name_cap' || c === 'name_full');
    const indexed = indexedFiltered.length ? indexedFiltered : columns;
    for (let i = 0; i < indexed.length; i += 1) args.push(pattern);
    return '(' + indexed.map((c) => `${tableAlias}${c} GLOB ?`).join(' OR ') + ')';
  }
  const pattern = `%${query}%`;
  const textFiltered = columns.filter((c) => c === 'name_trim' || c === 'name');
  const textColumns = textFiltered.length ? textFiltered : columns;
  for (let i = 0; i < textColumns.length; i += 1) args.push(pattern);
  return '(' + textColumns.map((c) => `${tableAlias}${c} LIKE ?`).join(' OR ') + ')';
}

export class MuseDb {
  private constructor(private readonly db: Database.Database) {}

  static open(filePath: string): MuseDb {
    return new MuseDb(new Database(filePath, { readonly: true, fileMustExist: true }));
  }

  close(): void {
    this.db.close();
  }

  private songs(sql: string, args: unknown[] = []): Song[] {
    const rows = this.db.prepare(sql).all(...args) as SongRow[];
    return rows.map(songFromRow);
  }

  searchSongs(keyword: string, offset: number, limit: number): Song[] {
    const query = keyword.trim();
    if (!query) return [];
    const args: unknown[] = [];
    const condition = textKeywordCondition(query, 's.', SONG_COLUMNS, args);
    args.push(limit, offset);
    return this.songs(
      `${SONG_SELECT} WHERE s.deleted_at IS NULL AND ${condition} ${RECOMMEND_ORDER}, s.name ASC LIMIT ? OFFSET ?`,
      args,
    );
  }

  searchSongsBySingerKeyword(keyword: string, offset: number, limit: number): Song[] {
    const query = keyword.trim();
    if (!query) return [];
    const args: unknown[] = [];
    const singerCondition = textKeywordCondition(query, 'sg.', SINGER_COLUMNS, args);
    args.push(limit, offset);
    return this.songs(
      `${SONG_SELECT} WHERE s.deleted_at IS NULL AND EXISTS (` +
        'SELECT 1 FROM song_singer_relations ssr ' +
        'INNER JOIN singers sg ON sg.id=ssr.singer_id ' +
        `WHERE ssr.song_id=s.id AND sg.deleted_at IS NULL AND ${singerCondition}) ` +
        `${RECOMMEND_ORDER} LIMIT ? OFFSET ?`,
      args,
    );
  }

  hotSongs(offset: number, limit: number): Song[] {
    return this.songs(
      `${SONG_SELECT} WHERE s.deleted_at IS NULL ${RECOMMEND_ORDER} LIMIT ? OFFSET ?`,
      [limit, offset],
    );
  }

  songById(id: string): Song | null {
    const rows = this.songs(`${SONG_SELECT} WHERE s.id=? AND s.deleted_at IS NULL LIMIT 1`, [id]);
    return rows[0] ?? null;
  }
}

export function openMuseDb(filePath: string): MuseDb {
  return MuseDb.open(filePath);
}
