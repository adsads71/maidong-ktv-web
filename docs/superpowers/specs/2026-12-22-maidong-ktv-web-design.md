# 麦动 KTV 网页版（Docker 部署）设计

- 日期：2026-12-22
- 状态：待确认（brainstorming 产出）
- 上游参照：`F:\OpenCode\maidong-ktv`（github.com/ktv668899/maidong-ktv 的只读克隆）

## 1. 意图与背景

上游「麦动 KTV」是 Android TV 原生点歌应用（Kotlin + IJKPlayer + 本地 SQLite 曲库），手机点歌台是电视 App 内置的局域网网页。用户想要同一套能力的**网页版 + Docker 部署**：

> **部署完成后，在任意设备（Android 手机、iPhone/iPad、Windows/Mac 电脑、电视浏览器）打开网页就能看 MV、跟着唱，不需要麦克风，不需要安装 App。**

上游协议禁止商用，衍生版本必须免费、开源、保留原协议与作者信息。

## 2. 目标（v1）

1. `docker compose up -d`（或 `docker run`）启动单容器后，浏览器访问 `http://<主机>:8080` 即可使用；支持 `linux/amd64` 与 `linux/arm64`。
2. **打开首页即播放端**：搜歌 → 点歌 → 播放 MV（H.264 视频 + AAC 音频的 HLS）→ 原唱/伴唱切换 → 暂停/继续、重唱、切歌、拖动进度、音量、全屏 → 播完自动下一首。
3. 手机打开 `/remote` 为点歌台（沿用现有手机点歌台的信息架构与视觉风格）：搜索（歌曲/歌手）、热门排行、点歌、队列管理（置顶/删除）、遥控（暂停/继续/切歌/重唱）、原唱/伴唱、音量；与播放端通过 WebSocket 实时同步。
4. **曲库**：首次启动自动从官方 Muse 同步 `muse.db`（约 430MB gz → 约 1GB）；30 天 TTL，过期后台检查更新；支持手动「更新曲库」；同步期间页面显示进度。
5. **取址**：服务端移植上游 `ktv_api.js`（Node 桥接 RSA/HTTP），保留多源排序与固定设备身份（对齐当前上游，见 §6.2）；取不到地址时给明确错误。
6. **流媒体**：服务端按需下载 → 流式解密（Thunder/HHC 加密 TS）→ ffmpeg 转封装为 HLS 并落盘缓存；首批分片就绪即可播（边下边唱），完整转完后可任意拖动；重唱/重播走缓存秒开。
7. **房间状态**（队列、当前歌曲、原伴唱、音量、位置）由服务端权威维护并持久化；容器重启后恢复队列。
8. **无麦克风**：不采集音频输入、不录音、不评分。

## 3. 非目标（v1 不做）

- 不做 iOS / Windows / Android 原生 App，不发 APK；网页即全部客户端。
- 不做麦克风输入、录音、修音、评分、弹幕/互动。
- 不做账号、登录、公网部署、多房间/多租户；实例运行在可信局域网、单房间。
- 不做均衡器（上游用系统 AudioEffects，浏览器 WebAudio 效果与兼容性差异大，且非需求）——后续可选。
- 不做公放随机续播、收藏/常唱/分类等上层歌单入口（v1 聚焦搜索、热门、队列、播放）。
- 不做用户上传本地歌曲或离线本地曲库管理（服务器缓存只保存在线歌曲的 HLS）。
- 不做远程日志、应用更新检查、Android 专属功能（麦克风占用、APK 更新）。

## 4. 设计者决定（默认采用，可在评审时推翻）

| # | 决定 | 理由 |
|---|---|---|
| D1 | 新建独立仓库 `maidong-ktv-web`（目录 `F:\OpenCode\maidong-ktv-web`），不改上游 Android 仓库 | 技术栈与交付形态完全不同；上游作为只读参照 |
| D2 | 后端 Node.js 22 + TypeScript（Fastify + ws + better-sqlite3）；前端 Vite + TypeScript + Preact + hls.js；npm workspaces 单仓 | 可直接在 Node 里运行上游 `ktv_api.js`；同一语言栈 |
| D3 | 单容器、单端口 8080，HTTP + WebSocket + HLS 同源；数据目录 `/data` | 部署最简单，无跨域 |
| D4 | 单房间、服务端权威状态；`/` 是播放端，`/remote` 是遥控端；任何客户端都能下指令，播放端跟随状态 | 与原产品「大屏 + 手机」一致，也支持单设备直接用 |
| D5 | 默认原唱（`original`）、音量 85，与上游默认一致 | 保持行为熟悉 |
| D6 | 原伴唱统一成 HLS 的两条音频 rendition（原唱/伴唱），由服务端按源自动生成 | 浏览器可切换且跨端一致 |
| D7 | 无认证；仅允许同源写请求；不主动暴露公网 | 家用局域网产品 |
| D8 | 缓存上限默认 5GB（`KTV_CACHE_MAX_GB`），LRU 淘汰 | 防 NAS/小主机磁盘被占满 |
| D9 | 前端不依赖任何外网资源（字体/图标/CDN 全部本地打包） | 局域网/离线环境可用 |
| D10 | 房间状态存独立 `state.db`；曲库 `muse.db` 只读打开 | 曲库更新替换不影响状态 |
| D11 | 取址参数沿用上游 `resolution=720, h265=false`；源返回什么清晰度就播什么 | 与上游一致（实测返回 480p，见 §5） |
| D12 | 音频转 AAC 192k；视频 `-c:v copy` 不重编码 | 浏览器只能解 AAC/MP3；重编码视频太吃 CPU |
| D13 | v1 只支持同源局域网 HTTP；曲库同步/取址失败时在 UI 给出原因与重试按钮 | 便于排障，不静默失败 |
| D14 | 曲库更新不阻塞使用：有旧库时 `library.ready` 始终为 true、搜索走旧库，更新完成原子替换；只有首次无库才 `ready=false`/503。`force:true` 表示版本相同也重下 | 430MB 下载/解压期间不能把可用服务停掉（builder check 澄清） |
| D15 | 取址结果不做广告/白名单/demo 二次过滤（跟随当前上游，其已按需求移除）；由下载后的解密 + ffprobe/ffmpeg 校验兜底 | 上游 `AGENTS.md` 的过滤规则已过时；强加过滤可能误杀合法 URL（builder check 澄清） |
| D16 | 取址设备身份固定：`sn="2d7bb4a7d7f8"`、`mac` 首启生成后持久化复用、`maxDeviceRetries: 0` 且覆盖 `regenerateDevice` 钉住身份 | 当前上游做法；源按「出口 IP + device」识别，换设备会被风控（builder check 澄清） |
| D17 | v1 不发布预构建镜像、不接 CI；仓库自带 Dockerfile + compose（`build: .`）在用户 Docker 主机本地构建；Docker/ARM/iOS 验收作为手工交付步骤 | 本机无 Docker/无 iOS/无 ARM 环境，也不引入镜像仓库凭据（builder check 澄清） |

## 5. 已验证事实（2026-12-22 本机 spike）

- 用 Node 24 加载上游 `ktv_api.js`，注入 `android` 桥（`rsaEncryptPkcs1` 用 `crypto.publicEncrypt` PKCS1；`httpGet/httpPost` 用同步 HTTP 请求），设 `VER='2.0'`、`VN='4.1.3.03281430'` 后，`getSongUrl('7303235','720',false)` 正常返回 URL（约 3.8s，源 `http://zk.ktv1.top:6677`）。
- 取到 URL 形如 `http://txog.ktvsky.com/.../480p/7303235.ts?token=...&t=...`，大小 51,152,680 字节，`content-type: video/MP2T`，响应带 `access-control-allow-origin: *`（跨域不是主要障碍，但代理仍必要）。
- 该文件是 **THUNDERCRYP3 加密**：首字节 0x7d；偏移 500 处签名 `THUNDERCRYP3`；`header[53] & 0x0f = 5` 选第 6 把 key；segment=8KB、mode=0、interval=64、firstEncryptedSegment=3；AES-256-ECB。按 `TsDecryptor.kt` 移植到 Node 流式解密后是合法 TS（0x47 同步字节全部正确）。
- 解密后 `ffprobe`：**H.264 High 720×480@30 视频 + 两条 MP2 44.1kHz 立体声音轨**（index 1、2，对应原唱/伴唱双音轨）。
- 结论：**浏览器无法直接播**（加密容器 + MP2 音频 + 裸 TS），必须服务端解密 + 转封装 + 音频转 AAC + 拆两条音频轨；视频可 `-c:v copy`。
- 环境：本机有 Node v24.14.0、ffmpeg/ffprobe 9.0.1；**本机未安装 Docker**（容器构建验证待有 Docker 的机器/CI）。
- 待验证：请求 `resolution=720` 返回路径为 `480p`，清晰度是否可提升未验证（不阻塞 v1）。
- 用户确认（2026-12-25）：Docker 部署目标为 NAS 或小主机（x86 与 ARM 都可能在用 → 镜像按 amd64/arm64 双架构提供并在两种目标上验收）；用户「开工」批准本设计。iOS Safari 真机验收未确认有设备，按手工交接步骤处理。

## 6. 总体架构

```
浏览器（任意设备）
  ├─ 播放端 `/`      ── <video> + hls.js / Safari 原生 HLS
  └─ 遥控端 `/remote` ── 点歌 / 队列 / 遥控
            │ REST /api/v1/* + WebSocket /ws + HLS /hls/*
┌───────────▼──────────────────────────────────────────────┐
│ 容器 maidong-ktv（Node 22 + ffmpeg）                       │
│  静态前端 / REST API / WS 广播                             │
│  RoomState（内存 + state.db 持久化）：队列、当前、音量、原伴唱 │
│  Library：muse.db（只读查询，worker 线程）+ MuseSync        │
│  SongResolver：ktv_api.js + android 桥 + 广告过滤           │
│  StreamPipeline：取址 → 下载 → 流式解密 → 首段 ffprobe      │
│                   → ffmpeg(HLS：视频 copy + 双 AAC 音轨)    │
│                   → /data/cache/songs/<musicno>/           │
└──────────────────────────────────────────────────────────┘
外部：Muse 曲库服务（mconn.cherryonline.cn）、歌曲源（zk.ktv1.top）、CDN（*.ktvsky.com 等）
```

`/data` 布局：
- `/data/muse.db`、`db_version.txt`、`db_sync_at.txt`（曲库）
- `/data/state.db`（队列、当前歌曲、原伴唱、音量等房间状态）
- `/data/device.json`（取址用随机设备标识 mac/sn，首次生成后固定）
- `/data/cache/songs/<musicno>/`（HLS 缓存）
- `/data/tmp/`（同步临时文件、探测缓冲）

### 6.1 曲库

- 移植 `MuseDbSync.kt`：login（RSA PKCS1 + 固定 device_id `s00e04b021b2d`）→ 取 `muse-portal-connector` cookie → `sqlite/sync`（`music_file_type=214`，`last_sync_at=0`）→ 取 `files[0].url/md5/date` → 下载 `.gz.download`（UA `MaidongKTV/1.2`）→ md5 校验 → 流式 gunzip 到 `.download` → 原子替换 `muse.db` → 写 `db_version.txt`、`db_sync_at.txt`。失败清理临时文件并保留旧库。
- 启动流程：无库 → 自动同步（进度经 WS 推送）；有库且未过 30 天 → 直接可用；过期 → 后台 `fetchVersion()` 比较，服务器更新才下载。同一时刻只跑一个同步任务。
- **可用性语义**：`library.ready=true` 表示当前存在可用的 `muse.db`（有旧库就一直是 true）。只有「首次无库且同步未完成」时 `ready=false`，此时搜索接口返回 503、UI 显示初始化进度。已有旧库时的更新（TTL 到期或手动）**不阻塞搜索**：UI 只显示非阻塞的「正在更新曲库…x%」指示，查询 worker 继续用旧库；下载/校验/解压完成后原子替换文件 → worker 关闭旧句柄、重开新库、清空搜索缓存；失败则保留旧库并记录错误信息。
- **手动同步**：`POST /api/v1/library/sync` 绕过 TTL 检查服务器版本，有更新才下载；带 `{force:true}` 则无论版本是否相同都重新下载安装。TTL 起点（`db_sync_at.txt`）在安装成功或确认「已是最新」时刷新。
- 查询：只读打开 `muse.db`，把上游 `MuseDatabase.kt` 的搜索 SQL 移植为 TS：
  - 歌曲搜索 `searchSongs` / `searchSongCount`（中文 LIKE、拼音 `name_cap/name_full GLOB` 前缀、`rec_score` 排序等）；
  - 歌手搜索 `searchSongsBySingerKeyword` / `searchSingers`（与上游 `/api/v1/songs?type=singer` 行为一致，返回歌曲列表）；
  - 热门 `hotSongs(offset, limit)`；
  - 字段：id、title、singer、language、category、filename（推 musicno）、accomp、hot_score 等。**musicno = filename 去扩展名，否则 id**（上游 `Song.getDownloadUrl()` 规则）。
- 查询在专用 `worker_threads` 线程执行（better-sqlite3 同步 API；冷查询可达 1~15s，不能阻塞 HTTP/WS/流媒体事件循环）。
- 搜索缓存：进程内 LRU（60s TTL，key=`type|q|page|pageSize`），曲库替换后清空；分页默认 20，最大 50。
- 状态接口的 `library` 字段：`{ready, syncing, progress, message, error}`；前端据此展示初始化遮罩（仅首次无库）或非阻塞更新提示。

### 6.2 取址（SongResolver）

- 上游 `app/src/main/assets/mobile/ktv_api.js` **原样复制**到 `server/src/songapi/ktv_api.js`（保留 `KTV_BRIDGE_API` 标记；不接上游 Gitea 热更新）。
- 加载前设 `globalThis.window = globalThis` 并注入 `android`：
  - `rsaEncryptPkcs1(pubB64, plaintext)`：`crypto.publicEncrypt`（PKCS1 padding）→ base64；
  - `httpGet(url, headersJson, timeoutMs)` / `httpPost(url, body, headersJson, timeoutMs)`：Node HTTP(S)，**只发上游一致的极简请求头**（`Accept: */*` 等，Node 自动带 Host；不发多余 UA），超时 8s，同步返回 `{"status","body"}` 字符串（上游 JS 用同步桥约定；实现可用子进程/Worker+Atomics 或把 httpGet/httpPost 改为返回 Promise 后微调 JS——计划阶段定，保持签名/参数语义不变）；
  - `reportSongResult(...)`：写服务端日志。
- 配置覆盖：`CONFIG.VER='2.0'`、`CONFIG.VN='4.1.3.03281430'`（对齐上游 `KtvJsBridge.kt:265-267` 注入）。
- **设备身份固定（对齐当前上游 `KtvJsBridge.kt:50-54, 263-275`）**：歌曲源按「出口 IP + device」识别，随机/变化的 device 会被风控判异常。`sn` 固定为 `"2d7bb4a7d7f8"`（与上游 `DEVICE_SN` 一致）；`mac` 为首启生成的 12 位小写十六进制，存入 `/data/device.json` 长期复用（容器内网卡 MAC 不稳定，不直接取网卡地址；spike 用 12 位十六进制已成功取址）。`new KtvApi({mac, sn, maxDeviceRetries: 0, debug: true})`，并像上游一样覆盖 `regenerateDevice` 把 mac/sn 钉回配置值（设备身份永不轮换）。
- **不做二次地址过滤（对齐当前上游）**：上游已按需求移除广告/白名单/demo 校验（`KtvJsBridge.kt:302-305`、`SongUrlResolver.kt:205`、`SongOkDownloadManager.kt:78,187`；`AdVideoFilter.kt` 与 JS `isDemoUrl` 已删除，`AGENTS.md` 中相关条目为历史状态）。网页版直接采用 `getSongUrl` 返回的 URL（仅要求 `http(s)`），下载后由 解密 → ffprobe → ffmpeg 校验兜底：拿到的不是有效 TS/没有可播流 → 任务失败、清理缓存并给出错误，不落盘复用。
- 调用 `getSongUrl(musicno, '720', false)`；JS 内部保留多源 `sourceOrder` 沉底、同 token 的 `do.php` 短退避重试一次；全部失败返回 null → 状态转 `error`，用户可重试。取址结果不长期缓存（URL 带 `t` 过期时间）；同一首歌已有进行中的流任务时直接复用。

### 6.3 流媒体管线（StreamPipeline）

1. **创建任务**：当前歌曲变化 / 重唱时调用 `prepare(musicno, accomp)`。
   - 缓存目录已有 `done` 标记 → 直接返回 `streamUrl`（秒开）。
   - 同一首歌已有进行中任务 → 复用。
   - 新歌开始 → 取消旧的进行中任务（终止 ffmpeg、删除半成品目录）。
2. **取址**（§6.2），校验通过后得到 CDN URL。
3. **下载 + 流式解密**：下载流读前 512 字节判断：偏移 500 处为 `THUNDERCRYP3`/`HHCMUSECRYP1/2` 或首字节非 0x47 即按加密处理（签名不识别 → 报错）；否则按明文 TS 透传。按 `TsDecryptor.kt` 分段 AES-256-ECB 解密、丢弃 512 字节头，输出标准 TS 字节流（内存只保留小缓冲）。
4. **探测**：缓冲解密后的前约 2MB（流更短则全读）写入 `tmp/probe.ts`，`ffprobe -show_streams -of json` 获取各轨 codec/声道；探测失败补读更多数据重试一次。
5. **生成 ffmpeg 任务**（纯函数 `ffmpegPlan.ts` 根据探测结果 + DB `accomp` 产出参数）：
   - 视频：`-map 0:v:0 -c:v copy`。若视频非 H.264（样本未出现）→ 报不兼容错误并记录（或后续加转码）。
   - 音频布局：
     - **≥2 条音轨** → 音轨 0 = 原唱，音轨 1 = 伴唱（与上游 `KtvVideoView.selectAudioTrack` 一致），多余轨忽略。
     - **1 条音轨且 `accomp ∈ {1,2}`** → 用 `pan` 滤镜拆两条立体声：`accomp=1` 右=原唱、左=伴唱；`accomp=2` 左=原唱、右=伴唱（对齐上游 `MainActivity.applyChannelByAccomp`）；单声道源降级为单音轨。
     - **1 条音轨且 `accomp=0`** → 单音轨（前端隐藏/禁用原伴唱切换）。
   - 音频统一 `-c:a aac -b:a 192k -ar 44100 -ac 2`。
   - 输出 HLS：`-f hls -hls_time 4 -hls_playlist_type event -hls_list_size 0`，视频变体 + 两条音频 rendition（`stream_v.m3u8`、`audio_original.m3u8`、`audio_accompany.m3u8`、分段 `*.ts`）写入缓存目录。输入 = 探测缓冲 + 后续解密流经 `stdin`（`-f mpegts -i pipe:0`）。ffmpeg 退出码 0 → 写 `done`；失败 → 清理目录并报错。
6. **主播放列表**由服务端动态生成 `master.m3u8`（不采用 ffmpeg 的 master）：一条 `EXT-X-MEDIA:TYPE=AUDIO`（`原唱`/`伴唱`，带 `DEFAULT`/`AUTOSELECT`）+ 视频 `EXT-X-STREAM-INF`（带 `AUDIO=` 组）；`?vocal=original|accompany` 决定默认音轨（Safari 原生 HLS 回退用，见 §6.6）。转码中按 EVENT 语义可播。
7. **服务**：`GET /hls/:musicno/:file` 只读静态服务（防目录穿越），分段长缓存、播放列表 `no-cache`；无任务/无文件 404。
8. **缓存管理**：完成的任务记录 `lastAccessAt`；总大小超上限按 LRU 删除完整目录（跳过当前任务）；启动时清理无 `done` 的半成品与 `tmp/`。
9. **边下边唱**：写出 3~4 个分片（约 12~16 秒）且主列表就绪 → 状态 `phase='ready'`，播放端开播；后续通常比播放快，很快转完。单曲约 50MB，5GB 约存 90~100 首。

### 6.4 房间状态机（RoomState）

状态结构（`GET /api/v1/state` 与 WS 推送共用）：

```jsonc
{
  "ok": true, "stateVersion": 12, "epoch": 3, "seekSeq": 0,
  "current": { /* SongJson */ } | null,
  "next": { /* SongJson */ } | null,
  "queue": [ /* SongJson[]，queue[0] 为当前 */ ],
  "queueSize": 0,
  "playing": true,
  "phase": "idle" | "preparing" | "ready" | "error",
  "error": null,
  "positionSec": 0, "durationSec": 0,
  "streamUrl": "/hls/7303235/master.m3u8" | null,
  "hasAccompany": true,            // 当前流是否提供两条音轨（决定前端是否显示原唱/伴唱切换）
  "vocalMode": "original" | "accompany",
  "musicVolume": 85,
  "library": { "ready": true, "syncing": false, "progress": 100, "message": "" }
}
```

- `SongJson` 对齐上游 `songJson()`：`id/title/singer/category/language/favorite/playCount/hasOriginal/hasAccompany/hasLyric`，另带 `musicno`、`accomp`（`favorite/playCount/hasOriginal/hasAccompany/hasLyric` 为兼容字段，v1 分别固定为 `false/0/false/false/false`；前端原伴唱切换看 `state.hasAccompany`，它来自流探测结果，在 `phase=ready` 时确定）。
- 取址桥实现细节（计划阶段定）：`ktv_api.js` 拷贝后做最小补丁，使 `android.httpGet/httpPost` 可以返回 Promise（Node 端用异步 `http/https` 实现，请求头与上游一致），其余逻辑（签名、多源、换设备重试）不动。
- 队列语义（对齐上游 `MainActivity.advancePlayback` 的四条出口，但 v1 去掉公放随机）：
  - `queue[0]` 是当前歌曲，保留在队列里；`next = queue[1]`。
  - **点歌** `POST /api/v1/queue {songId}`：已在队列 → 409 `ALREADY_QUEUED`；队列为空（空闲）→ 新歌成为 current 并开始准备/播放（`phase=preparing`）；否则追加队尾。
  - **置顶** `PATCH /api/v1/queue/:id`：移到队列第 2 位（当前歌之后）；当前歌不可操作 → 409 `CURRENT_SONG`。
  - **删除** `DELETE /api/v1/queue/:id`：从队列移除；当前歌不可删 → 409 `CURRENT_SONG`。
  - **切歌** `next`：移除当前歌，播新的队首（准备流、`phase=preparing`）；队列空 → `idle`（停流、清 current）。
  - **自然播完**（播放端上报 `ended`）：同切歌；队列空 → `idle`。
  - **重唱** `replay`：同曲 `epoch+1`、位置归 0，播放端从 0 重播（复用缓存流）。
  - **暂停/继续** `pause` / `resume`：更新 `playing` 意图（无 current → 400）。
  - **seek**：`POST /api/v1/player/actions {action:'seek', position}` → 更新 `positionSec` 并广播；播放端执行 seek。`seekSeq` 仅在 seek 动作时 +1（播放端据此区分远端 seek 与自身 progress 上报，不把 progress 回写播放器）。
  - **音频** `PATCH /api/v1/player/audio {vocalMode?, musicVolume?}`（0..100）；没有麦克风字段。
  - 所有变更持久化（防抖写 `state.db`）并 `stateVersion++`，WS 广播完整 state。
- 与播放端的契约：
  - 播放端（`/`）是真正出声/出画面的页面；监听 WS state：`epoch` 变化 → 载入新 `streamUrl`；仅 `playing`/`vocalMode`/`musicVolume` 变化 → 调 `video.play()/pause()`、切换 audioTrack、设音量。
  - 播放端每秒上报 `POST /api/v1/player/progress {epoch, positionSec, durationSec}`；播完上报 `POST /api/v1/player/ended {epoch}`；服务端校验 `epoch`，旧歌的迟到事件忽略。
  - 非播放端（`/remote`）只下指令与展示，不上报 progress/ended。
  - **自动播放限制**：浏览器要求用户手势后才允许有声播放 → 播放端首次需点击「开始播放」解锁；之后自动续歌可自动播。无 current 显示空闲页；`phase=preparing` 显示加载态（正在准备歌曲…）；`phase=error` 显示原因 + 重试/切歌。
  - 多个播放端同时打开：都跟随同一状态（可能双声；README 提示只开一个播放端，不做互斥）。
  - 刷新/新开播放端：state 有 current 且 playing → 载入 `streamUrl`，从 `positionSec` 附近接入（若仍转码且位置超出可寻址范围，则从头）。
- 服务端启动：读 `state.db` 恢复 queue/current/vocalMode/musicVolume；`playing=false`；若有 current：缓存完整 → `phase=ready`，否则 `phase=preparing` 重新起流；`positionSec=0`。

### 6.5 HTTP API 与 WebSocket

同源 JSON；成功 `{ok:true,...}`，失败 HTTP 4xx + `{ok:false, code, error}`（对齐上游 `remoteOk/remoteError`）。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/state` | 完整房间状态（同 WS state 消息） |
| GET | `/api/v1/songs?q=&type=song\|singer&page=1&pageSize=20` | 搜索（结构对齐上游 `remoteSearchJson`：`items, total, page, pageSize, hasMore`） |
| GET | `/api/v1/hot?page=1&pageSize=20` | 热门排行（对齐 `remoteHotJson`） |
| GET | `/api/v1/queue` | 队列（对齐 `remoteQueueJson`） |
| POST | `/api/v1/queue` `{songId}` | 点歌 |
| PATCH | `/api/v1/queue/:id` | 置顶（移到当前歌之后） |
| DELETE | `/api/v1/queue/:id` | 删除 |
| POST | `/api/v1/player/actions` `{action:'pause'\|'resume'\|'next'\|'replay'\|'seek', position?}` | 播放控制（上游动作 + seek） |
| PATCH | `/api/v1/player/audio` `{vocalMode?, musicVolume?}` | 原伴唱 / 音量 |
| POST | `/api/v1/player/progress` `{epoch, positionSec, durationSec}` | 播放端上报进度 |
| POST | `/api/v1/player/ended` `{epoch}` | 播放端上报播完 |
| POST | `/api/v1/library/sync` | 手动触发曲库同步（可带 `{force:true}` 立即检查） |
| GET | `/api/v1/library/status` | 曲库状态/进度 |
| GET | `/api/v1/health` | 健康检查（Docker healthcheck） |
| GET | `/hls/:musicno/:file` | HLS 播放列表/分片（master 动态生成） |
| GET | `/ws` | WebSocket：连接即发 `{type:'state', state}`；变化广播；30s ping/pong |
| GET | `/` `/remote` | SPA 页面与静态资源 |

- 路径与语义尽量保留上游手机页 `/api/v1/*` 的约定，`web/src/remote` 可以对照上游 `app/src/main/assets/mobile/app.js` 移植；去掉 `micVolume` 与均衡器接口。
- songId 查找：搜索结果缓存（LRU，TTL 同上游 60s）→ 曲库查询兜底；不存在 404 `SONG_NOT_FOUND`；已过期 404。
- 仅接受同源请求（校验 `Origin`/`Sec-Fetch-Site` 或自定义头），不返回 CORS 允许头。

### 6.6 前端（Vite + TypeScript + Preact）

- 路由：`/` 播放端（大屏优先、响应式，手机也能直接开）、`/remote` 遥控端（手机优先）。共享状态层：启动连 `/ws`，断线指数退避重连，期间显示「连接中断，正在重新连接…」；写操作走 REST，以 WS 推送为准更新 UI。
- **播放端 `/`**：
  - 空闲/加载/错误态：品牌头部；搜索框 + 结果列表；热门列表；队列；扫码点歌二维码（指向 `/remote`）；当前/下一首；曲库同步中显示进度条（「正在初始化曲库 x%」）。
  - 播放态：`<video>` 铺满画布（保持 16:9 画布并填满，参照上游 `KtvSurfaceView` 的 scale 行为）；控制浮层：播放/暂停、重唱、切歌、进度条+时间、原唱/伴唱分段按钮、音量滑杆、全屏、队列/搜索抽屉；3 秒无操作自动隐藏，点按/移动鼠标唤出。
  - 播放实现：`hls.js`（Chrome/Edge/Firefox/Android/Safari 桌面 MSE 路径）；iOS Safari 无 MSE 时用原生 HLS（`video.src = streamUrl + '?vocal=...'`）。原伴唱切换：hls.js 用 `hls.audioTracks` 选择 `original`/`accompany`；不能就地切换（原生 HLS）时以当前 `currentTime` 为目标重载另一默认音轨的 master URL 并 seek 恢复。
  - 进度上报节流 1s；`ended` 上报；换歌逻辑见 §6.4；音量 = `video.volume = musicVolume/100`（iOS 上 `volume` 只读，由系统控制）。
  - 字幕来自视频烧录（同上游），不做外挂歌词。
  - 手机直接打开 `/`：竖屏视频在上、其余区块在下的单列布局，不丢功能。
  - 全程不请求麦克风权限，不引入录音 API。
- **遥控端 `/remote`**：以 `app/src/main/assets/mobile/{index.html,app.css,app.js}` 为蓝本用 Preact 重写：
  - 遥控页：当前/下一首、重唱/暂停/切歌、原唱/伴唱、音乐音量；
  - 点歌页：歌曲/歌手搜索（AbortController 防抢跑、同关键词不重复请求）、热歌排行分页、点歌；
  - 已点页：置顶/删除；
  - 视觉延续紫色 Aurora / 玻璃卡片风格；删除麦克风音量与均衡器卡片；用 WS 取代 1s 轮询。
- 二维码：前端本地生成（`qrcode` 包），内容为 `${location.origin}/remote`；用非局域网地址（如 localhost）打开播放端时提示改用局域网 IP。
- 样式：自写 CSS；不引外部字体/图标/CDN。

## 7. Docker 与部署

- `Dockerfile` 多阶段：
  - build：`node:22-bookworm-slim`，`npm ci` → 构建前端（vite）与后端（tsc）。
  - runtime：`node:22-bookworm-slim` + `apt-get install -y ffmpeg`；仅生产依赖（better-sqlite3 用 glibc prebuilt）；复制 dist、前端静态资源、`ktv_api.js`；`EXPOSE 8080`；`VOLUME /data`；非 root `node`（uid 1000）；`HEALTHCHECK` 调 `/api/v1/health`；`CMD ["node","server/dist/index.js"]`。
  - 目标平台：`linux/amd64`、`linux/arm64`（`docker buildx build --platform linux/amd64,linux/arm64`）；构建步骤不依赖具体架构。
- `docker-compose.yml`：`build: .`（本地构建，D17），镜像名 `maidong-ktv-web:latest`：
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
  启动：`docker compose up -d --build`。多架构构建命令（`docker buildx build --platform linux/amd64,linux/arm64 -t <tag> .`）写进 README，v1 不发布预构建镜像。
- 环境变量：`PORT`(8080)、`DATA_DIR`(/data)、`KTV_CACHE_MAX_GB`(5)、`TZ`(Asia/Shanghai)、`KTV_LIBRARY_SYNC_TTL_DAYS`(30)。
- README：一键部署步骤、首次启动等曲库、访问地址与手机扫码、数据卷/备份、常见问题（取址失败/歌源风控、曲库同步失败、无法自动播放、缓存清理、换 IP）、许可声明。
- 本机无 Docker：Dockerfile/compose 在有 Docker 的机器（用户 NAS/主机）验证；本机用 Node + ffmpeg 直接跑同一套代码做功能验证。

## 8. 代码结构（新仓 `maidong-ktv-web`）

```
maidong-ktv-web/
├─ LICENSE / README.md
├─ Dockerfile / docker-compose.yml / .dockerignore
├─ package.json                 # npm workspaces: server, web
├─ server/
│  ├─ package.json / tsconfig.json
│  ├─ src/
│  │  ├─ index.ts               # 启动：HTTP + WS + 静态 + 初始化（曲库/状态恢复）
│  │  ├─ config.ts
│  │  ├─ api/                   # 路由：state/songs/hot/queue/player/library/health
│  │  ├─ ws.ts
│  │  ├─ room/state.ts          # RoomState 状态机 + state.db 持久化
│  │  ├─ library/sync.ts        # MuseDbSync 移植
│  │  ├─ library/worker.ts      # 查询 worker 线程
│  │  ├─ library/queries.ts     # 搜索 SQL 移植
│  │  ├─ library/searchCache.ts
│  │  ├─ songapi/ktv_api.js     # 上游原样拷贝
│  │  ├─ songapi/bridge.ts      # android 桥 + 配置覆盖
│  │  ├─ songapi/resolver.ts    # 取址服务（设备标识/调用）
│  │  ├─ stream/decryptor.ts    # TsDecryptor 流式移植
│  │  ├─ stream/probe.ts
│  │  ├─ stream/ffmpegPlan.ts   # 音轨布局决策（纯函数）
│  │  ├─ stream/pipeline.ts     # 下载→解密→探测→ffmpeg→HLS 任务
│  │  ├─ stream/master.ts       # 动态 master.m3u8
│  │  └─ stream/cache.ts        # LRU/启动清理
│  └─ test/                     # vitest
├─ web/
│  ├─ package.json / tsconfig.json / vite.config.ts / index.html
│  └─ src/
│     ├─ main.tsx               # 路由 `/` 与 `/remote`
│     ├─ state/store.ts         # WS + REST 客户端
│     ├─ player/                # PlayerPage、usePlayer、hls 接入、audioTracks
│     ├─ remote/                # RemotePage（遥控/点歌/已点）
│     ├─ components/            # 卡片/列表/滑杆/二维码等
│     └─ styles/
└─ docs/superpowers/specs/2026-12-22-maidong-ktv-web-design.md
```

## 9. 测试与验收

- 单测（vitest）：
  - `decryptor`：合成加密 TS（构造 512 头 + 按三种签名/不同 keyIndex/interval 参数加密）→ 解密逐字节等于明文；明文 TS 透传；未知签名报错。
  - `ffmpegPlan`：双音轨 → 原唱/伴唱；`accomp=1/2` 单轨 → pan 拆分方向正确；`accomp=0` → 单轨；单声道降级；非 H.264 报错。
  - `room/state`：点歌/置顶/删除/切歌/播完/重唱/暂停/seek/epoch 校验/409 场景/持久化恢复。
  - `library/queries`：用小型合成 muse 架构 SQLite fixture 验证搜索（中文/拼音/歌手/热门）、musicno 推导、分页。
  - `library/sync`：无库时 ready=false；有旧库更新期间 ready 保持 true 且查询仍可用；成功后原子替换对新查询可见；失败保留旧库；`force:true` 与普通手动同步的差异（用本地 HTTP mock 代替真实 Muse 服务）。
  - `resolver`：RSA 桥、`VER/VN` 覆盖、同步 HTTP 桥返回结构、固定设备身份（`sn` 固定、`mac` 持久化、`maxDeviceRetries: 0`、`regenerateDevice` 钉定）；真实源取址只做手工集成测试。
- 手工/集成验收（本机真实源）：
  - 真实 musicno（如 7303235）→ 取址 → 下载 → 解密 → ffmpeg 出 HLS → ffprobe 校验（H.264 + 2 条 AAC）→ 浏览器打开 `/` 播放、切原伴唱、切歌、拖动、重唱；`/remote` 同步操作。
  - 首次启动真实拉取 Muse 曲库到 `/data/muse.db`，搜索中文/拼音/歌手、热门分页（记录冷/热耗时）。
  - 重启进程：队列/音量/原伴唱恢复；缓存命中秒开。
  - 浏览器：至少 Windows Chrome/Edge 与 iOS Safari（真机或模拟器）；Android Chrome 如条件允许。
- Docker（手工交付）：在用户有 Docker 的机器验证 `docker compose up -d --build`、`/api/v1/health`、数据卷挂载、首启同步；若目标是 ARM 主机则验证 arm64 镜像。Docker/ARM 性能/iOS 真机 Safari 这三项本机无法完成，验收清单中标注为「交接手工步骤」并写清操作步骤与预期结果。
- v1 完成定义：全新机器 `docker compose up -d` → 打开网页等曲库就绪 → 手机/电脑浏览器能搜歌、点歌、看 MV、切原伴唱、手机遥控大屏，全流程无报错；容器重启状态保留。

## 10. 风险与未决问题

1. **歌源风控/试用窗口**：取址受出口 IP 与设备身份影响；设备身份固定（§6.2），失败时页面给出明确原因与重试；服务端日志定位。CDN URL 带过期时间，只缓存处理后的 HLS。上游已移除广告地址过滤：若源返回广告/错号/无效流，由下载后的解密 + 探测 + ffmpeg 校验拦下并报错（不会把错误内容缓存成歌曲）。
2. **Muse 曲库接口变更**；Node 自带根证书不存在上游老 Android 的 TLS 问题。
3. **iOS 原生 HLS 音频轨切换限制**（§6.6 回退方案）——需真机验证。
4. **清晰度**：请求 720 实测返回 480p（源只给 480p 或参数被忽略），不阻塞 v1。
5. **ARM 低端设备转码速度**（仅音频转 AAC + 单任务）；需目标机器实测。
6. **本机无 Docker**：镜像构建/多架构/卷权限需在目标环境验证。
7. **多播放端同时出声**：README 约定只开一个播放端，不做强制互斥。
8. **外挂原伴唱音轨**（`originalUrl/accompanyUrl`、`pOriginal/pAccomp`）上游 DB 映射通常为空；v1 保证双音轨 TS 与声道拆分，真实曲库若出现第三种形态再补。
9. 歌源与曲库依赖第三方服务，可能随上游维护节奏失效；模块隔离便于更新 `ktv_api.js` 或调整参数。
10. **版权/许可**：仅限个人非营利学习使用；衍生版本免费开源、保留上游协议与作者信息；歌曲内容版权归版权方。

## 11. 上游参照清单（实现时对照）

- `app/src/main/assets/mobile/ktv_api.js` — 取址协议（签名、多源、换设备、设备标识、host 配置）
- `app/src/main/java/com/local/ktv/KtvJsBridge.kt` — 桥注入（VER/VN 覆盖、固定设备身份 `DEVICE_SN`/mac、`maxDeviceRetries: 0` + `regenerateDevice` 钉定、RSA、干净 HTTP 头）
- `app/src/main/java/com/local/ktv/SongUrlResolver.kt` — 参数与原生兜底（广告过滤已移除）
- `app/src/main/java/com/local/ktv/SongApiClient.kt` — 取址入口与 DB 兜底语义
- `app/src/main/java/com/local/ktv/TsDecryptor.kt` — 解密算法
- `app/src/main/java/com/local/ktv/SongOkDownloadManager.kt` — 下载/解密/校验顺序（广告清理已移除）
- `app/src/main/java/com/local/ktv/MuseDbSync.kt` — 曲库同步
- `app/src/main/java/com/local/ktv/MuseDatabase.kt` — 查询 SQL 与字段映射
- `app/src/main/java/com/local/ktv/MainActivity.kt` — `remote*` 接口（约 3748–4316 行）、`advancePlayback`、`applyPlaybackMode`/`applyChannelByAccomp`（约 6035–6329 行）、`remoteStateJson`（4090 行）
- `app/src/main/java/com/local/ktv/player/KtvVideoView.kt` — 音轨约定（第一音轨原唱、第二伴唱）、画面比例
- `app/src/main/assets/mobile/{index.html,app.css,app.js}` — 遥控端蓝本
- `AGENTS.md` — 上游数据语义与踩坑记录（只作参照，不适用于新仓流程；其中广告过滤相关条目已被上游后续改动废止）

## 12. 许可

新仓 `LICENSE` 完整保留上游《麦动 App 软件许可及非商用协议》；README 显著位置注明原作者信息（Maidong Developer Team / 杨家三郎）与原项目地址（gitee.com/weishilong/maidong-ktv、github.com/ktv668899/maidong-ktv），衍生版本免费、开源、禁止商用。
