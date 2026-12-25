# 麦动 KTV 网页版 — 后端实现计划（Plan 1/2）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 建成可独立运行、可单测/集成测试的 Node 服务端：Muse 曲库同步与搜索、上游 `ktv_api.js` 取址、流式解密 + ffmpeg HLS 管线、单房间状态机、REST/WS/HLS 接口；前端与 Docker 在 Plan 2。

**Architecture:** 单进程 Fastify 服务（Node 22 ESM + TypeScript）+ 一个 `worker_threads` 查询线程。数据都在 `DATA_DIR`（默认 `./data`，容器 `/data`）。曲库 `muse.db` 只读打开；房间状态独立 `state.db`；每首歌的 HLS 缓存位于 `cache/songs/<musicno>/`。上游 Android 源码只读参照目录：`F:\OpenCode\maidong-ktv`（下文路径都相对它）。

**Tech Stack:** Node ≥22、TypeScript（strict、NodeNext、ESM）、Fastify 5 + `@fastify/static` + `@fastify/websocket`、`better-sqlite3`、`ws`（测试用）、`node:vm` 加载上游 ES5 `ktv_api.js`、系统 `ffmpeg`/`ffprobe`、Vitest、tsx。

**Spec:** `docs/superpowers/specs/2026-12-22-maidong-ktv-web-design.md`（先读它；本计划实现其中 D1–D17 与 §6–§9 的服务端部分）。上游参照 `F:\OpenCode\maidong-ktv`。

## Global Constraints

- Node ≥ 22；所有相对 import 以 `.js` 结尾（`module: NodeNext`）；`strict: true`；测试用 Vitest（`server/` 目录内 `npm test -- src/<file>.test.ts`）。
- 服务端默认：`PORT=8080`、`HOST=0.0.0.0`、`DATA_DIR=./data`、`KTV_CACHE_MAX_GB=5`、`KTV_LIBRARY_SYNC_TTL_DAYS=30`、`STATIC_DIR=./web/dist`（非法数字回退默认）。
- 响应信封：成功 `{ok:true, ...}`；失败 HTTP 4xx/5xx + `{ok:false, code, error}`；不返回 CORS 头；非 GET 请求若带 `Origin` 且与 `Host` 不同源 → 403 `BAD_ORIGIN`。
- 不采集/不暴露麦克风；无登录；单房间。
- 曲库：`library.ready` 仅在「无可用 `muse.db`」时为 false；已有旧库的更新不阻塞搜索，成功后原子替换。
- 取址：设备身份固定（`sn="2d7bb4a7d7f8"`，`mac` 首启随机 12 位十六进制存 `device.json` 复用），`maxDeviceRetries: 0`，覆盖 `regenerateDevice` 钉住 mac/sn；不做广告/demo 二次过滤，只要求返回 `http(s)`；`CONFIG.VER='2.0'`、`CONFIG.VN='4.1.3.03281430'`。
- 流媒体：视频 `-c:v copy`（仅 H.264），音频 `-c:a aac -b:a 192k -ar 44100 -ac 2`；原唱/伴唱双音轨规则：≥2 音轨 → `a:0`=原唱、`a:1`=伴唱；单音轨 + `accomp=1` → 右声道原唱/左声道伴唱；`accomp=2` → 左声道原唱/右声道伴唱；`accomp=0` 或单声道 → 单音轨。
- 房间默认：`vocalMode='original'`、`musicVolume=85`；`stateVersion` 每次持久化状态变更 +1（progress 不 +）；`epoch` 每次换歌/重唱 +1；`seekSeq` 仅在收到 `seek` 动作时 +1（用于让播放端区分远端 seek 与自身 progress 上报）；自然播完/切歌队列空 → idle（不做公放随机）。
- 许可：仓库保留上游《麦动 App 软件许可及非商用协议》，衍生版本免费、开源、禁止商用。
- 每个 Task 结束：跑相关测试通过 + `git commit`。不要一次 commit 多个 Task。

## Review Focus（规范隐含、但容易漏测的五类输入/失败）

1. CDN 流响应为空/非 200/中途截断/不是 TS → pipeline 拒绝、删除半成品缓存目录，房间进入 `phase='error'`（Task 10 测试）。
2. 旧歌的异步 `prepare` 在用户切歌/重唱后才完成（乱序）→ 结果必须被丢弃，不能覆盖当前歌状态；旧 ffmpeg 必须被杀掉（Task 11 测试，Task 10 实现取消）。
3. `/hls/:musicno/:file` 路径穿越或请求内部文件（`../state.db`、`..%2F`、`meta.json`、`done`）→ 只允许 `.m3u8`/`.ts` 文件名，其他 404（Task 13 测试）。
4. 连点两次点歌同一首、或曲库未就绪时点歌 → 409 `ALREADY_QUEUED` / 503 `LIBRARY_NOT_READY`，队列不重复（Task 12 测试）。
5. `state.db` 行损坏/字段类型错误、或队列里的歌在曲库更新后已不存在 → 服务必须还能启动（按空队列/默认值处理），不崩溃（Task 11 测试）。

---

### Task 1: 工作区脚手架、配置与基础类型

**Files:**
- Create: `package.json`（根，workspaces）、`.gitignore`、`server/package.json`、`server/tsconfig.json`、`server/vitest.config.ts`、`server/src/config.ts`、`server/src/config.test.ts`、`server/src/errors.ts`、`server/src/types.ts`、`web/package.json`（占位，Plan 2 替换）

**Interfaces:**
- Produces:
  - `server/src/config.ts`: `interface Config { port:number; host:string; dataDir:string; staticDir:string; cacheMaxBytes:number; libraryTtlDays:number }`；`loadConfig(env?: NodeJS.ProcessEnv): Config`
  - `server/src/errors.ts`: `class ApiError extends Error { constructor(status:number, code:string, message:string) }`
  - `server/src/types.ts`: `interface Song { id:string; musicno:string; title:string; singer:string; category:string; language:string; filename:string|null; accomp:number }`；`interface SongJson extends Song { favorite:boolean; playCount:number; hasOriginal:boolean; hasAccompany:boolean; hasLyric:boolean }`；`interface LibraryState { ready:boolean; syncing:boolean; progress:number; message:string; error:string|null }`；`type Phase='idle'|'preparing'|'ready'|'error'`；`type VocalMode='original'|'accompany'`；`interface RoomSnapshot { stateVersion:number; epoch:number; seekSeq:number; current:SongJson|null; next:SongJson|null; queue:SongJson[]; queueSize:number; playing:boolean; phase:Phase; error:string|null; positionSec:number; durationSec:number; streamUrl:string|null; hasAccompany:boolean; vocalMode:VocalMode; musicVolume:number; library:LibraryState }`；`function toSongJson(song: Song): SongJson`（`favorite/playCount/hasOriginal/hasAccompany/hasLyric` 固定 `false/0/false/false/false`）

- [ ] **Step 1: 建工作区文件**
  - 根 `package.json`：`{"name":"maidong-ktv-web","private":true,"workspaces":["server","web"],"engines":{"node":">=22"},"scripts":{"build":"npm run build -w server && npm run build -w web","test":"npm run test -w server","start":"node server/dist/index.js"}}`
  - `.gitignore`：`node_modules/`、`dist/`、`data/`、`*.log`、`.DS_Store`
  - `server/package.json`：`type: module`；scripts `build: tsc -p tsconfig.json`、`dev: tsx src/index.ts`、`test: vitest run`；运行依赖安装 `fastify @fastify/static @fastify/websocket better-sqlite3`；开发依赖 `typescript tsx vitest @types/node @types/better-sqlite3 ws @types/ws`（用 `npm install` 装最新兼容版，不手写版本号）。
  - `server/tsconfig.json`：`target ES2022`、`module NodeNext`、`moduleResolution NodeNext`、`rootDir src`、`outDir dist`、`strict true`、`skipLibCheck true`、`types:["node"]`、`include:["src/**/*.ts"]`、`exclude:["src/**/*.test.ts"]`。
  - `server/vitest.config.ts`：`test: { include: ['src/**/*.test.ts'], testTimeout: 30000, hookTimeout: 30000 }`。
  - `web/package.json`：`{"name":"web","private":true}`（占位）。
  - 根目录运行 `npm install`。

- [ ] **Step 2: 写 `config.test.ts` 并确认失败**

```ts
import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('uses defaults', () => {
    const c = loadConfig({});
    expect(c.port).toBe(8080);
    expect(c.host).toBe('0.0.0.0');
    expect(c.cacheMaxBytes).toBe(5 * 1024 ** 3);
    expect(c.libraryTtlDays).toBe(30);
    expect(c.dataDir.endsWith('data')).toBe(true);
    expect(c.staticDir.endsWith('web/dist')).toBe(true);
  });
  it('reads env overrides', () => {
    const c = loadConfig({ PORT: '9001', HOST: '127.0.0.1', DATA_DIR: '/x', STATIC_DIR: '/srv/ui', KTV_CACHE_MAX_GB: '0.5', KTV_LIBRARY_SYNC_TTL_DAYS: '7' });
    expect(c).toMatchObject({ port: 9001, host: '127.0.0.1', dataDir: '/x', staticDir: '/srv/ui', cacheMaxBytes: Math.floor(0.5 * 1024 ** 3), libraryTtlDays: 7 });
  });
  it('falls back to defaults on invalid numbers', () => {
    const c = loadConfig({ PORT: 'abc', KTV_CACHE_MAX_GB: '-1', KTV_LIBRARY_SYNC_TTL_DAYS: '0' });
    expect(c.port).toBe(8080);
    expect(c.cacheMaxBytes).toBe(5 * 1024 ** 3);
    expect(c.libraryTtlDays).toBe(30);
  });
});
```

Run: `cd server && npm test -- src/config.test.ts` → FAIL（模块不存在）。

- [ ] **Step 3: 实现 `config.ts`、`errors.ts`、`types.ts`**
  - `loadConfig`：正整数解析 helper；`dataDir = env.DATA_DIR || path.resolve(process.cwd(),'data')`；`staticDir = env.STATIC_DIR || path.resolve(process.cwd(),'web/dist')`；`port` 1..65535 否则 8080；`cacheMaxBytes = Math.floor(gb * 1024**3)`（gb>0，否则 5）；`libraryTtlDays` 正整数否则 30。
  - `toSongJson(song)` 按 Interfaces 展开。

- [ ] **Step 4: 运行测试并通过** — `cd server && npm test -- src/config.test.ts` → 3 passed。

- [ ] **Step 5: Commit** — `git add -A && git commit -m "chore(server): workspace, config, shared types"`

---

### Task 2: Muse 曲库查询（上游 SQL 移植）

**Files:**
- Create: `server/src/library/queries.ts`、`server/src/library/queries.test.ts`

**Interfaces:**
- Produces:
  - `function toMusicno(filename: string|null|undefined, id: string): string`（filename 非空 → 去掉最后一个扩展名；否则 id）
  - `class MuseDb { static open(filePath: string): MuseDb; close(): void; searchSongs(q: string, offset: number, limit: number): Song[]; searchSongsBySingerKeyword(q: string, offset: number, limit: number): Song[]; hotSongs(offset: number, limit: number): Song[]; songById(id: string): Song | null }`
  - `function openMuseDb(filePath: string): MuseDb`（= `MuseDb.open`）
- 对照上游 `MuseDatabase.kt`：`SONG_SELECT`(634–640)、`RECOMMEND_ORDER`(642–643)、`textKeywordCondition`(569–595)、`searchSongs`(52–71，末尾 `RECOMMEND_ORDER, s.name ASC LIMIT ? OFFSET ?`)、`searchSongsBySingerKeyword`(93–111)、`hotSongs`(188–191)、`songFromCursor`(499–524)、`songById`(470–476)。`category = s.lang || '国语'`；`singer = group_concat 歌手名 || '未知歌手'`；`accomp = parseInt(s.accomp) || 0`；`id = s.id`；`musicno = toMusicno(s.filename, s.id)`；只返回 `s.deleted_at IS NULL` 的行。

- [ ] **Step 1: 写 `queries.test.ts`（含 fixture）并确认失败**

```ts
import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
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
  db.close(); return file;
}

describe('MuseDb', () => {
  let db: ReturnType<typeof openMuseDb>;
  beforeEach(() => { db = openMuseDb(fixtureFile()); });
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
    expect(rows[0]).toMatchObject({ id: 's1', musicno: '1001', title: '月亮代表我的心', singer: '邓丽君', language: '国语', category: '国语', filename: '1001.ts', accomp: 1 });
  });
  it('searches latin by pinyin prefix (case-insensitive)', () => {
    expect(db.searchSongs('hl', 0, 10).map(s => s.id)).toEqual(['s2']);
    expect(db.searchSongs('zzz', 0, 10)).toEqual([]);
  });
  it('searches songs by singer keyword (Chinese and pinyin)', () => {
    expect(db.searchSongsBySingerKeyword('刘', 0, 10).map(s => s.id)).toEqual(['s2']);
    expect(db.searchSongsBySingerKeyword('lry', 0, 10).map(s => s.id)).toEqual(['s2']);
  });
  it('hot songs honor rec_score order and exclude deleted', () => {
    expect(db.hotSongs(0, 10).map(s => s.id)).toEqual(['s1', 's2', 's4']);
    expect(db.hotSongs(1, 1).map(s => s.id)).toEqual(['s2']);
  });
  it('gets song by id and excludes deleted', () => {
    expect(db.songById('s2')?.title).toBe('后来');
    expect(db.songById('s3')).toBeNull();
    expect(db.songById('nope')).toBeNull();
  });
});
```

Run: `cd server && npm test -- src/library/queries.test.ts` → FAIL。

- [ ] **Step 2: 实现 `queries.ts`** — 按 Interfaces 与上游 SQL 移植；`keyword` trim 后为空时 `searchSongs*` 返回 `[]`；latin 判断 `/^[\x00-\x7F]*$/`，pattern 用 `query.toUpperCase().replace('[','[[]') + '*'`；中文 pattern `%${q}%`；参数用 `?` 绑定。`new Database(filePath, { readonly: true, fileMustExist: true })`。

- [ ] **Step 3: 运行测试通过** — 6 passed。

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat(library): port Muse DB queries and song mapping"`

---

### Task 3: Muse 曲库同步（上游 `MuseDbSync.kt` 移植）

**Files:**
- Create: `server/src/library/sync.ts`、`server/src/library/sync.test.ts`

**Interfaces:**
- Produces:
  - `interface MuseFile { url: string; md5: string; version: string }`
  - `interface MuseSyncer { fetchFile(): Promise<MuseFile | null>; fetchVersion(): Promise<string | null>; install(file: MuseFile, targetDbPath: string, onProgress: (pct: number, message: string) => void): Promise<void> }`
  - `function createMuseSyncer(opts?: { fetchImpl?: typeof fetch; loginUrl?: string; syncUrl?: string }): MuseSyncer`
  - `const MUSE_RSA_PUBLIC_KEY: string`、`const MUSE_DEVICE_ID = 's00e04b021b2d'`
- 原型常量见上游 `MuseDbSync.kt:28-35`：`loginUrl='https://mconn.cherryonline.cn/mls-api/v1/login'`，`syncUrl='https://mconn.cherryonline.cn/mls-api/v1/sqlite/sync'`，`MUSIC_FILE_TYPE=214`，`channel:'common'`，`mode:'ott'`，`ip:'172.16.32.15'`，`dns:''`，`router:''`，`subnet_mask:'255.255.255.0'`，UA `MaidongKTV/1.2`，cookie 名 `muse-portal-connector=`。
- `install` 流程：login→sync→下载到 `${targetDbPath}.gz.download`（进度 0–80，按整数百分比变化回调）→ `onProgress(80,'正在校验曲库文件')`→ md5 不匹配抛错→流式 gunzip 到 `${targetDbPath}.download`（每 64MB 调 `onProgress(84, '正在解压曲库 <N>MB')`）→ `onProgress(96,'正在安装曲库')` → 成功时删除 `.gz.download` 并保留 `.download` 供调用方原子替换；任何失败删除两个临时文件并 rethrow。`fetchFile` 中 `version` 取 `files[0].date`（正数→字符串）|| `day` || `db_vc` || `'0'`。

- [ ] **Step 1: 写 `sync.test.ts` 并确认失败**

```ts
import { describe, expect, it } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createHash } from 'node:crypto'; import { gzipSync } from 'node:zlib';
import { createMuseSyncer } from './sync.js';

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');
function mockEnv(dbBytes = Buffer.from('hello-db')) {
  const gz = gzipSync(dbBytes);
  const calls: { url: string; init?: RequestInit }[] = [];
  let files: any[] = [{ url: 'http://cdn.test/muse.gz', md5: md5(gz), date: 1735000000000 }];
  const fetchImpl = (async (input: any, init?: RequestInit) => {
    const url = String(input); calls.push({ url, init });
    if (url.includes('/login')) return new Response('{}', { status: 200, headers: { 'set-cookie': 'muse-portal-connector=ck1; Path=/' } });
    if (url.includes('/sqlite/sync')) return new Response(JSON.stringify({ files }), { status: 200 });
    if (url === 'http://cdn.test/muse.gz') return new Response(gz, { status: 200 });
    return new Response('x', { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls, gz, setFiles: (f: any[]) => { files = f; } };
}

describe('MuseSyncer', () => {
  it('logs in with RSA payload and passes cookie to sync', async () => {
    const env = mockEnv();
    const syncer = createMuseSyncer({ fetchImpl: env.fetchImpl });
    expect(await syncer.fetchVersion()).toBe('1735000000000');
    const login = env.calls[0];
    expect(login.url).toContain('/mls-api/v1/login');
    const body = JSON.parse(String(login.init?.body));
    expect(body).toMatchObject({ ip: '172.16.32.15', channel: 'common', mode: 'ott', subnet_mask: '255.255.255.0' });
    expect(typeof body.encrypted_data).toBe('string');
    expect((env.calls[1].init?.headers as Record<string, string>).Cookie).toBe('muse-portal-connector=ck1');
  });
  it('downloads, verifies md5, gunzips and reports progress', async () => {
    const env = mockEnv(Buffer.from('x'.repeat(70000)));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
    const target = path.join(dir, 'muse.db');
    const syncer = createMuseSyncer({ fetchImpl: env.fetchImpl });
    const file = await syncer.fetchFile();
    const progress: string[] = [];
    await syncer.install(file!, target, (pct, msg) => progress.push(`${pct}:${msg}`));
    expect(fs.readFileSync(target + '.download', 'utf8')).toBe('x'.repeat(70000));
    expect(fs.existsSync(target + '.gz.download')).toBe(false);
    expect(progress.at(-1)).toBe('96:正在安装曲库');
    expect(progress[0]?.startsWith('0:')).toBe(true);
  });
  it('rejects md5 mismatch and cleans temp files', async () => {
    const env = mockEnv();
    env.setFiles([{ url: 'http://cdn.test/muse.gz', md5: 'deadbeef', date: 1 }]);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-'));
    const target = path.join(dir, 'muse.db');
    const syncer = createMuseSyncer({ fetchImpl: env.fetchImpl });
    await expect(syncer.install((await syncer.fetchFile())!, target, () => {})).rejects.toThrow(/校验失败/);
    expect(fs.existsSync(target + '.gz.download')).toBe(false);
    expect(fs.existsSync(target + '.download')).toBe(false);
  });
  it('returns null when login fails', async () => {
    const fetchImpl = (async () => new Response('no', { status: 500 })) as typeof fetch;
    const syncer = createMuseSyncer({ fetchImpl });
    expect(await syncer.fetchVersion()).toBeNull();
  });
});
```

- [ ] **Step 2: 实现 `sync.ts`** — RSA 用 `crypto.publicEncrypt({ key: pemFromBase64(MUSE_RSA_PUBLIC_KEY), padding: constants.RSA_PKCS1_PADDING }, Buffer.from(text)).toString('base64')`；`pemFromBase64` 把 base64 按 64 列换行包 `-----BEGIN PUBLIC KEY-----`；cookie 用 `res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie')]` 找前缀并取 `;` 前、`trim()`；下载 md5 用流式 hash；gunzip 用 `zlib.createGunzip()`；临时文件清理用 `finally` 按成功/失败分支处理。

- [ ] **Step 3: 运行测试通过** — 4 passed。

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat(library): port Muse library sync"`

---

### Task 4: 曲库服务（worker 线程、ready 语义、更新不阻塞、搜索缓存）

**Files:**
- Create: `server/src/library/workerHandlers.ts`、`server/src/library/worker.ts`、`server/src/library/workerClient.ts`、`server/src/library/service.ts`、`server/src/library/workerHandlers.test.ts`、`server/src/library/service.test.ts`

**Interfaces:**
- Produces:
  - `workerHandlers.ts`: `interface WorkerState { db: MuseDb | null }`；`function handleWorkerMethod(state: WorkerState, method: string, params?: any): unknown`（支持 `open{path}`、`close`、`search{q,type,page,pageSize}`→`{songs,hasMore}`、`hot{page,pageSize}`→`{songs,hasMore}`、`getSong{id}`→`Song|null`；`search` 用 `pageSize+1` 判断 `hasMore`；未 open 时抛错）
  - `workerClient.ts`: `interface LibraryWorker { call<T>(method: string, params?: unknown): Promise<T>; close(): Promise<void> }`；`function spawnLibraryWorker(): LibraryWorker`（`new Worker(new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url))`；消息 id 关联 Promise；worker `error/exit` 拒绝所有 pending）
  - `service.ts`: `interface LibraryService { state(): LibraryState; start(): Promise<void>; stop(): Promise<void>; search(p:{q:string; type:'song'|'singer'; page:number; pageSize:number}): Promise<{songs:Song[]; hasMore:boolean}>; hot(p:{page:number; pageSize:number}): Promise<{songs:Song[]; hasMore:boolean}>; getSong(id:string): Promise<Song|null>; sync(opts?:{force?:boolean}): Promise<{started:boolean}>; onChange(cb:(s:LibraryState)=>void): ()=>void }`；`function createLibraryService(opts:{ dataDir:string; ttlDays:number; worker:LibraryWorker; syncer:MuseSyncer; now?:()=>number; log?:(m:string)=>void }): LibraryService`
- 文件：`dataDir/muse.db`、`db_version.txt`、`db_sync_at.txt`（`now()` 毫秒字符串）。
- `start()` 语义：`muse.db` 存在 → `worker.call('open')` 成功则 `ready=true`（打开失败把坏文件改名为 `muse.db.corrupt` 后按无库处理）；无库 → 后台启动同步（`ready=false`，`syncing=true`，`progress` 0–100）；有库且 TTL 过期（now - syncAt > ttlDays*86400000 或 syncAt 缺失）→ 后台调用 `syncInternal(false)`，期间 `ready` 保持 true。`sync({force})`：正在同步返回 `{started:false}`，否则后台启动并返回 `{started:true}`；`force=false` 时仅当 `file.version !== 本地版本` 才 `install`，版本相同则写入 `db_sync_at.txt` 并结束；`force=true` 无条件 `install`。
- `syncInternal(force)` 步骤：`syncing=true, error=null, progress=0` → `fetchFile()` → 判断是否下载 → `install(file, museDbPath, onProgress)`（百分比直接映射到 state.progress，消息写 state.message）→ 成功后：`worker.call('close')` → 如果存在旧 `muse.db` 先 rename 为 `muse.db.backup` → rename `muse.db.download` → `muse.db` → 删除 backup → `worker.call('open')` → 写 `db_version.txt`（file.version）、`db_sync_at.txt`（now）→ `ready=true, syncing=false, progress=100, message='曲库就绪'` → 清空搜索缓存；任一步失败：`error=message, syncing=false`，`ready` 保持之前值（旧库仍可用），清理 `.download`。`notify()` 只在字段变化时调用监听者。
- `search`/`hot`/`getSong`：`!ready` → `throw new ApiError(503,'LIBRARY_NOT_READY','曲库正在初始化')`；`q` trim 为空 → `{songs:[],hasMore:false}`；搜索 LRU 缓存容量 24、TTL 60s（key=`${type}|${q}|${page}|${pageSize}`），曲库替换后清空；结果条数按 `pageSize` 截断。

- [ ] **Step 1: 写 `workerHandlers.test.ts` + `service.test.ts` 并确认失败**

`service.test.ts` 关键用例（用 FakeWorker / FakeSyncer，禁止真实网络）：

```ts
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { createLibraryService } from './service.js';
import type { LibraryWorker } from './workerClient.js';
import type { MuseSyncer, MuseFile } from './sync.js';

function fakeWorker(opened: { value: boolean }) {
  const calls: string[] = [];
  const worker: LibraryWorker = {
    async call(method: string, params?: any) {
      calls.push(method);
      if (method === 'open') { if (params.path.includes('corrupt')) throw new Error('bad db'); opened.value = true; return { ready: true }; }
      if (method === 'close') { opened.value = false; return {}; }
      if (!opened.value) throw new Error('db closed');
      if (method === 'search') return { songs: [], hasMore: false };
      if (method === 'hot') return { songs: [], hasMore: false };
      if (method === 'getSong') return null;
      throw new Error('unknown ' + method);
    },
    async close() {},
  };
  return { worker, calls };
}
function fakeSyncer(version = 'v1') {
  const file: MuseFile = { url: 'http://x/muse.gz', md5: 'm', version };
  const install = vi.fn(async (_f: MuseFile, target: string, onProgress: (p: number, m: string) => void) => {
    onProgress(50, '下载中'); fs.writeFileSync(target + '.download', 'db-' + version);
  });
  const syncer: MuseSyncer = {
    async fetchFile() { return file; },
    async fetchVersion() { return version; },
    install,
  };
  return { syncer, install, setVersion: (v: string) => { file.version = v; } };
}

describe('LibraryService', () => {
  it('first run: ready=false, auto sync, then ready and swaps db', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-'));
    const opened = { value: false }; const { worker, calls } = fakeWorker(opened);
    const { syncer } = fakeSyncer('v1'); const now = 1_700_000_000_000;
    const svc = createLibraryService({ dataDir, ttlDays: 30, worker, syncer, now: () => now });
    const p = svc.start();
    expect(svc.state().ready).toBe(false);
    await p;
    await vi.waitFor(() => expect(svc.state().ready).toBe(true));
    expect(svc.state().syncing).toBe(false);
    expect(fs.readFileSync(path.join(dataDir, 'muse.db'), 'utf8')).toBe('db-v1');
    expect(fs.readFileSync(path.join(dataDir, 'db_version.txt'), 'utf8')).toBe('v1');
    expect(fs.readFileSync(path.join(dataDir, 'db_sync_at.txt'), 'utf8')).toBe(String(now));
    expect(calls).toEqual(['open', 'close', 'open']);
  });
  it('search throws LIBRARY_NOT_READY before first db exists', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-'));
    const { worker } = fakeWorker({ value: false });
    const syncer: MuseSyncer = { fetchFile: () => new Promise(() => {}), fetchVersion: () => new Promise(() => {}), install: async () => {} };
    const svc = createLibraryService({ dataDir, ttlDays: 30, worker, syncer });
    void svc.start();
    await expect(svc.search({ q: 'x', type: 'song', page: 1, pageSize: 20 })).rejects.toMatchObject({ status: 503, code: 'LIBRARY_NOT_READY' });
  });
  it('update with existing db keeps ready=true and search working; failure keeps old db', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lib-'));
    fs.writeFileSync(path.join(dataDir, 'muse.db'), 'old'); fs.writeFileSync(path.join(dataDir, 'db_version.txt'), 'v0'); fs.writeFileSync(path.join(dataDir, 'db_sync_at.txt'), '0');
    const opened = { value: false }; const { worker } = fakeWorker(opened);
    const { syncer, install } = fakeSyncer('v1');
    install.mockRejectedValueOnce(new Error('boom'));
    const svc = createLibraryService({ dataDir, ttlDays: 30, worker, syncer, now: () => 1_700_000_000_000 });
    await svc.start();
    expect(svc.state().ready).toBe(true);
    await vi.waitFor(() => expect(svc.state().error).toContain('boom'));
    expect(svc.state().ready).toBe(true);
    expect(fs.readFileSync(path.join(dataDir, 'muse.db'), 'utf8')).toBe('old');
    expect((await svc.sync({ force: true })).started).toBe(true);
    await vi.waitFor(() => expect(svc.state().syncing).toBe(false));
    expect(fs.readFileSync(path.join(dataDir, 'muse.db'), 'utf8')).toBe('db-v1');
  });
});
```

`workerHandlers.test.ts`：用 Task 2 的 fixture 思路建库，依次 `open` → `search`（hasMore 正确：pageSize=1 且 2 条命中时 hasMore=true）→ `hot` → `getSong` → `close` 后调用抛错。

- [ ] **Step 2: 实现四个文件** — `worker.ts` 仅做 `parentPort` 消息收发并调用 `handleWorkerMethod`；`service.ts` 按 Interfaces 行为实现（注意 `start()` 不等待后台同步完成；`syncInternal` 用 `void this.runSync(...)` 并 catch 写入 `error`）。

- [ ] **Step 3: 运行测试通过** — `node --import tsx -e "import('./src/library/worker.ts')"` 冒烟不报错（仅 import 即会挂 parentPort 监听，退出即可：`timeout 3` 或直接跳过，由 Task 14 冒烟覆盖），跑 `npm test -- src/library` → 全部通过。

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat(library): library service with worker, ready semantics and search cache"`

---

### Task 5: 取址桥（RSA/HTTP）+ `ktv_api.js` 加载器

**Files:**
- Create: `server/src/songapi/ktv_api.js`（从上游 `app/src/main/assets/mobile/ktv_api.js` 拷贝并打最小补丁）、`server/src/songapi/bridge.ts`、`server/src/songapi/loader.ts`、`server/src/songapi/bridge.test.ts`、`server/src/songapi/loader.test.ts`

**Interfaces:**
- Produces:
  - `bridge.ts`: `interface AndroidBridge { rsaEncryptPkcs1(pubB64:string, plaintext:string): string; httpGet(url:string, headersJson:string, timeoutMs:number): Promise<string>; httpPost(url:string, body:string, headersJson:string, timeoutMs:number): Promise<string>; reportSongResult(ok:'ok'|'fail', host:string, musicno:string, detail:string): void }`；`function pemFromBase64(b64:string): string`；`function rsaEncryptPkcs1Public(pubB64:string, plaintext:string): string`；`function nodeHttpRequest(req:{method:'GET'|'POST'; url:string; headers:Record<string,string>; body?:string; timeoutMs:number}): Promise<{status:number; body:string}>`；`function createAndroidBridge(opts?:{ request?: typeof nodeHttpRequest; log?:(m:string)=>void }): AndroidBridge`（`httpGet/httpPost` 返回 `JSON.stringify({status, body})`）
  - `loader.ts`: `interface KtvApiInstance { mac:string; sn:string; token:string; regenerateDevice(): void; getSongUrl(musicno:string, resolution?:string, h265?:boolean): Promise<string|null> }`；`interface KtvApiModule { KtvApi: new (opts: Record<string, unknown>) => KtvApiInstance; CONFIG: Record<string, any> }`；`function loadKtvApi(opts:{ jsPath:string; android: AndroidBridge }): KtvApiModule`
- `ktv_api.js` 补丁（仅两处，`httpGet` 与 `httpPost` 的 `if (global.android && typeof global.android.httpGet === 'function')` 分支）：
  ```js
  var pending;
  try { pending = global.android.httpGet(url, JSON.stringify(headers), timeout); }
  catch (e) { return Promise.reject(e); }
  if (pending && typeof pending.then === 'function') return pending.then(nativeResponse);
  return new Promise(function(resolve, reject) { try { resolve(nativeResponse(pending)); } catch (e) { reject(e); } });
  ```
  `httpPost` 同理（参数顺序 `(url, body, JSON.stringify(headers), timeout)`）。其余字节不动；在文件顶部注释加一行 `// maidong-ktv-web patch: allow android.httpGet/httpPost to return a Promise`。
- `loader.ts` 用 `node:vm`：`readFileSync(jsPath,'utf8')` → `sandbox = { console, setTimeout, clearTimeout, module:{exports:{}}, exports:{}, android }` → `vm.createContext(sandbox)` → `vm.runInContext(code, sandbox)` → 返回 `{ KtvApi: sandbox.KtvApi, CONFIG: sandbox.KtvApiConfig }`。
- `nodeHttpRequest`：用 `node:http`/`node:https`，只发送传入的 headers（自动 Host）；`timeoutMs` 超时 `req.destroy(new Error('timeout'))`；响应体上限 2MB；非 2xx 也返回 `{status, body}` 不抛错（由 JS 判定）。

- [ ] **Step 1: 拷贝上游 JS 并打补丁** — `cp F:/OpenCode/maidong-ktv/app/src/main/assets/mobile/ktv_api.js server/src/songapi/ktv_api.js`，按上面改两处；确认仍含 `KTV_BRIDGE_API: 9` 与 `global.KtvApi = KtvApi`。

- [ ] **Step 2: 写测试并确认失败**

```ts
// bridge.test.ts
import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto'; import http from 'node:http';
import { pemFromBase64, rsaEncryptPkcs1Public, createAndroidBridge } from './bridge.js';

describe('bridge', () => {
  it('rsaEncryptPkcs1Public matches node private decrypt', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
    const b64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const enc = rsaEncryptPkcs1Public(b64, '{"device_id":"abc"}');
    const dec = crypto.privateDecrypt({ key: privateKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(enc, 'base64')).toString();
    expect(dec).toBe('{"device_id":"abc"}');
    expect(pemFromBase64(b64)).toMatch(/^-----BEGIN PUBLIC KEY-----\n/);
  });
  it('nodeHttpRequest sends only given headers and returns status/body', async () => {
    let seen: http.IncomingHttpHeaders = {};
    const server = http.createServer((req, res) => { seen = req.headers; res.end('{"code":200}'); });
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as any).port;
    const bridge = createAndroidBridge();
    const raw = await bridge.httpGet(`http://127.0.0.1:${port}/i.php?x=1`, JSON.stringify({ Accept: '*/*' }), 3000);
    server.close();
    expect(JSON.parse(raw)).toEqual({ status: 200, body: '{"code":200}' });
    expect(seen.accept).toBe('*/*');
    expect(seen['user-agent']).toBeUndefined();
  });
});
```

```ts
// loader.test.ts
import { describe, expect, it } from 'vitest';
import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { loadKtvApi } from './loader.js';

const jsPath = fileURLToPath(new URL('./ktv_api.js', import.meta.url));

it('loads ktv_api.js in vm and resolves a song url through the async bridge', async () => {
  const urls: string[] = [];
  const android = {
    rsaEncryptPkcs1: () => 'ENC',
    httpGet: async (url: string) => {
      urls.push(url);
      if (url.includes('/i.php')) return JSON.stringify({ status: 200, body: JSON.stringify({ code: 200, token: 'tok' }) });
      if (url.includes('/music/do.php')) return JSON.stringify({ status: 200, body: JSON.stringify({ code: 200, data: 'http://cdn.test/7303235.ts?x=1' }) });
      return JSON.stringify({ status: 404, body: '' });
    },
    httpPost: async () => JSON.stringify({ status: 200, body: '{}' }),
    reportSongResult: () => {},
  };
  const mod = loadKtvApi({ jsPath, android });
  mod.CONFIG.VER = '2.0'; mod.CONFIG.VN = '4.1.3.03281430';
  const api = new mod.KtvApi({ mac: '001122334455', sn: '2d7bb4a7d7f8', maxDeviceRetries: 0 });
  expect(await api.getSongUrl('7303235', '720', false)).toBe('http://cdn.test/7303235.ts?x=1');
  expect(urls[0]).toContain('/i.php?');
  expect(urls[0]).toContain('ver=2.0');
  expect(urls[0]).toContain('vn=4.1.3.03281430');
  expect(urls[1]).toContain('/music/do.php?');
  expect(urls[1]).toContain('musicno=7303235');
});
```

- [ ] **Step 3: 实现 `bridge.ts`、`loader.ts`**，跑 `npm test -- src/songapi` → 通过。

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat(songapi): android bridge shim and ktv_api.js loader"`

---

### Task 6: SongResolver 与固定设备身份

**Files:**
- Create: `server/src/songapi/resolver.ts`、`server/src/songapi/resolver.test.ts`

**Interfaces:**
- Produces:
  - `const FIXED_DEVICE_SN = '2d7bb4a7d7f8'`；`interface DeviceIdentity { mac: string; sn: string }`
  - `function loadOrCreateDeviceIdentity(dataDir: string): DeviceIdentity`（读 `${dataDir}/device.json`；文件不存在/JSON 坏/`mac` 不是 `/^[0-9a-f]{12}$/` → 生成随机 12 位小写十六进制并写文件；`sn` 始终 `FIXED_DEVICE_SN`）
  - `function createPinnedApi(mod: KtvApiModule, identity: DeviceIdentity): KtvApiInstance`（`new mod.KtvApi({ mac, sn, maxDeviceRetries: 0, debug: false })`，保存原 `regenerateDevice` 并在覆盖版里调用后把 `api.mac/api.sn` 钉回 identity）
  - `interface SongResolver { resolve(musicno: string, resolution?: string, h265?: boolean): Promise<string | null>; readonly api: KtvApiInstance }`
  - `function createSongResolver(opts:{ identity: DeviceIdentity; bridge: AndroidBridge; jsPath?: string; mod?: KtvApiModule }): SongResolver`（默认 `jsPath = new URL('./ktv_api.js', import.meta.url)`；加载后设 `CONFIG.VER='2.0'`、`CONFIG.VN='4.1.3.03281430'`；`resolve` 调 `api.getSongUrl(musicno, resolution ?? '720', h265 ?? false)`，结果必须能 `new URL` 且 protocol 为 `http:`/`https:`，否则返回 null；不缓存结果）

- [ ] **Step 1: 写 `resolver.test.ts` 并确认失败**

```ts
import { describe, expect, it } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { FIXED_DEVICE_SN, createPinnedApi, createSongResolver, loadOrCreateDeviceIdentity } from './resolver.js';
import { loadKtvApi } from './loader.js';
import { fileURLToPath } from 'node:url';

const jsPath = fileURLToPath(new URL('./ktv_api.js', import.meta.url));

it('creates and reuses a 12-hex mac and fixed sn', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dev-'));
  const a = loadOrCreateDeviceIdentity(dir);
  expect(a.mac).toMatch(/^[0-9a-f]{12}$/);
  expect(a.sn).toBe(FIXED_DEVICE_SN);
  expect(loadOrCreateDeviceIdentity(dir)).toEqual(a);
  fs.writeFileSync(path.join(dir, 'device.json'), '{bad');
  expect(loadOrCreateDeviceIdentity(dir).mac).toMatch(/^[0-9a-f]{12}$/);
});

it('pins identity even when regenerateDevice is called', () => {
  const android = { rsaEncryptPkcs1: () => '', httpGet: async () => '{"status":404,"body":""}', httpPost: async () => '{"status":200,"body":"{}"}', reportSongResult: () => {} };
  const mod = loadKtvApi({ jsPath, android });
  const identity = { mac: '001122334455', sn: FIXED_DEVICE_SN };
  const api = createPinnedApi(mod, identity);
  api.regenerateDevice();
  expect(api.mac).toBe('001122334455');
  expect(api.sn).toBe(FIXED_DEVICE_SN);
});

it('resolves http(s) urls only and returns null otherwise', async () => {
  const android = {
    rsaEncryptPkcs1: () => 'E',
    httpGet: async (url: string) => JSON.stringify({ status: 200, body: JSON.stringify(url.includes('/i.php') ? { code: 200, token: 't' } : { code: 200, data: 'ftp://bad/1.ts' }) }),
    httpPost: async () => '{"status":200,"body":"{}"}',
    reportSongResult: () => {},
  };
  const resolver = createSongResolver({ identity: { mac: '001122334455', sn: FIXED_DEVICE_SN }, bridge: android, jsPath });
  expect(await resolver.resolve('7303235')).toBeNull();
});
```

- [ ] **Step 2: 实现 `resolver.ts`**；跑 `npm test -- src/songapi` → 通过。

- [ ] **Step 3: 手工验证真实取址（联网）**：

```bash
cd server && npx tsx -e "import { createSongResolver, loadOrCreateDeviceIdentity } from './src/songapi/resolver.ts'; import { createAndroidBridge } from './src/songapi/bridge.ts'; import os from 'node:os'; const r = createSongResolver({ identity: loadOrCreateDeviceIdentity(os.tmpdir()), bridge: createAndroidBridge() }); console.log(await r.resolve('7303235'));"
```
Expected: 打印 `http://.../7303235.ts?token=...`（失败时记录现象，不阻塞后续任务；有已知网络/风控差异时在 README 常见问题体现）。

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat(songapi): pinned device identity and song resolver"`

---

### Task 7: TS 流式解密器（上游 `TsDecryptor.kt` 移植）

**Files:**
- Create: `server/src/stream/decryptor.ts`、`server/src/stream/decryptor.test.ts`、`server/src/stream/testUtils.ts`（测试夹具生成器）

**Interfaces:**
- Produces:
  - `type Scheme = 'THUNDERCRYP3'|'HHCMUSECRYP1'|'HHCMUSECRYP2'|'plain'`
  - `interface EncryptionInfo { scheme: Scheme; keyIndex?: number; segmentSize?: number; interval?: number; firstEncryptedSegment?: number }`
  - `class DecryptError extends Error { code: 'UNKNOWN_ENCRYPTION'|'UNSUPPORTED_MODE'|'BAD_HEADER' }`
  - `function detectEncryption(header: Uint8Array): EncryptionInfo`：`header.length >= 512`；`header[0] === 0x47` → `{scheme:'plain'}`；否则看 `header[500..512]` latin1：`THUNDERCRYP3`/`HHCMUSECRYP1`/`HHCMUSECRYP2` → 对应 scheme（`keyIndex=header[53]&0x0f`，`segmentSize=header[452]*1024`（必须 >0 否则 `BAD_HEADER`），`mode=header[453]` 必须为 0 否则 `UNSUPPORTED_MODE`，`interval=header[454]`，`firstEncryptedSegment=header[457]`）；其他签名 → 抛 `DecryptError('UNKNOWN_ENCRYPTION')`
  - `class TsStreamDecryptor { constructor(header: Uint8Array, info?: EncryptionInfo); readonly info: EncryptionInfo; push(chunk: Uint8Array): Buffer; end(): Buffer }`：构造时解析 header（512 字节不输出）；`push` 累积 body 字节并按 `segmentSize` 切段（可跨 chunk）；对段序号 `i`：`interval===0 || i===first || (i>first && i % interval===1)` 时加密该段前 `len - len%16` 字节（AES-256-ECB、无 padding、同一 cipher 复用），其余字节原样；`end()` 把不足一段的剩余字节按同一规则处理后输出并清空。明文 scheme 直接透传 body。
  - `testUtils.ts`: `const THUNDER_KEYS/HHC1_KEYS/HHC2_KEYS`（从上游 `TsDecryptor.kt:143-198` 原样拷贝）；`function encryptTsFixture(plain: Buffer, opts?: { scheme?: string; keyIndex?: number; segmentSizeKiB?: number; interval?: number; first?: number; mode?: number }): Buffer`（构造 512 头：`header[53]=keyIndex`、`header[452]=segmentSizeKiB`、`header[453]=mode`、`header[454]=interval`、`header[457]=first`、`header.write(scheme,500,'latin1')`；用同一 `shouldDecrypt` 规则 AES-256-ECB 加密对应段后拼在头后）。

- [ ] **Step 1: 写 `decryptor.test.ts` 并确认失败**

```ts
import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { DecryptError, TsStreamDecryptor, detectEncryption } from './decryptor.js';
import { encryptTsFixture } from './testUtils.js';

function plainTs(size = 40_000): Buffer {
  const b = crypto.randomBytes(size); b[0] = 0x47; return b;
}
function feed(enc: Buffer, chunkSize: number): Buffer {
  const d = new TsStreamDecryptor(enc.subarray(0, 512));
  const out: Buffer[] = [];
  for (let i = 512; i < enc.length; i += chunkSize) out.push(d.push(enc.subarray(i, Math.min(i + chunkSize, enc.length))));
  out.push(d.end());
  return Buffer.concat(out);
}

describe('TsStreamDecryptor', () => {
  it('round-trips THUNDERCRYP3 with sparse interval and odd chunking', () => {
    const plain = plainTs(40_003);
    const enc = encryptTsFixture(plain, { scheme: 'THUNDERCRYP3', keyIndex: 5, segmentSizeKiB: 8, interval: 4, first: 2 });
    expect(feed(enc, 777).equals(plain)).toBe(true);
  });
  it('round-trips all schemes and interval=0 mode', () => {
    for (const scheme of ['THUNDERCRYP3', 'HHCMUSECRYP1', 'HHCMUSECRYP2']) {
      const plain = plainTs(20_000);
      const enc = encryptTsFixture(plain, { scheme, keyIndex: 3, interval: 0, first: 0 });
      expect(feed(enc, 4096).equals(plain)).toBe(true);
    }
  });
  it('passes plain TS through and strips the 512 header', () => {
    const plain = plainTs(5000);
    const withHeader = Buffer.concat([plain.subarray(0, 512), plain.subarray(512)]);
    expect(detectEncryption(withHeader.subarray(0, 512)).scheme).toBe('plain');
    expect(feed(withHeader, 999).equals(plain)).toBe(true);
  });
  it('throws on unknown signature and unsupported mode', () => {
    const header = Buffer.alloc(512, 1);
    expect(() => detectEncryption(header)).toThrowError(DecryptError);
    const good = encryptTsFixture(plainTs(2000), { mode: 1 });
    expect(() => new TsStreamDecryptor(good.subarray(0, 512))).toThrowError(/UNSUPPORTED|mode/i);
  });
});
```

- [ ] **Step 2: 实现 `decryptor.ts`、`testUtils.ts`**；`cd server && npm test -- src/stream/decryptor.test.ts` → 4 passed。

- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(stream): streaming TS decryptor with upstream key tables"`

---

### Task 8: 探测结果解析、ffmpeg 参数决策、主播放列表

**Files:**
- Create: `server/src/stream/probe.ts`、`server/src/stream/ffmpegPlan.ts`、`server/src/stream/master.ts`、`server/src/stream/probe.test.ts`、`server/src/stream/ffmpegPlan.test.ts`、`server/src/stream/master.test.ts`

**Interfaces:**
- Produces:
  - `probe.ts`: `interface ProbeResult { videoCodec: string|null; audioStreams: { index:number; codec:string; channels:number }[] }`；`function parseProbeJson(json: string): ProbeResult`（ffprobe `-show_streams -of json` 输出：`streams` 里 `codec_type==='video'` 取首个 `codec_name`；`codec_type==='audio'` 依次收集 `index/codec_name/channels`）；`function probeTsFile(filePath: string, run?: (bin:string,args:string[])=>Promise<string>): Promise<ProbeResult>`（默认 `execFile('ffprobe', ['-v','error','-show_streams','-of','json', filePath])`）
  - `ffmpegPlan.ts`: `class UnsupportedMediaError extends Error { code: 'NO_AUDIO'|'NO_VIDEO'|'VIDEO_CODEC' }`；`const HLS_FILES = { video:'video.m3u8', original:'audio_original.m3u8', accompany:'audio_accompany.m3u8' } as const`；`interface FfmpegPlan { layout:'dual'|'split'|'single'; hasAccompany:boolean; filterComplex:string|null; audioMap:string[] }`；`function planFfmpeg(probe: ProbeResult, accomp: number): FfmpegPlan`；`function buildFfmpegArgs(opts:{ plan:FfmpegPlan; outDir:string }): string[]`
  - `master.ts`: `interface MasterOptions { hasAccompany:boolean; defaultVocal?: 'original'|'accompany' }`；`function buildMasterPlaylist(opts: MasterOptions): string`
- `planFfmpeg` 规则：无视频轨 → `NO_VIDEO`；`videoCodec !== 'h264'` → `VIDEO_CODEC`；无音频 → `NO_AUDIO`；`audioStreams.length >= 2` → `{layout:'dual', hasAccompany:true, filterComplex:null, audioMap:['0:a:0','0:a:1']}`；`audioStreams.length===1 && (accomp===1||accomp===2) && audioStreams[0].channels >= 2` → `layout:'split'`：`accomp===1` 时 `filterComplex = '[0:a:0]pan=stereo|c0=c1|c1=c1[original];[0:a:0]pan=stereo|c0=c0|c1=c0[accompany]'`，`accomp===2` 时把 `c0/c1` 对调；`audioMap=['[original]','[accompany]']`；否则 `{layout:'single', hasAccompany:false, filterComplex:null, audioMap:['0:a:0']}`。
- `buildFfmpegArgs`：输入 `-hide_banner -loglevel error -f mpegts -i pipe:0`；视频 `-map 0:v:0 -c:v copy`；音频 `-c:a aac -b:a 192k -ar 44100 -ac 2`；有 `filterComplex` 时加 `-filter_complex <expr>`；输出 HLS 到 `outDir`，单路视频轨 + 最多两条音频 rendition，文件名使用 `HLS_FILES`（video 与音频亦可用 `-var_stream_map` 生成同名文件；分段名以 `v_`/`ao_`/`aa_` 前缀或等价的 `%v` 方案，只要最终文件是 `HLS_FILES` 且都在 `outDir`），参数含 `-hls_time 4 -hls_playlist_type event -hls_list_size 0`。实现后必须在本机用真实 ffmpeg 验证（Task 10 的集成测试会覆盖），如 ffmpeg 参数需要微调，以 `HLS_FILES` 输出存在为准。
- `buildMasterPlaylist`：`#EXTM3U`、`#EXT-X-VERSION:3`、`#EXT-X-INDEPENDENT-SEGMENTS`；`hasAccompany=true` 时两条 `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="原唱",LANGUAGE="zh",DEFAULT=YES,AUTOSELECT=YES,URI="audio_original.m3u8"` / `NAME="伴唱"...DEFAULT=NO...URI="audio_accompany.m3u8"`（`defaultVocal==='accompany'` 时 DEFAULT 反转），随后 `#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO="aud"` + `video.m3u8`；`hasAccompany=false` 时无 `EXT-X-MEDIA`，`#EXT-X-STREAM-INF:BANDWIDTH=2000000` + `video.m3u8`。

- [ ] **Step 1: 写三个测试文件并确认失败**

```ts
// ffmpegPlan.test.ts
import { describe, expect, it } from 'vitest';
import { buildFfmpegArgs, planFfmpeg, UnsupportedMediaError } from './ffmpegPlan.js';
const probe = (audio: number, channels = 2, videoCodec = 'h264') => ({ videoCodec, audioStreams: Array.from({ length: audio }, (_, i) => ({ index: i + 1, codec: 'mp2', channels })) });

it('dual audio tracks become original + accompany', () => {
  expect(planFfmpeg(probe(2), 0)).toEqual({ layout: 'dual', hasAccompany: true, filterComplex: null, audioMap: ['0:a:0', '0:a:1'] });
});
it('single track with accomp=1 splits right=original, left=accompany', () => {
  const p = planFfmpeg(probe(1), 1);
  expect(p.layout).toBe('split');
  expect(p.filterComplex).toBe('[0:a:0]pan=stereo|c0=c1|c1=c1[original];[0:a:0]pan=stereo|c0=c0|c1=c0[accompany]');
  expect(p.audioMap).toEqual(['[original]', '[accompany]']);
});
it('accomp=2 swaps channels; mono or accomp=0 degrades to single', () => {
  expect(planFfmpeg(probe(1), 2).filterComplex).toContain('[0:a:0]pan=stereo|c0=c0|c1=c0[original]');
  expect(planFfmpeg(probe(1), 0)).toMatchObject({ layout: 'single', hasAccompany: false, audioMap: ['0:a:0'] });
  expect(planFfmpeg(probe(1, 1), 1)).toMatchObject({ layout: 'single', hasAccompany: false });
});
it('rejects non-h264 video and missing audio', () => {
  expect(() => planFfmpeg(probe(1, 2, 'hevc'), 0)).toThrowError(UnsupportedMediaError);
  expect(() => planFfmpeg(probe(0), 0)).toThrowError(UnsupportedMediaError);
});
it('args copy video, transcode aac, emit hls files', () => {
  const args = buildFfmpegArgs({ plan: planFfmpeg(probe(2), 0), outDir: '/out' }).join(' ');
  expect(args).toContain('-c:v copy');
  expect(args).toContain('-c:a aac');
  expect(args).toContain('-hls_time 4');
  expect(args).toContain('video.m3u8');
  expect(args).toContain('audio_original.m3u8');
  expect(args).toContain('audio_accompany.m3u8');
  const single = buildFfmpegArgs({ plan: planFfmpeg(probe(1), 0), outDir: '/out' }).join(' ');
  expect(single).not.toContain('audio_accompany.m3u8');
});
```

```ts
// master.test.ts
import { describe, expect, it } from 'vitest';
import { buildMasterPlaylist } from './master.js';
it('marks default audio rendition', () => {
  const a = buildMasterPlaylist({ hasAccompany: true });
  expect(a).toMatch(/#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="原唱".*DEFAULT=YES/);
  expect(a).toMatch(/#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="伴唱".*DEFAULT=NO/);
  expect(a).toContain('AUDIO="aud"');
  expect(a.trim().endsWith('video.m3u8')).toBe(true);
  const b = buildMasterPlaylist({ hasAccompany: true, defaultVocal: 'accompany' });
  expect(b).toMatch(/NAME="伴唱".*DEFAULT=YES/);
  expect(b).toMatch(/NAME="原唱".*DEFAULT=NO/);
  const single = buildMasterPlaylist({ hasAccompany: false });
  expect(single).not.toContain('EXT-X-MEDIA');
});
```

`probe.test.ts`：`parseProbeJson(JSON.stringify({streams:[{index:0,codec_type:'video',codec_name:'h264'},{index:1,codec_type:'audio',codec_name:'mp2',channels:2},{index:2,codec_type:'audio',codec_name:'mp2',channels:2}]}))` → `{videoCodec:'h264', audioStreams:[{index:1,codec:'mp2',channels:2},{index:2,codec:'mp2',channels:2}]}`；`probeTsFile` 注入 `run` 断言传入 `-show_streams` 且返回解析结果。

- [ ] **Step 2: 实现 `probe.ts`、`ffmpegPlan.ts`、`master.ts`**；`npm test -- src/stream` → 通过。

- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(stream): ffprobe parsing, ffmpeg plan and master playlist"`

---

### Task 9: HLS 缓存管理（LRU 淘汰 + 半成品清理）

**Files:**
- Create: `server/src/stream/cache.ts`、`server/src/stream/cache.test.ts`

**Interfaces:**
- Produces: `class StreamCache { constructor(rootDir: string, maxBytes: number); dirFor(musicno: string): string; hasDone(musicno: string): boolean; markDone(musicno: string): void; touch(musicno: string): void; cleanupIncomplete(protectedMusicno?: string): void; totalBytes(): number; evictIfNeeded(protectedMusicno?: string): void }`
- 行为：`dirFor = path.join(rootDir, musicno)`；`hasDone` 检查 `done` 文件；`markDone` 写 `done`；`touch` 用 `utimesSync(dir, now, now)`（目录不存在忽略）；`cleanupIncomplete` 删除 `rootDir` 下所有没有 `done` 的目录（跳过 `protectedMusicno`）；`totalBytes` 递归统计文件大小；`evictIfNeeded` 按目录 mtime 升序删除完整目录（跳过 `protectedMusicno`）直到 `totalBytes() <= maxBytes`。所有方法同步（`node:fs`）。

- [ ] **Step 1: 写 `cache.test.ts` 并确认失败**

```ts
import { describe, expect, it } from 'vitest';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { StreamCache } from './cache.js';

it('evicts least-recently-used done songs except protected and removes incomplete', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-'));
  const cache = new StreamCache(root, 25);
  for (const m of ['a', 'b', 'c']) { fs.mkdirSync(cache.dirFor(m)); fs.writeFileSync(path.join(cache.dirFor(m), 'v_00000.ts'), Buffer.alloc(10)); cache.markDone(m); }
  cache.touch('a'); const t = Date.now() / 1000;
  fs.utimesSync(cache.dirFor('a'), t - 300, t - 300);
  fs.utimesSync(cache.dirFor('b'), t - 200, t - 200);
  fs.utimesSync(cache.dirFor('c'), t - 100, t - 100);
  cache.evictIfNeeded('c');
  expect(cache.hasDone('a')).toBe(false);
  expect(cache.hasDone('b')).toBe(false);
  expect(cache.hasDone('c')).toBe(true);
  fs.mkdirSync(cache.dirFor('partial')); fs.mkdirSync(cache.dirFor('keepme'));
  cache.cleanupIncomplete('keepme');
  expect(fs.existsSync(cache.dirFor('partial'))).toBe(false);
  expect(fs.existsSync(cache.dirFor('keepme'))).toBe(true);
});
```

- [ ] **Step 2: 实现 `cache.ts`**；`npm test -- src/stream/cache.test.ts` → 通过。

- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(stream): HLS cache with LRU eviction"`

---

### Task 10: StreamPipeline（下载→探测→ffmpeg→可播判定→完成/取消）

**Files:**
- Create: `server/src/stream/pipeline.ts`、`server/src/stream/pipeline.test.ts`、`server/scripts/try-song.ts`

**Interfaces:**
- Produces:
  - `type SongRef = { musicno: string; accomp: number }`；`type PreparedStream = { url: string; hasAccompany: boolean; cached: boolean }`；`type JobFinished = { musicno: string; ok: boolean; error?: string }`
  - `interface StreamPipelineOptions { dataDir: string; cacheMaxBytes: number; resolver: { resolve(musicno: string, resolution?: string, h265?: boolean): Promise<string|null> }; fetchImpl?: typeof fetch; ffmpegBin?: string; ffprobeBin?: string; probeBytes?: number; pollMs?: number; log?: (m: string) => void; onFinished?: (job: JobFinished) => void }`
  - `interface StreamPipeline { prepare(song: SongRef): Promise<PreparedStream>; cancel(): void; hasAccompany(musicno: string): boolean; readonly cache: StreamCache; waitForBackground(): Promise<void>; shutdown(): Promise<void> }`
  - `function createStreamPipeline(opts: StreamPipelineOptions): StreamPipeline`
- 实现要点（算法）：缓存根 `${dataDir}/cache/songs`；探测临时目录 `${dataDir}/tmp`。`prepare(song)`：
  1. 同一 `musicno` 有进行中任务 → 返回同一个 Promise；缓存 `cache.hasDone(musicno)` 且 `meta.json`（`{hasAccompany:boolean}`）存在 → `touch` 后立即返回 `{url:'/hls/<musicno>/master.m3u8', hasAccompany, cached:true}`。
  2. 否则 `cancel()` 掉旧任务（AbortController + kill ffmpeg + 删除旧半成品目录，不调用 `onFinished`），建新任务。
  3. `resolver.resolve(musicno, '720', false)` → 空则抛 `Error('无法取到歌曲地址')`；`fetchImpl(url,{headers:{Accept:'*/*'}})` → 非 2xx 抛错；用 `res.body.getReader()` 读；前 512 字节（不足即流结束 → 抛 `Error('歌曲流响应过短')`）→ `detectEncryption` → `new TsStreamDecryptor(header, info)`。
  4. 继续读并在内存累积解密后最多 `probeBytes`（默认 2MB）字节（流不足则到流结束）；写入 `tmp/probe-<musicno>.ts` → `probeTsFile`（用 `ffprobeBin`）→ `planFfmpeg(probe, song.accomp)` → 写 `meta.json` → `buildFfmpegArgs({plan, outDir: dir})` → `spawn(ffmpegBin, args, {stdio:['pipe','ignore','pipe']})`（stderr 保留末尾 8KB 供报错）；先把探测缓冲全部写入 stdin（处理 `drain` 背压），然后继续读流：解密后写 stdin；流结束时 `decryptor.end()` 写入 → `stdin.end()`。
  5. 可播判定：轮询（`pollMs` 默认 200ms）`HLS_FILES` 中所需播放列表（`plan.hasAccompany` 决定是否含两条音频）都存在且 `video.m3u8` 文本包含 `#EXTINF` → resolve `prepare` 为 `{url, hasAccompany: plan.hasAccompany, cached:false}`；若 ffmpeg 提前退出且不满足可播条件 / 进程 error / 被 abort → reject `prepare`（未 resolve 时）。
  6. 后台继续：等 ffmpeg `close`；退出码 0 → `cache.markDone`、`touch`、`evictIfNeeded(musicno)`、`onFinished({musicno, ok:true})`；否则清理目录（`rmSync(dir,{recursive:true,force:true})`）、`onFinished({musicno, ok:false, error})`；若 `prepare` 已 resolve 则只走 `onFinished`。失败/取消后必须删除半成品目录（被取消时如果该目录是旧缓存？取消只针对未完成任务，已完成缓存不受影响——`prepare` 命中 `hasDone` 不创建任务）。
  7. `cancel()`：abort fetch、`child.kill('SIGKILL')`、清 inFlight；`waitForBackground()`：等待当前后台任务结束（无任务立即 resolve）；`shutdown()`：cancel + 等待。`hasAccompany(musicno)`：读 `dir/meta.json`（不存在/坏 → false）。
- `server/scripts/try-song.ts`：命令行 `npx tsx scripts/try-song.ts <musicno> [accomp]`，用真实 `createSongResolver` + `createAndroidBridge` + `loadOrCreateDeviceIdentity(tmp)` + `createStreamPipeline({dataDir: tmp dir...})`，打印 `prepared`、等待后台、打印输出目录文件列表；用于手工验证真实源（联网）。

- [ ] **Step 1: 写 `pipeline.test.ts`（真实 ffmpeg 集成）并确认失败**

测试要点：
- `beforeAll` 检查 `ffmpeg -version`/`ffprobe -version`；不存在则 `describe.skip`。用 `execFileSync('ffmpeg', [...])` 生成 5 秒合成 TS（160x120 H.264 + 2 条 mp2 音轨）：`-f lavfi -i testsrc=size=160x120:rate=25 -f lavfi -i sine=frequency=440:sample_rate=44100 -f lavfi -i sine=frequency=660:sample_rate=44100 -map 0:v -map 1:a -map 2:a -t 5 -c:v libx264 -pix_fmt yuv420p -g 25 -c:a mp2 -b:a 128k -f mpegts`；再用 `encryptTsFixture(..., { scheme:'THUNDERCRYP3' })` 加密得到 `encrypted`。
- 本机 `http.createServer`：`/song/123.ts` 返回 `encrypted`；解析器 fake `resolve: async () => \`http://127.0.0.1:${port}/song/123.ts\``。
- 用临时 `dataDir` 创建 pipeline；`const p = await pipeline.prepare({ musicno:'123', accomp:0 })` → `expect(p).toEqual({url:'/hls/123/master.m3u8', hasAccompany:true, cached:false})`；`await pipeline.waitForBackground()`；断言 `cache.hasDone('123')===true`、`hasAccompany('123')===true`、目录下 `video.m3u8`/`audio_original.m3u8`/`audio_accompany.m3u8` 存在且包含 `#EXT-X-ENDLIST`；`buildMasterPlaylist(...)` 文本含 原唱/伴唱；再次 `prepare` → `cached:true`。可选：`execFileSync('ffprobe', ['-v','error','-show_streams','-of','json', path.join(dir,'audio_original.m3u8')])` 的 JSON 含 `"codec_name": "aac"`。
- Review Focus 测试（截断/异常响应）：server 路由 `/bad1` 返回 200 但立即结束（0 字节）；`/bad2` 返回 404；`await expect(pipeline.prepare({musicno:'bad1', accomp:0})).rejects.toThrow()` → 且 `cache.dirFor('bad1')` 不存在；`bad2` 同理。
- timeout 设 60s（`it('...', async () => {...}, 60000)`）。

- [ ] **Step 2: 实现 `pipeline.ts` 与脚本**；`cd server && npm test -- src/stream/pipeline.test.ts` → 通过（如 ffmpeg 参数问题，调整 `buildFfmpegArgs` 直至 `HLS_FILES` 齐备且通过）。

- [ ] **Step 3: 真实源手工验证** — `cd server && npx tsx scripts/try-song.ts 7303235 0`；Expected：打印 prepared（`hasAccompany` 依源而定，实测该曲为双音轨 → true）与输出文件列表（含 `done`/`meta.json`/各 `.m3u8`）。网络/风控失败时记录输出，不阻塞。

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat(stream): pipeline from song url to playable HLS with cache"`

---

### Task 11: Room 状态机与 `state.db` 持久化

**Files:**
- Create: `server/src/room/store.ts`、`server/src/room/store.test.ts`、`server/src/room/room.ts`、`server/src/room/room.test.ts`

**Interfaces:**
- Produces:
  - `store.ts`: `interface PersistedRoom { queue: Song[]; vocalMode: VocalMode; musicVolume: number }`；`interface RoomStore { load(): PersistedRoom | null; save(data: PersistedRoom): void }`；`function createRoomStore(dbPath: string): RoomStore`（better-sqlite3：`CREATE TABLE IF NOT EXISTS room_state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL)`；`save` 用 upsert；`load` 解析失败或形状不对（`queue` 非数组、`vocalMode` 非 original/accompany、`musicVolume` 非 0..100 整数）返回 `null`；不抛异常）
  - `room.ts`: `interface RoomOptions { store: RoomStore; getLibraryState: () => LibraryState; prepare: (song: Song) => Promise<{ url:string; hasAccompany:boolean }>; log?: (m:string)=>void }`；`class Room { constructor(opts: RoomOptions); start(): void; snapshot(): RoomSnapshot; subscribe(listener: (s: RoomSnapshot) => void): () => void; addSong(song: Song): void; topSong(id: string): void; removeSong(id: string): void; action(action: 'pause'|'resume'|'next'|'replay'|'seek', positionSec?: number): void; setAudio(input: { vocalMode?: VocalMode; musicVolume?: number }): void; progress(epoch: number, positionSec: number, durationSec: number): void; ended(epoch: number): void; streamFailed(musicno: string, message: string): void; stop(): Promise<void> }`
- 行为（全部按规范 D14/§6.4）：默认 `vocalMode='original'`、`musicVolume=85`；`queue[0]` 为当前歌；`addSong`：已在队列 → `ApiError(409,'ALREADY_QUEUED','歌曲已在已点列表中')`；空队列 → 入队并 `startPrepare()`（`epoch++`、`phase='preparing'`、`playing=true`、`streamUrl=null`、`hasAccompany=false`、`positionSec=0`、`durationSec=0`）；否则追加队尾。`startPrepare()` 递增内部 `jobId`，调用 `prepare(song)`；resolve 时若 `jobId` 仍匹配且 current 仍是该歌 → `phase='ready'`、`streamUrl=url`、`hasAccompany`；reject 时匹配才 → `phase='error'`、`error=message`、`playing=false`；不匹配 → 丢弃。`topSong`：当前歌 → 409 `CURRENT_SONG`；不存在 → 404 `QUEUE_ITEM_NOT_FOUND`；否则移到 index 1（`splice`+`splice`）。`removeSong`：同上错误；否则移除。`action('next')`/`ended(epoch)`（仅 epoch 等于当前 epoch 才处理）：`queue.length<=1` → 清空（`queue=[]`、`current=null`、`epoch++`、`phase='idle'`、`playing=false`、`streamUrl=null`、`hasAccompany=false`、`positionSec=0`、`durationSec=0`、清 jobId）；否则 `queue.shift()`、`epoch++`、重置播放字段、`playing=true`、`startPrepare()`。`pause`/`resume` 无 current → 400 `NO_CURRENT`；存在 → 设 `playing=false/true`。`replay` 无 current → 400 `NO_CURRENT`；`epoch++`、`positionSec=0`、`durationSec=0`、`playing=true`、`error=null`；若 `phase==='error'` 或 `phase==='idle'` → `startPrepare()`（`phase='preparing'`），`phase==='ready'` 保持不变（`streamUrl` 不变），`phase==='preparing'` 保持不变。`seek`：无 current → 400 `NO_CURRENT`；`typeof positionSec !== 'number' || !Number.isFinite(positionSec) || positionSec < 0` → 400 `BAD_POSITION`；`phase!=='ready'` → 409 `NOT_READY`；`positionSec = durationSec>0 ? Math.min(positionSec, durationSec) : positionSec`，且 `seekSeq++`。`setAudio`：两者都缺 → 400 `MISSING_AUDIO_VALUE`；`vocalMode` 非法 → 400 `BAD_VOCAL_MODE`；`musicVolume` 非 0..100 整数 → 400 `BAD_VOLUME`；更新并持久化。`progress(epoch, positionSec, durationSec)`：epoch 不匹配忽略；否则更新 `positionSec/durationSec`（不 `stateVersion++`，仍通知订阅者）。`streamFailed(musicno, message)`：若当前歌 musicno 匹配且 `phase==='ready'` → `phase='error'`、`error=message`、`playing=false`、通知。持久化：任何持久化命令后 `stateVersion++`、`store.save({queue, vocalMode, musicVolume})`（`progress` 不保存）；并用 `emit()` 通知快照（`snapshot()` 注入 `getLibraryState()`、`current=queue[0]??null`、`hasAccompany` 状态字段、`next=queue[1]??null`、`queue=toSongJson(queue)`、`queueSize=queue.length`）。`start()`：从 `store.load()` 恢复（`null` → 默认）；校验/回退默认值；若 `queue[0]` 存在 → `epoch++`、`playing=false`、`startPrepare()`（`phase='preparing'`）。构造时不自动 start。`stop()`：`jobId++`（让在途 prepare 结果失效）。
  - SongJson 转换用 Task 1 的 `toSongJson`。

- [ ] **Step 1: 写 `store.test.ts` + `room.test.ts` 并确认失败**

`room.test.ts` 关键用例（FakeStore + 手动控制的 prepare Deferred）：
```ts
import { describe, expect, it, vi } from 'vitest';
import { Room } from './room.js';
import type { Song, LibraryState } from '../types.js';
import { toSongJson } from '../types.js';
import { ApiError } from '../errors.js';

const lib = (): LibraryState => ({ ready: true, syncing: false, progress: 100, message: '', error: null });
const song = (id: string): Song => ({ id, musicno: id, title: '歌' + id, singer: '歌手', category: '国语', language: '国语', filename: id + '.ts', accomp: 0 });
function deferred<T>() { let resolve!: (v: T) => void, reject!: (e: any) => void; const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; }); return { promise, resolve, reject }; }
function setup(saved: any = null) {
  const store = { load: () => saved, save: vi.fn() };
  const prepares: { song: Song; d: ReturnType<typeof deferred<{ url: string; hasAccompany: boolean }>> }[] = [];
  const room = new Room({ store, getLibraryState: lib, prepare: (s) => { const d = deferred<{ url: string; hasAccompany: boolean }>(); prepares.push({ song: s, d }); return d.promise; } });
  return { room, store, prepares };
}

describe('Room', () => {
  it('queues and plays songs; duplicate add is rejected; top/remove rules', async () => {
    const { room, prepares } = setup();
    room.addSong(song('a'));
    expect(room.snapshot()).toMatchObject({ phase: 'preparing', playing: true, epoch: 1, queueSize: 1 });
    prepares[0].d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    expect(room.snapshot()).toMatchObject({ streamUrl: '/hls/a/master.m3u8', hasAccompany: true });
    room.addSong(song('b')); room.addSong(song('c'));
    expect(() => room.addSong(song('b'))).toThrowError(expect.objectContaining({ code: 'ALREADY_QUEUED', status: 409 }));
    room.topSong('c');
    expect(room.snapshot().queue.map(s => s.id)).toEqual(['a', 'c', 'b']);
    expect(() => room.topSong('a')).toThrowError(expect.objectContaining({ code: 'CURRENT_SONG' }));
    expect(() => room.removeSong('z')).toThrowError(expect.objectContaining({ code: 'QUEUE_ITEM_NOT_FOUND' }));
    room.removeSong('c');
    expect(room.snapshot().queue.map(s => s.id)).toEqual(['a', 'b']);
  });
  it('ignores a stale prepare result after the user skipped ahead (Review Focus #2)', async () => {
    const { room, prepares } = setup();
    room.addSong(song('a')); room.addSong(song('b'));
    room.action('next');
    expect(room.snapshot().current?.id).toBe('b');
    prepares[0].d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await Promise.resolve(); await Promise.resolve();
    expect(room.snapshot()).toMatchObject({ current: toSongJson(song('b')), phase: 'preparing', streamUrl: null, epoch: 2 });
    prepares[1].d.resolve({ url: '/hls/b/master.m3u8', hasAccompany: false });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    expect(room.snapshot().streamUrl).toBe('/hls/b/master.m3u8');
  });
  it('advances on ended only for the current epoch and goes idle when the queue drains', async () => {
    const { room, prepares } = setup();
    room.addSong(song('a')); room.addSong(song('b')); prepares[0].d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: false });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    room.ended(999); // stale epoch ignored
    expect(room.snapshot().current?.id).toBe('a');
    room.ended(room.snapshot().epoch);
    expect(room.snapshot()).toMatchObject({ phase: 'preparing', playing: true, epoch: 2 });
    expect(room.snapshot().current?.id).toBe('b');
    prepares[1].d.resolve({ url: '/hls/b/master.m3u8', hasAccompany: false });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    room.action('next');
    expect(room.snapshot()).toMatchObject({ phase: 'idle', playing: false, current: null, next: null, queue: [], queueSize: 0, streamUrl: null, hasAccompany: false });
  });
  it('bumps seekSeq only on seek and not on progress reports', async () => {
    const { room, prepares } = setup();
    room.addSong(song('a')); prepares[0].d.resolve({ url: '/hls/a/master.m3u8', hasAccompany: true });
    await vi.waitFor(() => expect(room.snapshot().phase).toBe('ready'));
    room.action('seek', 30);
    expect(room.snapshot()).toMatchObject({ positionSec: 30, seekSeq: 1 });
    room.progress(room.snapshot().epoch, 35, 200);
    expect(room.snapshot()).toMatchObject({ positionSec: 35, seekSeq: 1 });
    expect(() => room.action('seek', NaN)).toThrowError(expect.objectContaining({ code: 'BAD_POSITION' }));
  });
  it('treats corrupt persisted state as defaults and still starts (Review Focus #5)', () => {
    const { room, prepareCalls } = { ...setup({ queue: 'bad', vocalMode: 'x', musicVolume: 999 }), prepareCalls: 0 };
    room.start();
    expect(room.snapshot()).toMatchObject({ queue: [], current: null, phase: 'idle', vocalMode: 'original', musicVolume: 85 });
  });
});
```

`store.test.ts`：`createRoomStore(tmpDb)`：`load()` 初始 `null`；`save({queue:[song('a')], vocalMode:'accompany', musicVolume:40})` 后 `load()` 深等；手工把该行 json 改为 `'{bad'` 后 `load()` 返回 `null` 不抛错。

- [ ] **Step 2: 实现 `store.ts`、`room.ts`**；`cd server && npm test -- src/room` → 通过。

- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(room): server-authoritative room state machine with persistence"`

---

### Task 12: Fastify 应用与 REST API

**Files:**
- Create: `server/src/api/routes.ts`、`server/src/app.ts`、`server/src/api/api.test.ts`

**Interfaces:**
- Produces:
  - `app.ts`: `interface AppDeps { config: Config; room: Room; library: LibraryService; pipeline: Pick<StreamPipeline, 'hasAccompany' | 'cache'> }`；`function buildApp(deps: AppDeps): FastifyInstance`（注册 error handler / 同源 hook / API 路由 / HLS 与 WS 由 Task 13 补；静态：`fs.existsSync(config.staticDir)` 时 `app.register(fastifyStatic, { root: config.staticDir, prefix: '/' })` 并定义 `GET /`、`GET /remote` 返回 `index.html` 文本或 `reply.sendFile('index.html')`）
  - `routes.ts`: `function registerApiRoutes(app: FastifyInstance, deps: Pick<AppDeps, 'room' | 'library'>): void`（Task 13 不修改它，除必要时）
- 路由（全部 `/api/v1/`）：
  - `GET /state` → `{ok:true, ...room.snapshot()}`。
  - `GET /songs?q=&type=song|singer&page=1&pageSize=20`：`type` 非 `singer` 即 `song`；`page>=1`；`pageSize` clamp 1..50；`q` trim 空 → `{ok:true, songs:[], page, pageSize, type, hasMore:false}`；否则 `await library.search({...})` → `{ok:true, songs, page, pageSize, type, hasMore}`。
  - `GET /hot?page=1&pageSize=10`：`pageSize` clamp 1..30 → `{ok:true, songs, page, pageSize, hasPrevious: page>1, hasMore}`。
  - `GET /queue` → `{ok:true, queue: snapshot.queue}`。
  - `POST /queue` body `{songId}`：非字符串/空 → 400 `MISSING_SONG_ID`；`library.getSong(songId)` 为 null → 404 `SONG_NOT_FOUND`；`room.addSong(song)` → 201 `{ok:true, message:'点歌成功'}`（`ALREADY_QUEUED` 等由 ApiError 处理）。
  - `PATCH /queue/:id` → `room.topSong(id)` → `{ok:true, message:'已置顶'}`。
  - `DELETE /queue/:id` → `room.removeSong(id)` → `{ok:true, message:'已删除'}`。
  - `POST /player/actions` body `{action, position?}`：允许 `pause|resume|next|replay|seek` 否则 400 `BAD_ACTION`；`seek` 用 `position` → `{ok:true, message:'操作已执行'}`。
  - `PATCH /player/audio` body `{vocalMode?, musicVolume?}` → `room.setAudio(...)` → `{ok:true, message:'音频设置已更新'}`。
  - `POST /player/progress` body `{epoch, positionSec, durationSec}`（均须有限数字，否则 400 `BAD_REQUEST`）→ `room.progress(...)` → `{ok:true}`。
  - `POST /player/ended` body `{epoch}`（有限数字）→ `room.ended(epoch)` → `{ok:true}`。
  - `POST /library/sync` body `{force?:boolean}` → `await library.sync({force: body?.force === true})` → 202 `{ok:true, started}`（`started:false` 时附 `message:'同步进行中'`）。
  - `GET /library/status` → `{ok:true, library: library.state()}`。
  - `GET /health` → `{ok:true, library:{ready: library.state().ready}}`。
- 错误处理：`setErrorHandler`：`ApiError` → `reply.code(err.status).send({ok:false, code:err.code, error:err.message})`；Fastify 解析/校验类 4xx（`err.statusCode` 400–499）→ 400 `{ok:false, code:'BAD_REQUEST', error:'请求参数错误'}`；其他 500 → `{ok:false, code:'INTERNAL_ERROR', error:'服务器内部错误'}`（并 `app.log.error(err)`）。
- 同源 hook（`onRequest`，仅 POST/PATCH/DELETE）：若存在 `origin` 头 → `new URL(origin)` 解析失败或 `url.host !== req.headers.host` → 403 `BAD_ORIGIN`「请求来源无效」；无 `origin` 放行。
- 成功响应可统一附 `stateVersion: room.snapshot().stateVersion`（除 `/state` 本身已有；不强求）。`GET /state` 返回的 `library` 由 snapshot 注入。

- [ ] **Step 1: 写 `api.test.ts` 并确认失败**

用假依赖直接构造真实 `Room`（`createRoomStore(tmp)`、`prepare: async s => ({url:'/hls/'+s.musicno+'/master.m3u8', hasAccompany:true})`）、Fake `LibraryService`（`search`/`hot`/`getSong`/`sync`/`state` 用 vi.fn；`getSong` 返回 `song('a')` 等），`buildApp({config: loadConfig({DATA_DIR: tmp, STATIC_DIR: nonexistent}), room, library, pipeline: {hasAccompany: () => false, cache: new StreamCache(tmp, 1<<20)}})`；用 `app.inject`。至少覆盖：
- `GET /api/v1/state` → 200 且 `ok:true`、`vocalMode:'original'`、`musicVolume:85`。
- `POST /api/v1/queue`（`payload:{songId:'a'}`）→ 201；再次同曲 → 409 `ALREADY_QUEUED`；无 `songId` → 400 `MISSING_SONG_ID`；`getSong` null → 404 `SONG_NOT_FOUND`。
- 同源：`PATCH /api/v1/player/audio` 带 `headers:{host:'ktv.local:8080', origin:'http://evil.test'}` → 403 `BAD_ORIGIN`；`origin:'http://ktv.local:8080'` → 200 且 `state.musicVolume===40`。
- 曲库未就绪：library.search 抛 `ApiError(503,'LIBRARY_NOT_READY','曲库正在初始化')` → 503 且 `code` 一致。
- `PATCH /api/v1/player/audio` 缺字段/坏 vocal/volume 101 → 400 对应 code；`POST /api/v1/player/actions` `{action:'seek'}` 等错误码（通过 room 错误）；`GET /api/v1/songs?q=` 空 → `songs:[]` 且不调用 library.search。
- `POST /api/v1/library/sync {force:true}` → 202 且 `library.sync` 收到 `{force:true}`。
- 非法 JSON body → 400 `BAD_REQUEST`（`headers:{'content-type':'application/json'}, payload:'{bad'`）。

- [ ] **Step 2: 实现 `routes.ts`、`app.ts`**；`cd server && npm test -- src/api` → 通过（必要时用 `app.listen({port:0})` 验证静态路由；`@fastify/static` 版本行为以安装版文档为准）。

- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(api): REST API with room, library and player routes"`

---

### Task 13: WebSocket 广播、HLS 路由、静态入口与 `index.ts` 装配

**Files:**
- Create: `server/src/ws.ts`、`server/src/api/hls.ts`、`server/src/realtime.test.ts`、`server/src/index.ts`
- Modify: `server/src/app.ts`（注册 ws 与 HLS 路由）

**Interfaces:**
- Produces:
  - `ws.ts`: `interface Realtime { broadcastState(): void; close(): Promise<void> }`；`function registerRealtime(app: FastifyInstance, deps: { room: Room; library: LibraryService }): Realtime` — 注册 `GET /ws`（`websocket: true`；`@fastify/websocket` v11+ 回调签名为 `(socket, req)`，以安装版为准）；新连接立即 `send(JSON.stringify({type:'state', state: room.snapshot()}))`；订阅 `room.subscribe` 与 `library.onChange` → 向所有 `readyState === 1` 的连接广播最新 `room.snapshot()`；每 30s 对每个 socket `ping()`（`unref` 定时器，若 socket 支持；否则跳过）；`close()` 清除定时器/订阅并关闭连接。
  - `buildApp` 内部 `const realtime = registerRealtime(app, { room, library })` 并 `app.addHook('onClose', async () => { await realtime.close(); })`——调用方关闭 `app.close()` 即可清理 WS。
  - `hls.ts`: `function registerHlsRoutes(app: FastifyInstance, deps: { room: Room; pipeline: Pick<StreamPipeline, 'hasAccompany' | 'cache'> }): void`
    - `GET /hls/:musicno/master.m3u8?vocal=original|accompany`：校验 `musicno` 为 `/^[A-Za-z0-9_-]+$/`；`fs.existsSync(path.join(cache.dirFor(musicno), 'meta.json'))` 为假 → 404 `NOT_FOUND`；否则 `buildMasterPlaylist({ hasAccompany: pipeline.hasAccompany(musicno), defaultVocal: vocal === 'accompany' ? 'accompany' : 'original' })`，`Content-Type: application/vnd.apple.mpegurl`，`Cache-Control: no-cache`。
    - `GET /hls/:musicno/:file`：`file` 参数 decode 后必须匹配 `/^[A-Za-z0-9_.-]+\.(m3u8|ts)$/` 且不含 `..`，否则 404；实际路径必须位于 `cache.dirFor(musicno)` 内（`path.resolve` 前缀校验）；文件不存在 → 404；`.m3u8` → `application/vnd.apple.mpegurl`、`Cache-Control: no-cache`；`.ts` → `video/mp2t`、`Cache-Control: public, max-age=31536000, immutable`；用 `reply.send(createReadStream(filePath))`。`meta.json`/`done`/其他扩展名一律 404（Review Focus #3）。
  - `app.ts` 的 `buildApp` 追加调用 `registerApiRoutes`、`registerHlsRoutes`、`registerRealtime`（HLS/WS 路由在 app 内注册；`buildApp` 可额外返回或挂载 `realtime`？保持 `buildApp(deps): FastifyInstance`，内部 `registerRealtime` 后不用暴露；测试用 `app.listen` 连接 WS 即可）。
  - `index.ts`：`loadConfig()` → 确保 `dataDir` 与 `tmp` 目录存在；`StreamCache` + `createStreamPipeline({ dataDir, cacheMaxBytes, resolver, onFinished: (j) => { if (!j.ok) room.streamFailed(j.musicno, j.error ?? '歌曲流中断') } })`；`createLibraryService({ dataDir, ttlDays, worker: spawnLibraryWorker(), syncer: createMuseSyncer() })`；`createSongResolver({ identity: loadOrCreateDeviceIdentity(dataDir), bridge: createAndroidBridge({ log }) })`；`Room({ store: createRoomStore(path.join(dataDir,'state.db')), getLibraryState: () => library.state(), prepare: async (song) => { const r = await pipeline.prepare({ musicno: song.musicno, accomp: song.accomp }); return { url: r.url, hasAccompany: r.hasAccompany }; } })`；`buildApp(...)`；`await library.start(); room.start(); await app.listen({ port, host })`；日志输出访问地址；`SIGINT/SIGTERM` 时 `room.stop(); await pipeline.shutdown(); await library.stop(); await app.close(); process.exit(0)`。`onFinished(false)` 注意 `room` 变量声明顺序（先 `let room` 或在创建后绑定回调）。

- [ ] **Step 1: 写 `realtime.test.ts` 并确认失败**

测试（`app.listen({port:0, host:'127.0.0.1'})`，使用 Node 全局 `WebSocket`）：
- 连接 `ws://127.0.0.1:${port}/ws` → 首条消息 `type:'state'` 且 `state.queue` 为 `[]`。
- 用 `fetch` 或 `app.inject` `PATCH /api/v1/player/audio {musicVolume: 30}` → 下一条 WS 消息 `state.musicVolume === 30`。
- 静态入口：临时 `STATIC_DIR` 放 `index.html`（内容含 `<div id="app"></div>`）与 `assets/app.js`；`GET /` 与 `GET /remote` → 200 且 `text/html` 含 `id="app"`；`GET /assets/app.js` → 200。
- HLS：临时 pipeline cache 根目录建 `cache/songs/123/`，写 `meta.json {"hasAccompany":true}`、`video.m3u8`、`audio_original.m3u8`、`audio_accompany.m3u8`、`v_00000.ts`、`done`、以及目录外 `state.db`；`GET /hls/123/master.m3u8?vocal=accompany` → 200、`content-type` 含 `application/vnd.apple.mpegurl`、body 中 `NAME="伴唱".*DEFAULT=YES`；`GET /hls/123/video.m3u8` → 200 且 body 等于文件；`GET /hls/123/v_00000.ts` → `video/mp2t`；`GET /hls/123/meta.json` → 404；`GET /hls/123/done` → 404；`GET /hls/123/..%2Fstate.db` 或 `/hls/123/..%5Cstate.db` → 404；`GET /hls/nope/master.m3u8` → 404。测试结束 `await app.close()`（避免 WS 定时器挂起，`unref`）。

- [ ] **Step 2: 实现 `ws.ts`、`hls.ts`、更新 `app.ts`、`index.ts`**；`cd server && npx tsc -p tsconfig.json --noEmit` 通过；`npm test` 全通过。

- [ ] **Step 3: 本地启动冒烟**

```bash
# 从仓库根目录；先构建服务端（Plan 2 完成后 web/dist 才会有前端）
DATA_DIR=./data-smoke PORT=18080 node server/dist/index.js &   # Windows PowerShell: $env:DATA_DIR='./data-smoke'; $env:PORT=18080; node server/dist/index.js
curl -s http://127.0.0.1:18080/api/v1/health
curl -s http://127.0.0.1:18080/api/v1/state
```
Expected：health 返回 `{"ok":true,...}`；state 返回完整快照（`library.ready` 首次为 false 并开始后台同步）。完成后删除 `data-smoke`。

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat(server): websocket broadcast, hls routes and app bootstrap"`

---

## Self-review 记录（写完核对）

- 覆盖：§6.1 曲库 → Task 2–4；§6.2 取址 → Task 5–6；§6.3 流管线 → Task 7–10；§6.4 状态机 → Task 11；§6.5 API/WS/HLS → Task 12–13；§7 Docker、§6.6 前端 → Plan 2。
- Review Focus 五项均已在指定 Task 的测试中落地。
- 类型一致性：`Song`/`SongJson`/`RoomSnapshot`/`LibraryState`（Task 1）贯穿全部 Task；`PreparedStream` 在 Task 10 定义、Task 11 的 `prepare` 回调返回 `{url, hasAccompany}` 子集；`HLS_FILES` 在 Task 8 定义、Task 10/13 复用。
