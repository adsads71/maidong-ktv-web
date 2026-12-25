# 麦动 KTV 网页版 — 前端与 Docker 实现计划（Plan 2/2）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 Plan 1 已完成的服务端之上，交付浏览器前端（`/` 播放端 + `/remote` 手机点歌台）、Dockerfile/docker-compose 与 README，使「`docker compose up -d --build` → 打开网页就能看/跟唱」成立。

**Architecture:** 单个 Vite + Preact + TypeScript 前端工程（`web/`），构建产物 `web/dist` 由 Plan 1 的 Fastify 服务端同源托管。所有状态来自 `/ws` 的 `{type:'state', state}` 推送（连接即推 + 变化广播），写操作走 `/api/v1/*`。播放用 `hls.js`（MSE 可用时）或原生 HLS（iOS Safari），服务端 master playlist 提供「原唱/伴唱」两条音频 rendition。Docker 用多阶段构建（build 阶段编译前后端，runtime 阶段 `node:22-bookworm-slim` + `ffmpeg`）。

**Tech Stack:** Vite、TypeScript、Preact（`@preact/preset-vite`）、`hls.js`、`qrcode`、Vitest（`preact-render-to-string` 用于组件静态渲染测试）、Docker / docker-compose。

**Spec:** `docs/superpowers/specs/2026-12-22-maidong-ktv-web-design.md`（§6.4–§7、§9 与本计划对应）。服务端接口见 Plan 1（`docs/superpowers/plans/2026-12-25-maidong-ktv-web-backend.md`）。

## Global Constraints

- 前端不依赖任何外网资源（无 CDN 字体/图标/脚本）；全部打包进 `web/dist`。
- 不请求麦克风、不引入录音 API（无 `getUserMedia`）。
- 路由：`/` 播放端、`/remote` 遥控端（同一个 SPA，按 `location.pathname` 切换）。
- API 信封：成功 `{ok:true,...}`，失败 `{ok:false,code,error}`；客户端 `api()` 在 `!res.ok || data.ok===false` 时抛 `ApiError(message, code, status)`。
- 视觉延续上游 `app/src/main/assets/mobile/app.{css,html}` 的紫色 Aurora / 玻璃卡片风格，但改成 Preact 组件与响应式布局；移动端竖屏不丢功能。
- 播放端是唯一出声页面；遥控端只下指令。播放端必须处理：自动播放被浏览器阻止（显示「点击开始播放」遮罩，点击后 `video.play()`）、`phase=preparing` 加载态、`phase=error`（重试/切歌）、「曲库初始化」阻塞态与「曲库更新」非阻塞指示。
- 服务端/前端类型字段以 Plan 1 `RoomSnapshot`（含 `seekSeq`、`hasAccompany`）为准。
- 每个 Task 结束：相关测试/构建通过 + `git commit`。

## Review Focus（前端/Docker 隐含的输入与失败模式）

1. `streamUrl` 已带查询串或异常时间值（NaN/负数/超长）→ `buildStreamUrl` 正确追加 `vocal`、`formatTime`/`clampSeek` 不崩（Task 1 测试）。
2. 浏览器不支持 MSE / 拿不到 `hls.audioTracks`（iOS Safari 原生 HLS）→ 切原伴唱走「带 `?vocal=` 重载并在当前时间恢复」而不是报错（`chooseAudioSwitch` Task 1 测试 + `usePlayer` 实现）。
3. WebSocket 断开、重连后旧 socket 的迟到事件 → 不把新连接标成断开、不重复建连；顶部显示重连 banner，重连成功恢复（Task 2 测试）。
4. 歌词/歌名含 HTML 特殊字符（`<script>`、`&`）与超长文本 → 渲染转义、不注入；当前行不显示置顶/删除（Task 3 `SongList` 渲染测试）。
5. 曲库状态三态：无库同步中（gate 遮罩 + 进度）、已有库更新中（非阻塞「正在更新曲库…x%」指示，页面可用）、就绪（正常）→ `libraryViewState` 测试（Task 1）+ 页面按之渲染（Task 4/5）。

---

### Task 1: Web 工程脚手架、共享类型、API 客户端与纯函数工具

**Files:**
- Modify: `web/package.json`、根 `package.json`（可选加 `dev:web` 脚本）
- Create: `web/tsconfig.json`、`web/vite.config.ts`、`web/index.html`、`web/src/main.tsx`（占位渲染 `<div>麦动 KTV</div>`）、`web/src/types.ts`、`web/src/api.ts`、`web/src/player/playerUtils.ts`、`web/src/player/playerUtils.test.ts`

**Interfaces:**
- `web/src/types.ts`（与 Plan 1 对齐）：`SongJson`、`LibraryState`、`Phase = 'idle'|'preparing'|'ready'|'error'`、`VocalMode = 'original'|'accompany'`、`RoomSnapshot`（含 `stateVersion, epoch, seekSeq, current, next, queue, queueSize, playing, phase, error, positionSec, durationSec, streamUrl, hasAccompany, vocalMode, musicVolume, library`）、`SearchResponse`（`ok:true; songs:SongJson[]; page:number; pageSize:number; type:'song'|'singer'; hasMore:boolean`）、`HotResponse`（`ok:true; songs; page; pageSize; hasPrevious; hasMore`）。
- `web/src/api.ts`:
  - `class ApiError extends Error { constructor(message:string, code?:string, status?:number) }`
  - `async function request<T>(path: string, init?: RequestInit): Promise<T>`（`cache:'no-store'`；有 body 时带 `Content-Type: application/json`；解析 JSON；`!res.ok || data.ok === false` → 抛 `ApiError(data.error || '操作失败', data.code, res.status)`）
  - `getState(): Promise<RoomSnapshot>`；`searchSongs(p:{q:string; type:'song'|'singer'; page:number; pageSize:number}, signal?: AbortSignal): Promise<SearchResponse>`；`getHot(page:number, pageSize?:number): Promise<HotResponse>`；`addToQueue(songId:string): Promise<void>`（POST `/api/v1/queue` `{songId}`）；`topQueue(id:string): Promise<void>`（PATCH `/api/v1/queue/:id` body `{}`）；`removeQueue(id:string): Promise<void>`（DELETE）；`playerAction(action:'pause'|'resume'|'next'|'replay'): Promise<void>`；`seekTo(positionSec:number): Promise<void>`（POST `/api/v1/player/actions` `{action:'seek', position: positionSec}`）；`patchAudio(v:{vocalMode?:VocalMode; musicVolume?:number}): Promise<void>`；`reportProgress(epoch:number, positionSec:number, durationSec:number): Promise<void>`；`reportEnded(epoch:number): Promise<void>`；`triggerLibrarySync(force?:boolean): Promise<{started:boolean}>`。
- `web/src/player/playerUtils.ts`:
  - `formatTime(sec: number | null | undefined): string`（非有限数或 ≤0 → `'0:00'`；`m:ss`，秒两位补零）
  - `buildStreamUrl(streamUrl: string, vocal: VocalMode): string`（无 `?` 用 `?vocal=`，已有查询串用 `&vocal=`）
  - `clampSeek(positionSec: number, durationSec: number): number`（非有限 pos → 0；`durationSec > 0` 时夹到 `[0, durationSec]`，否则 `Math.max(0, pos)`）
  - `pickAudioTrackIndex(tracks: Array<{name?: string}>, mode: VocalMode): number`（优先 `name` 含「伴」→ 伴唱、含「原」→ 原唱；否则 `mode==='accompany' ? Math.min(1, len-1) : 0`；空数组 0）
  - `chooseAudioSwitch(tracks: Array<{name?: string}> | null | undefined, mode: VocalMode): { kind:'inplace'; index:number } | { kind:'reload'; vocal:VocalMode }`（`tracks && tracks.length >= 2` → `inplace`；否则 `reload`）
  - `libraryViewState(lib: LibraryState): 'gate' | 'updating' | 'ready'`（`!ready` → `gate`；`syncing && ready` → `updating`；否则 `ready`）

- [ ] **Step 1: 脚手架** — `web/package.json`：`type: module`；scripts `dev: vite`、`build: vite build`、`test: vitest run`；deps `preact hls.js qrcode`；devDeps `vite @preact/preset-vite typescript vitest preact-render-to-string @types/qrcode`（用 `npm install` 装最新兼容版）；根目录 `npm install`。`web/tsconfig.json`：`jsx: react-jsx`、`jsxImportSource: preact`、`target ES2020`、`module ESNext`、`moduleResolution Bundler`、`strict true`、`lib ["ES2021","DOM","DOM.Iterable"]`、`types ["vite/client"]`、`noEmit true`。`web/vite.config.ts`：`plugins:[preact()]`、`build:{ outDir:'dist' }`、`server:{ proxy:{ '/api':'http://localhost:8080', '/hls':'http://localhost:8080', '/ws':{ target:'ws://localhost:8080', ws:true } } }`、`test:{ include:['src/**/*.test.{ts,tsx}'], environment:'node' }`。`web/index.html`：`<div id="app"></div><script type="module" src="/src/main.tsx"></script>`，中文标题「麦动 KTV」。

- [ ] **Step 2: 写 `playerUtils.test.ts` 并确认失败**

```ts
import { describe, expect, it } from 'vitest';
import { buildStreamUrl, chooseAudioSwitch, clampSeek, formatTime, libraryViewState, pickAudioTrackIndex } from './playerUtils';

describe('playerUtils', () => {
  it('formats times safely', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65.4)).toBe('1:05');
    expect(formatTime(-3)).toBe('0:00');
    expect(formatTime(NaN)).toBe('0:00');
    expect(formatTime(Infinity)).toBe('0:00');
  });
  it('appends vocal to stream urls', () => {
    expect(buildStreamUrl('/hls/123/master.m3u8', 'accompany')).toBe('/hls/123/master.m3u8?vocal=accompany');
    expect(buildStreamUrl('/hls/1/master.m3u8?x=1', 'original')).toBe('/hls/1/master.m3u8?x=1&vocal=original');
  });
  it('clamps seek positions', () => {
    expect(clampSeek(300, 200)).toBe(200);
    expect(clampSeek(-5, 200)).toBe(0);
    expect(clampSeek(50, NaN)).toBe(50);
    expect(clampSeek(NaN, 100)).toBe(0);
  });
  it('picks audio track by name and falls back by order', () => {
    const tracks = [{ name: '原唱' }, { name: '伴唱' }];
    expect(pickAudioTrackIndex(tracks, 'original')).toBe(0);
    expect(pickAudioTrackIndex(tracks, 'accompany')).toBe(1);
    expect(pickAudioTrackIndex([{ name: 'a' }, { name: 'b' }], 'accompany')).toBe(1);
    expect(pickAudioTrackIndex([{ name: '仅一条' }], 'accompany')).toBe(0);
    expect(pickAudioTrackIndex([], 'accompany')).toBe(0);
  });
  it('chooses reload strategy when audio tracks are unavailable (native HLS)', () => {
    expect(chooseAudioSwitch([{ name: '原唱' }, { name: '伴唱' }], 'accompany')).toEqual({ kind: 'inplace', index: 1 });
    expect(chooseAudioSwitch(null, 'original')).toEqual({ kind: 'reload', vocal: 'original' });
    expect(chooseAudioSwitch([{ name: '原唱' }], 'accompany')).toEqual({ kind: 'reload', vocal: 'accompany' });
  });
  it('maps library state to view state', () => {
    const base = { ready: true, syncing: false, progress: 100, message: '', error: null };
    expect(libraryViewState({ ...base, ready: false, syncing: true, progress: 30 })).toBe('gate');
    expect(libraryViewState({ ...base, syncing: true, progress: 30 })).toBe('updating');
    expect(libraryViewState(base)).toBe('ready');
  });
});
```

Run: `cd web && npm test -- src/player/playerUtils.test.ts` → FAIL。

- [ ] **Step 3: 实现 `types.ts`、`api.ts`、`playerUtils.ts`、占位 `main.tsx`**；跑 `npm test -w web` 与 `npm run build -w web`（根目录）→ 通过。

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat(web): scaffold, api client and player helpers"`

---

### Task 2: 房间状态 Store、WebSocket 连接与重连

**Files:**
- Create: `web/src/state/store.ts`、`web/src/state/store.test.ts`、`web/src/state/useRoomStore.ts`

**Interfaces:**
- Produces:
  - `interface RoomStoreState { state: RoomSnapshot | null; connected: boolean }`；`interface RoomStore { get(): RoomStoreState; setState(s: RoomSnapshot): void; setConnected(c: boolean): void; subscribe(fn: () => void): () => void }`；`function createRoomStore(): RoomStore`（不可变更新；`setState`/`setConnected` 值没变不通知；`subscribe` 返回取消函数）
  - `function reconnectDelay(attempt: number): number`（`Math.min(10000, 1000 * 2 ** Math.min(attempt, 4))`）
  - `interface WebSocketLike { onopen: ((ev?: unknown) => void) | null; onmessage: ((ev: { data: unknown }) => void) | null; onclose: ((ev?: unknown) => void) | null; onerror: ((ev?: unknown) => void) | null; close(): void }`
  - `function connectRoomSocket(store: RoomStore, opts?: { url?: string; createSocket?: (url: string) => WebSocketLike; schedule?: (fn: () => void, ms: number) => unknown; cancelSchedule?: (id: unknown) => void }): () => void`
    - 默认 `url = (location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host + '/ws'`；默认 `createSocket = (u) => new WebSocket(u)`。
    - 行为：socket `onopen` → `store.setConnected(true)`；`onmessage` 解析 JSON，`msg.type === 'state'` → `store.setState(msg.state)` 且 `setConnected(true)`；`onclose`/`onerror` →（仅当该 socket 仍是当前 socket）`setConnected(false)`，用 `schedule(() => connect(), reconnectDelay(attempt++))` 重连；连接成功时 `attempt = 0`。旧 socket 的迟到事件（已被新 socket 取代时）必须忽略。返回的断开函数：标记 closed、清掉待执行定时器、把当前 socket 处理函数置空后 `close()`。
  - `web/src/state/useRoomStore.ts`: `function useRoomStore(store: RoomStore): RoomStoreState`（Preact hook：`useState(store.get())` + `useEffect` 订阅）。
  - `web/src/state/store.ts` 导出单例 `export const roomStore = createRoomStore();`
- `connectRoomSocket` 收到 `{type:'state', state}` 之外的 msg 忽略；`JSON.parse` 失败不抛。

- [ ] **Step 1: 写 `store.test.ts` 并确认失败**

```ts
import { describe, expect, it, vi } from 'vitest';
import { createRoomStore, connectRoomSocket, reconnectDelay } from './store';
import type { RoomSnapshot } from '../types';

class FakeSocket {
  onopen: any = null; onmessage: any = null; onclose: any = null; onerror: any = null;
  closed = false; constructor(public url: string) {}
  close() { this.closed = true; }
  open() { this.onopen?.({}); }
  message(data: unknown) { this.onmessage?.({ data: JSON.stringify(data) }); }
  drop() { this.onclose?.({}); }
}
const snapshot = (v: number) => ({ stateVersion: v } as RoomSnapshot);

describe('room store', () => {
  it('notifies subscribers and skips identical updates', () => {
    const store = createRoomStore(); const fn = vi.fn(); store.subscribe(fn);
    store.setState(snapshot(1)); expect(fn).toHaveBeenCalledTimes(1);
    store.setState(snapshot(1)); expect(fn).toHaveBeenCalledTimes(1);
    expect(store.get().state).toEqual(snapshot(1));
  });
  it('reconnects with backoff and ignores stale socket events after reconnect', () => {
    const store = createRoomStore(); const sockets: FakeSocket[] = [];
    const timers: Array<() => void> = [];
    connectRoomSocket(store, {
      url: 'ws://test/ws',
      createSocket: (u) => { const s = new FakeSocket(u); sockets.push(s); return s; },
      schedule: (fn) => { timers.push(fn); return timers.length; },
      cancelSchedule: () => {},
    });
    expect(sockets).toHaveLength(1); expect(sockets[0].url).toBe('ws://test/ws');
    sockets[0].open(); expect(store.get().connected).toBe(true);
    sockets[0].message({ type: 'state', state: snapshot(1) });
    expect(store.get().state).toEqual(snapshot(1));
    sockets[0].drop(); expect(store.get().connected).toBe(false);
    timers.shift()!(); expect(sockets).toHaveLength(2);
    sockets[1].open(); sockets[1].message({ type: 'state', state: snapshot(2) });
    expect(store.get()).toMatchObject({ connected: true, state: snapshot(2) });
    sockets[0].drop(); // stale event must be ignored
    expect(store.get().connected).toBe(true);
    expect(timers).toHaveLength(0);
    expect([reconnectDelay(0), reconnectDelay(1), reconnectDelay(3), reconnectDelay(10)]).toEqual([1000, 2000, 8000, 10000]);
  });
});
```

- [ ] **Step 2: 实现 `store.ts`、`useRoomStore.ts`**；`cd web && npm test -- src/state/store.test.ts` → 通过。

- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(web): room store and reconnecting websocket transport"`

---

### Task 3: 共享 UI 组件（二维码、歌曲列表、搜索、热门、队列）

**Files:**
- Create: `web/src/components/QrCode.tsx`、`web/src/components/SongList.tsx`、`web/src/components/SongList.test.tsx`、`web/src/components/SearchPanel.tsx`、`web/src/components/HotPanel.tsx`、`web/src/components/QueuePanel.tsx`

**Interfaces:**
- `QrCode({ value: string; size?: number })`：`useEffect` 里 `import QRCode from 'qrcode'` → `QRCode.toDataURL(value, { margin: 1, width: size ?? 160 })` → `<img class="qr" src={dataUrl} alt="扫码点歌" />`（加载中渲染空占位 div）。
- `SongList({ songs, mode, currentId, queuedIds, onAction }: { songs: SongJson[]; mode: 'search'|'hot'|'queue'; currentId?: string | null; queuedIds?: ReadonlySet<string>; onAction?: (action: 'order'|'top'|'remove', song: SongJson) => void })`：
  - 每行：序号（queue 模式且当前行显示 `♪`，其他为两位序号）、标题、歌手 + 语言；文本必须经 Preact 文本节点渲染（自动转义，不用 `innerHTML`）。
  - `mode !== 'queue'`：显示 `点歌` 按钮；若 `queuedIds?.has(song.id)` 显示禁用的 `已点`。
  - `mode === 'queue'`：当前行（`song.id === currentId`）显示 `正在播放` 标签、不渲染 `置顶`/`×`；其他行渲染 `置顶` 与 `×`（`aria-label="删除"`），点击分别 `onAction?.('top'|'remove', song)`。
  - 空列表渲染 `暂无歌曲`。
- `SearchPanel({ queuedIds?, onToast? }: { queuedIds?: ReadonlySet<string>; onToast?: (msg: string) => void })`：内部状态 `type: 'song'|'singer'`（默认 song）、`query`、`results`、`page`、`hasMore`、`busy`；提交表单：trim 空 → `onToast?.('请输入名称')`；同一 `type|query` 且已有结果 → 不重复请求；否则 `AbortController` 取消旧请求，`searchSongs({q, type, page:1, pageSize:20}, signal)` → 渲染 `SongList mode="search"` + `加载更多` 按钮（`hasMore` 时显示，点击加载下一页并追加）；请求被 abort 不提示错误，其他错误 `onToast?.(err.message)`；首页 `hasMore` 时 500ms 后后台预热第 2 页（失败忽略）。点歌按钮：`addToQueue(song.id)` 成功 `onToast?.('已加入歌单')`，失败 `onToast?.(err.message)`（409 也照提示）。
- `HotPanel({ queuedIds?, onToast?, pageSize = 10 }: { queuedIds?: ReadonlySet<string>; onToast?: (msg: string) => void; pageSize?: number })`：挂载时 `getHot(1, pageSize)`；内部 `page/hasPrevious/hasMore/songs`；`上一页`/`下一页` 按钮 + 页码；`SongList mode="hot"`；失败显示 `热歌排行加载失败` 并 toast。
- `QueuePanel({ state, onToast? }: { state: RoomSnapshot | null; onToast?: (msg: string) => void })`：`SongList mode="queue" songs={state?.queue ?? []} currentId={state?.current?.id}`；`top` → `topQueue` → toast `已置顶为下一首`；`remove` → `removeQueue` → toast `已从歌单移除`；错误 toast 错误信息；空队列显示 `还没有点歌`。

- [ ] **Step 1: 写 `SongList.test.tsx` 并确认失败**

```tsx
import { h } from 'preact';
import { renderToString } from 'preact-render-to-string';
import { describe, expect, it } from 'vitest';
import { SongList } from './SongList';
import type { SongJson } from '../types';

const mk = (id: string, title = '月亮代表我的心'): SongJson => ({
  id, musicno: id, title, singer: '邓丽君', category: '国语', language: '国语', filename: id + '.ts', accomp: 0,
  favorite: false, playCount: 0, hasOriginal: false, hasAccompany: false, hasLyric: false,
});

describe('SongList', () => {
  it('search rows offer 点歌 and show disabled 已点 for queued songs', () => {
    const html = renderToString(<SongList mode="search" songs={[mk('1'), mk('2')]} queuedIds={new Set(['2'])} />);
    expect(html).toContain('点歌');
    expect(html).toMatch(/disabled[^>]*>已点|已点/);
  });
  it('queue current row shows 正在播放 without 置顶/删除; others do', () => {
    const current = renderToString(<SongList mode="queue" songs={[mk('1')]} currentId="1" />);
    expect(current).toContain('正在播放');
    expect(current).not.toContain('置顶');
    const other = renderToString(<SongList mode="queue" songs={[mk('1'), mk('2')]} currentId="1" />);
    expect(other).toContain('置顶');
    expect(other).toContain('aria-label="删除"');
  });
  it('escapes html in titles', () => {
    const html = renderToString(<SongList mode="search" songs={[mk('1', '<script>alert(1)</script>')]} />);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });
  it('renders empty state', () => {
    expect(renderToString(<SongList mode="search" songs={[]} />)).toContain('暂无歌曲');
  });
});
```

- [ ] **Step 2: 实现五个组件**；`cd web && npm test -- src/components/SongList.test.tsx` → 通过；`npm run build -w web` 通过。

- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(web): shared song list, search, hot, queue and qr components"`

---

### Task 4: 播放端页面与播放 Hook（`usePlayer` + `PlayerPage`）

**Files:**
- Create: `web/src/player/usePlayer.ts`、`web/src/player/PlayerPage.tsx`、`web/src/player/player.css`

**Interfaces:**
- `usePlayer(state: RoomSnapshot | null): { videoRef: RefObject<HTMLVideoElement>; playBlocked: boolean; unlock: () => void }`
- `PlayerPage(): JSX.Element`（读取 `roomStore` via `useRoomStore`；`onToast` 状态渲染 `#toast`）

`usePlayer` 行为契约：
- 持有单个 `<video>`（`playsInline`、无原生 controls）；`usePlayer` 里用 `useRef<HTMLVideoElement>` 返回 `videoRef`。
- **载入**：监听 `state?.epoch`、`state?.streamUrl`、`state?.phase`：当 `phase !== 'ready' || !streamUrl` → 卸载现有播放（销毁 hls、`video.pause()`、`removeAttribute('src')`、`load()`）、`loadedEpochRef = null`、返回。当 `loadedEpochRef.current === state.epoch` → 不重载。否则 `loadedEpochRef = state.epoch`：
  - `Hls.isSupported()` → `new Hls({ startPosition: state.positionSec > 0 ? state.positionSec : 0 })`；`hls.loadSource(buildStreamUrl(streamUrl, state.vocalMode))`；`hls.attachMedia(video)`；`MANIFEST_PARSED` 后：按 `chooseAudioSwitch(hls.audioTracks, state.vocalMode)` 若 `inplace` 设置 `hls.audioTracks[index].enabled = true`；若 `state.positionSec > 0` 尝试 `video.currentTime = state.positionSec`（`loadedmetadata` 后）；`state.playing` 为真则 `video.play().catch(e => 若 e.name==='NotAllowedError' setPlayBlocked(true))`。
  - 不支持 Hls 且 `video.canPlayType('application/vnd.apple.mpegurl') !== ''` → 原生 HLS：`video.src = buildStreamUrl(streamUrl, state.vocalMode)`；`loadedmetadata` 后 seek 到 `state.positionSec`，按 `state.playing` 播放。
  - 不支持也不原生 → 不崩溃，保持 loading（可在页面提示）。
  - `<video>` 事件：`ended` → `reportEnded(state.epoch)`；`timeupdate` → 距上次上报 ≥1000ms 时 `reportProgress(state.epoch, video.currentTime, Number.isFinite(video.duration) ? video.duration : 0)`（catch 忽略错误）。
  - 卸载/换 epoch 清理：`hls?.destroy()`、暂停、移除 src；用 ref 避免闭包拿到旧 state（`stateRef.current = state`）。
- **播放/暂停**：监听 `state?.playing`（仅当 `loadedEpochRef.current === state?.epoch`）：true → `video.play().then(() => setPlayBlocked(false)).catch(e => { if (e?.name === 'NotAllowedError') setPlayBlocked(true); })`；false → `video.pause()`。`unlock()` → `video.play().then(() => setPlayBlocked(false)).catch(() => {})`。
- **音量**：监听 `state?.musicVolume` → `video.volume = Math.min(1, Math.max(0, musicVolume / 100))`（try/catch）。
- **原伴唱切换**：监听 `state?.vocalMode`（仅当已加载该 epoch）：若有 hls 且 `hls.audioTracks?.length >= 2` → `chooseAudioSwitch` → `inplace`：设置 `hls.audioTracks[index].enabled = true`；`reload`：记录 `pos = video.currentTime`，销毁 hls 并重新载入（hls.js 用新 `buildStreamUrl(streamUrl, mode)`，保持当前 `epoch`；原生路径设置新 `video.src`），在元数据就绪后 `video.currentTime = pos` 并按 `state.playing` 播放。
- **远端 seek**：监听 `state?.seekSeq` 变化（Plan 1 的 `RoomSnapshot` 提供）→ `video.currentTime = clampSeek(state.positionSec, Number.isFinite(video.duration) ? video.duration : 0)`（只响应 `seekSeq` 变化，不响应 progress 带来的 `positionSec` 变化）。

`PlayerPage` 结构与行为：
- 若 `!state` → 全屏「正在连接麦动 KTV…」。
- `libraryViewState(state.library) === 'gate'` → 初始化遮罩：标题、进度条（`progress%`）、`message`；`error` 存在时显示错误与「重试」按钮（`triggerLibrarySync()`）。
- 无 `state.current`（空闲页）：顶部品牌 + 曲库更新中提示（`updating` 时「正在更新曲库…x%」）；主区：二维码卡片（`<QrCode value={location.origin + '/remote'} />`，若 `location.hostname` 为 `localhost`/`127.0.0.1` 给出提示「请改用局域网 IP 访问，手机扫码才能连上」）、`QueuePanel`、`SearchPanel`、`HotPanel`（都传 `queuedIds = new Set(state.queue.map(s => s.id))`）。竖屏自动单列（CSS）。
- 有 `state.current`（播放页）：`<video ref={videoRef} class="player-video" playsInline />` 铺满舞台；覆盖层：
  - `phase==='preparing'` → 居中 spinner + 「正在准备《title》…」；
  - `phase==='error'` → 错误文案（`state.error || '播放失败'`）+ 重试按钮（`playerAction('replay')`）+ 切歌（`playerAction('next')`）；
  - `playBlocked` → 「点击开始播放」按钮（`unlock`）；
  - 顶部信息条：`正在播放` + title - singer，`下一首` next?.title；右侧小二维码（点击打开抽屉）/「曲库更新中」小指示（`updating` 时）。
  - 底部控制条（播放中 3 秒无操作自动隐藏，`pointermove`/点击舞台唤出；暂停或 `phase!=='ready'` 时常显）：进度条 `<input type="range" min={0} max={Math.max(1, state.durationSec)} step={1} value={Math.min(seekDraft ?? state.positionSec, Math.max(1, state.durationSec))} disabled={state.durationSec <= 0} onChange={...seekTo(Number(value))} />` + `formatTime` 当前/总时长；按钮：重唱（`playerAction('replay')`）、播放/暂停（根据 `state.playing` 调 `pause`/`resume`）、切歌（`next`）、原唱/伴唱分段（仅 `state.hasAccompany` 为真时显示/可用；点击 `patchAudio({vocalMode})`）、音量滑杆（0–100，`onInput` 只更新本地 draft，`onChange` 调 `patchAudio({musicVolume})`）、全屏（`document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()`，catch 忽略）、「点歌/已点」抽屉开关。
  - 抽屉（右侧或底部 sheet）：两个 tab「点歌」= `SearchPanel` + `HotPanel`；「已点」= `QueuePanel`；点关闭或遮罩关闭。
  - 所有 `api()` 调用 `catch (e) => toast(e.message)`。
- 无障碍/触控：所有按钮有中文文本或 `aria-label`；滑杆不要被 `<label>` 包裹（参考上游约定）。

- [ ] **Step 1: 实现 `usePlayer.ts`、`PlayerPage.tsx`、`player.css`**（`hls.js` 事件/API 以安装版类型为准，TypeScript 需通过）。
- [ ] **Step 2: 验证** — `npm run build -w web` 通过；本地起服务（Plan 1 产物，`DATA_DIR=./data-dev PORT=8800 node server/dist/index.js`）+ `npm run dev -w web`（Vite 代理当前指向 8080，校准时改或起在 8080）；手工检查（清单写进 commit message 或 PR 描述）：
  - [ ] 空闲页可见搜索/热门/队列/二维码；提交搜索出现结果并可点歌（或提示错误）。
  - [ ] 有歌并 ready 后视频播放；切原伴唱（双音轨源）、暂停/继续、重唱、切歌、进度拖动、音量、全屏、抽屉开合。
  - [ ] 自动播放被阻止时出现「点击开始播放」，点击后可播。
  - [ ] 播放结束自动进下一首；队列空回到空闲页。
- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(web): player page with hls.js playback, audio track switching and controls"`

---

### Task 5: 手机遥控端 `/remote` 页面与全局样式

**Files:**
- Create: `web/src/remote/RemotePage.tsx`、`web/src/remote/remote.css`、`web/src/styles.css`（全局重置/主题变量/共用卡片/按钮/toast/响应式）

**Interfaces:** `RemotePage(): JSX.Element`（读取 `roomStore` via `useRoomStore`）

页面行为：
- 连接中断：`!connected` 时顶部固定 banner「连接中断，正在重新连接…」（`state` 为空时页面居中显示同样的加载文案）。
- 顶部：品牌（麦动 KTV）+ 连接状态 + 已点徽标（`state.queueSize`，点击切到已点 tab）。
- 曲库 gate（`libraryViewState==='gate'`）：显示「曲库初始化中… x%」卡片并禁用点歌；`updating` 时只在顶部显示小字「正在更新曲库…x%」，不影响点歌。
- 3 个 tab（底部导航）：**遥控 / 点歌 / 已点**（与上游手机页信息架构一致）：
  - **遥控**：当前播放卡（current?.title / singer，空则「暂无歌曲 / 请先点一首喜欢的歌」）；控制按钮行：重唱（`playerAction('replay')`）、暂停/继续（按 `state.playing` 调 `pause`/`resume`，按钮文案切换）、切歌（`next`）——无 current 时按钮 disabled；「声音控制」卡：原唱/伴唱分段（`state.hasAccompany` 为假时禁用并提示「当前歌曲不支持原伴唱切换」；点击 `patchAudio({vocalMode})`）、音乐音量滑杆（0–100，`onInput` 本地 draft、`onChange` → `patchAudio({musicVolume})`）；「下一首」卡：`state.next?.title || '队列为空'` + 查看队列按钮（切到已点 tab）。
  - **点歌**：`SearchPanel`（传 `queuedIds`、`onToast`）+ `HotPanel`。
  - **已点**：`QueuePanel`（`state`、`onToast`）。
- 不请求麦克风；不轮询 state（仅 WS）；`onToast` 渲染 `#toast`（自动隐藏 1.6s）。
- 样式：在 `styles.css` 里定义深紫渐变 + Aurora 背景、玻璃卡片、主按钮、tab/底部导航、滑杆样式（可参考上游 `app/src/main/assets/mobile/app.css` 后重写为类名一致的组件样式）；`remote.css`/`player.css` 补充页面专属布局；`body` 去掉默认 margin；`@media (max-width: 820px)` 与横屏大屏布局区分开。

- [ ] **Step 1: 实现 `styles.css`、`remote.css`、`RemotePage.tsx`**。
- [ ] **Step 2: 验证** — `npm run build -w web` 通过；启动本地服务后手工检查（窄窗口/手机尺寸 DevTools）：
  - [ ] 遥控页可切换三 tab、点歌后队列徽标变化、遥控按钮改变播放端状态、音量/原伴唱同步到播放端。
  - [ ] 播放端与遥控端同时打开：任一端操作 ≤1s 内另一端更新（WS 推送）。
  - [ ] 断网/停止服务后出现重连 banner，恢复后自动重连。
  - [ ] 竖屏 375px 宽无横向滚动、按钮可点。
- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(web): remote page and shared styles"`

---

### Task 6: 应用入口与路由接线

**Files:**
- Modify: `web/src/main.tsx`

**行为：**
- `import './styles.css'`；`connectRoomSocket(roomStore)` 只调用一次；按 `window.location.pathname.startsWith('/remote')` 渲染 `<RemotePage />` 或 `<PlayerPage />` 到 `#app`；页面标题可分别设置为「麦动 KTV」/「麦动 KTV 手机点歌」。
- 处理 `beforeunload` 不额外做；热更新场景不重复连接。

- [ ] **Step 1: 实现 `main.tsx`**；`npm run build -w web` 通过。
- [ ] **Step 2: 与真实服务端联调冒烟** — 构建服务端（`npm run build -w server`），以 `DATA_DIR=./data-dev PORT=8080 node server/dist/index.js` 启动（会触发真实曲库同步；若等待过久可先用 `library/sync` 接口观察状态），浏览器打开 `http://localhost:8080/` 与 `http://localhost:8080/remote`：确认无控制台报错、WS 已连接、`GET /api/v1/state` 与页面一致。完成后停止服务并删除 `data-dev`。
- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat(web): route player and remote pages from one entry"`

---

### Task 7: Dockerfile、docker-compose、.dockerignore 与 README

**Files:**
- Create: `Dockerfile`、`docker-compose.yml`、`.dockerignore`、`README.md`

**Interfaces / 内容：**
- `Dockerfile`（多阶段，使用 `node:22-bookworm-slim`；不引入构建时联网以外的运行时依赖；不要 `npm ci --omit=dev` 在 build 之前导致无法编译）：
  ```dockerfile
  FROM node:22-bookworm-slim AS build
  WORKDIR /app
  COPY package.json package-lock.json ./
  COPY server/package.json ./server/package.json
  COPY web/package.json ./web/package.json
  RUN npm ci
  COPY . .
  RUN npm run build && npm prune --omit=dev

  FROM node:22-bookworm-slim AS runtime
  RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
  WORKDIR /app
  ENV NODE_ENV=production PORT=8080 DATA_DIR=/data
  COPY --from=build /app/node_modules ./node_modules
  COPY --from=build /app/package.json ./package.json
  COPY --from=build /app/server/package.json ./server/package.json
  COPY --from=build /app/server/dist ./server/dist
  COPY --from=build /app/web/dist ./web/dist
  RUN mkdir -p /data && chown -R node:node /data
  USER node
  EXPOSE 8080
  VOLUME ["/data"]
  HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
  CMD ["node", "server/dist/index.js"]
  ```
  注意：`npm prune --omit=dev` 保留 workspace 生产依赖（`better-sqlite3` 为 glibc prebuilt）；若 prune 后运行时缺模块，改为 `npm ci --omit=dev` 在 runtime 阶段安装生产依赖（同样基于 bookworm-slim，确保 `better-sqlite3` 架构匹配）。以本地/目标机验证结果为准。
- `.dockerignore`：`node_modules`、`**/node_modules`、`**/dist`、`data`、`data-*`、`.git`、`docs`、`*.log`。
- `docker-compose.yml`（与规范一致）：
  ```yaml
  services:
    maidong-ktv:
      build: .
      image: maidong-ktv-web:latest
      ports: ["8080:8080"]
      volumes: ["ktv-data:/data"]
      environment: ["TZ=Asia/Shanghai", "KTV_CACHE_MAX_GB=5"]
      restart: unless-stopped
  volumes:
    ktv-data:
  ```
- `README.md`（中文，面向普通用户 + 开发者）：
  1. 项目简介与截图占位（可选）：网页版麦动 KTV，Docker 部署，任何设备浏览器打开就能看/跟唱，无麦克风。
  2. 快速开始：`docker compose up -d --build` → 打开 `http://<主机IP>:8080`（播放端）与手机扫码/`/remote`（点歌台）；首次启动自动同步曲库（430MB gz，约 1GB），页面会显示进度；数据都在 `ktv-data` 卷。
  3. 多架构：`docker buildx build --platform linux/amd64,linux/arm64 -t maidong-ktv-web:latest .`（或目标机直接 compose 构建）。
  4. 环境变量表：`PORT`、`DATA_DIR`、`KTV_CACHE_MAX_GB`、`KTV_LIBRARY_SYNC_TTL_DAYS`、`TZ`。
  5. 数据与备份：卷内容（muse.db、state.db、device.json、cache/songs、tmp）；如何清理缓存（停容器后删卷内 `cache/songs`）。
  6. 开发：`npm install`、`npm run build`、`npm test`、`npm run dev -w server` + `npm run dev -w web`（Vite 代理 8080）、`npx tsx server/scripts/try-song.ts <musicno>`。
  7. 常见问题：取址失败/403（歌源按出口 IP+设备风控；固定设备身份；换公网 IP/稍后重试；查看服务端日志）；曲库同步失败（网络/DNS、查看日志与重试按钮）；无法自动播放（浏览器要求先点击一次「点击开始播放」；iOS 音量由系统控制）；二维码扫不开（用局域网 IP 而非 localhost、同网段）；缓存占空间（`KTV_CACHE_MAX_GB`）；清晰度（取址参数 720，实测源返回 480p）；多播放端同时开会有回声（只开一个）。
  8. 许可与致谢：完整保留上游非商用协议链接；原作者 Maidong Developer Team（杨家三郎）与原项目地址（gitee.com/weishilong/maidong-ktv、github.com/ktv668899/maidong-ktv）；衍生版本免费、开源、禁止商用；歌曲内容版权归版权方。

- [ ] **Step 1: 写四个文件**（README 中命令同时给 bash 与 Windows PowerShell 的关键示例）。
- [ ] **Step 2: 本机无法建 Docker 镜像时做静态核对**：`docker` 不存在 → 确认 `.dockerignore` 不误排 `server/dist`/`web/dist`（构建阶段在镜像内生成，不会用本地 dist）；核对 `COPY` 源路径都存在（`package-lock.json`、`server/package.json`、`web/package.json`、`server/dist`、`web/dist` 由 `npm run build` 产出）。
- [ ] **Step 3: Commit** — `git add -A && git commit -m "build: docker image, compose and readme"`

---

### Task 8: 端到端验证与交接清单

**Files:**
- Modify: `README.md`（把验证结果/已知限制补进"常见问题/验证"小节，如需）

- [ ] **Step 1: 构建与测试基线**

```bash
cd F:/OpenCode/maidong-ktv-web
npm run build          # server tsc + web vite build 都通过
npm test               # server vitest 全通过
npm test -w web        # web vitest 全通过
```
Expected：全部 exit 0。

- [ ] **Step 2: 产物冒烟（真实服务进程）**

```bash
DATA_DIR=./data-smoke PORT=18080 node server/dist/index.js &   # PowerShell: $env:DATA_DIR='./data-smoke'; $env:PORT='18080'; node server/dist/index.js
curl -s http://127.0.0.1:18080/api/v1/health                  # {"ok":true,...}
curl -s -o NUL -w "%{http_code} %{content_type}\n" http://127.0.0.1:18080/          # 200 text/html
curl -s -o NUL -w "%{http_code} %{content_type}\n" http://127.0.0.1:18080/remote    # 200 text/html
```
Expected 全部 200；前端 HTML 含 `id="app"`；浏览器打开首页不报错。停止进程并删除 `data-smoke`。

- [ ] **Step 3: 真实歌曲管线验证（联网时）** — `cd server && npx tsx scripts/try-song.ts 7303235 0`；Expected 输出 HLS 文件列表（`video.m3u8`、`audio_original.m3u8`、`audio_accompany.m3u8`、`done`、`meta.json`）。若歌源 403/超时，记录现象到 README 常见问题，不阻塞。

- [ ] **Step 4: 手工检查（浏览器）** — 起服务后（库就绪后）逐项执行并把结果写进最终报告：
  - [ ] Windows Chrome/Edge：`/` 空闲页 → 搜索歌名/歌手 → 点歌 → 视频播放 → 切原伴唱（双音轨）→ 暂停/继续/重唱/切歌/拖动/音量/全屏 → 播完自动下一首 → 队列空回空闲态。
  - [ ] 手机尺寸（或同网 Android/iPhone 浏览器）：`/remote` 三 tab、点歌、置顶/删除、遥控、音量/原伴唱与播放端同步；播放端二维码可用。
  - [ ] 重启服务进程：队列/原伴唱/音量恢复、`playing=false`（不自动播放）；重唱/继续可复用缓存秒开。
  - [ ] 曲库：有旧库时更新中搜索仍可用（如能观察到）。
- [ ] **Step 5: 交接手工步骤（本机缺环境的一律列清）**：
  1. Docker：在有 Docker 的 NAS/小主机（amd64 或 arm64）上 `docker compose up -d --build` → `curl http://<主机>:8080/api/v1/health` → 浏览器打开 `<主机>:8080` → 等曲库同步 → 播放/扫码。检查 `docker compose logs` 无崩溃、数据卷持久化（重建容器后队列在）。
  2. 多架构：`docker buildx build --platform linux/amd64,linux/arm64 -t maidong-ktv-web:latest .`（或分别在各架构机器上 compose 构建）。
  3. iOS Safari：打开 `http://<主机>:8080/` 点歌播放 → 切原伴唱（验证原生 HLS 回退：重载后位置保持）→ 锁屏/切后台再回来；打开 `/remote` 遥控另一台播放端。
  4. ARM 性能：在目标机播放一首歌，记录从点歌到出声的耗时与 CPU 占用（`docker stats`）。
- [ ] **Step 6: Commit（如 README 有更新）** — `git add -A && git commit -m "docs: verification notes and hand-off checklist"`。

---

## Self-review 记录（写完核对）

- 覆盖：§6.6 前端 → Task 1–6；§7 Docker + README → Task 7；§9 验收与交接 → Task 8。Plan 1 覆盖 §6.1–§6.5 服务端。
- Review Focus 五项：1/2/5 在 Task 1 测试；3 在 Task 2 测试；4 在 Task 3 测试；Task 4/5 手工清单覆盖交互。
- 与服务端契约：`seekSeq` 为远端 seek 同步的必要字段（Plan 1 Task 11 已加入 `RoomSnapshot`、`seekSeq` 递增逻辑与测试）；`hasAccompany`、`streamUrl`、`phase`、`library` 字段名两端一致。
