# 麦动 KTV 网页版（Docker 部署）

把「KTV 包厢」搬进浏览器：在 NAS、小主机或任意装了 Docker 的电脑上起一个容器，手机、平板、电脑、电视浏览器打开网页就能搜歌、点歌、看 MV、切原唱/伴唱跟唱——**不需要安装 App，不需要麦克风**。

本项目是开源项目 [麦动 KTV](https://github.com/ktv668899/maidong-ktv) 的网页版衍生实现（服务端取址/解密/曲库同步逻辑移植自上游 Android 应用），遵循上游《麦动 App 软件许可及非商用协议》（见 [LICENSE](./LICENSE)）：**免费、开源、禁止商用**。

## 功能

- **播放端 `/`**：打开即用。搜歌/歌手、热门排行、点歌、队列管理；播放 MV（HLS）、原唱/伴唱切换、暂停/继续、重唱、切歌、进度拖动、音量、全屏、二维码扫码点歌。
- **手机点歌台 `/remote`**：同一站点的移动端布局，扫码直达；遥控播放、切原伴唱、调音量、搜歌点歌、置顶/删除队列。
- **实时同步**：同一局域网内多个设备通过 WebSocket 共享同一房间状态（队列、当前歌曲、音量、原伴唱、进度）。
- **曲库**：首次启动自动从官方 Muse 源同步曲库（约 430MB 压缩包，解压后约 1GB），30 天自动检查更新，也可手动更新；更新期间旧曲库继续可用、不阻塞点歌。
- **歌曲流**：服务端按需取址 → 下载 → 流式解密（支持 THUNDERCRYP3 / HHCMUSECRYP1 / HHCMUSECRYP2）→ 转封装为 HLS（视频直拷、音频转 AAC，原唱/伴唱拆成两条音轨）→ 落盘缓存；首批分片就绪即可开播，重唱/重播直接读缓存。
- **无需麦克风**：不采集音频输入，不录音，不评分。

## 快速开始（Docker）

需要一台装了 Docker / Docker Compose 的机器（NAS、小主机、Windows/Mac 电脑均可），支持 `linux/amd64` 与 `linux/arm64`。

```bash
cd maidong-ktv-web
docker compose up -d --build
```

启动后：

- 播放端（电脑/电视浏览器）：`http://<主机局域网IP>:8080/`
- 手机点歌台：`http://<主机局域网IP>:8080/remote`（在播放端首页直接扫二维码即可）

首次启动会自动下载并解压曲库（视网络数十秒到数分钟），页面会显示「正在初始化曲库 x%」，完成后自动进入首页。之后断网也能浏览已同步的曲库（播放歌曲仍需联网取流）。

数据全部保存在 `ktv-data` 卷（容器内 `/data`），删除/重建容器不丢数据。

### 多架构手动构建

```bash
docker buildx build --platform linux/amd64,linux/arm64 -t maidong-ktv-web:latest .
```

（在目标机器上直接执行 `docker compose up -d --build` 即可只构建本机架构；ARM 主机上会自动得到 arm64 镜像。）

### 国内网络 / 构建加速（可选）

- 拉取基础镜像慢或超时：给 Docker 配置镜像加速（`/etc/docker/daemon.json` 的 `registry-mirrors`，例如 `https://docker.m.daocloud.io`、`https://docker.1ms.run`），然后 `systemctl restart docker`。
- 容器内 `apt-get` 下载 ffmpeg 很慢：构建时指定 Debian 镜像源：

  ```bash
  APT_MIRROR=mirrors.ustc.edu.cn docker compose build
  # 或
  docker compose build --build-arg APT_MIRROR=mirrors.aliyun.com
  ```

- npm 安装慢：构建环境里设置 `npm_config_registry=https://registry.npmmirror.com`。

### 不用 Docker 直接运行

需要 Node.js ≥ 22 和 `ffmpeg`/`ffprobe`（在 PATH 中）。

```bash
npm install
npm run build
DATA_DIR=./data PORT=8080 npm start
# 打开 http://localhost:8080/
```

Windows PowerShell：

```powershell
npm install
npm run build
$env:DATA_DIR='./data'; $env:PORT='8080'; npm start
```

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `8080` | HTTP / WebSocket / HLS 端口 |
| `DATA_DIR` | `./data`（容器内 `/data`） | 数据目录：曲库、房间状态、设备标识、HLS 缓存 |
| `KTV_CACHE_MAX_GB` | `5` | 歌曲 HLS 缓存上限（按最近使用淘汰） |
| `KTV_LIBRARY_SYNC_TTL_DAYS` | `30` | 曲库自动检查更新间隔（天） |
| `STATIC_DIR` | `./web/dist` | 前端构建产物目录 |
| `HOST` | `0.0.0.0` | 监听地址 |
| `TZ` | 容器默认 | 时区，例如 `Asia/Shanghai` |

## 数据目录（容器内 `/data`）

| 文件/目录 | 说明 |
|---|---|
| `muse.db` | 曲库 SQLite（约 1GB，只读打开） |
| `db_version.txt` / `db_sync_at.txt` | 曲库版本与上次同步时间 |
| `state.db` | 房间状态：队列、原伴唱、音量（重启后恢复队列，不自动开始播放） |
| `device.json` | 取址用的固定设备标识（请勿随意删除/更换） |
| `cache/songs/<musicno>/` | 每首歌的 HLS 分片与播放列表（可随时删除以释放空间） |
| `tmp/` | 曲库下载/解压与探测临时文件 |

备份：备份整个卷即可；释放空间：停容器后删除 `cache/songs/*`。

## 开发

```bash
npm install                 # 根目录安装 workspaces（server + web）
npm run build               # 构建后端 tsc + 前端 vite
npm test                    # 后端 Vitest
npm test -w web             # 前端 Vitest
npm run dev -w server       # 开发运行后端（需先构建或自行配合 tsx）
npm run dev -w web          # Vite 开发服务器（代理 /api /hls /ws 到 localhost:8080）
```

- 调试真实歌曲管线（取址 → 解密 → HLS）：`cd server && npx tsx scripts/try-song.ts <musicno> [accomp]`（需要外网；结果打印输出文件列表）。如当前网络被歌曲源风控，会打印 `FAILED: 无法取到歌曲地址`。
- 若 `npm install` 访问官方 registry 超时，可改用镜像：`npm install --registry=https://registry.npmmirror.com`。

目录结构：

```
server/   Node 22 + TypeScript 服务端（Fastify + ws + better-sqlite3 + ffmpeg）
  src/library/    曲库同步（Muse）与搜索（worker 线程）
  src/songapi/    上游 ktv_api.js 加载、RSA/HTTP 桥、固定设备身份取址
  src/stream/     TS 流式解密、ffprobe、ffmpeg HLS 管线、缓存
  src/room/       单房间状态机与持久化
  src/api/        REST 与 HLS 路由
  scripts/        try-song 等辅助脚本
web/      Vite + Preact + TypeScript 前端（hls.js）
docs/     设计文档与实施计划
Dockerfile / docker-compose.yml
```

## 常见问题

- **点歌/播放提示「无法取到歌曲地址」或 403**：歌曲源按「出口 IP + 设备」做风控/试用窗口，陌生出口 IP 可能拿不到 token；本项目使用固定设备身份，仍可能遇到窗口到期。可稍后重试、重启光猫更换公网 IP，或查看服务端日志（会打印取址结果 `song result fail ... detail=token-fail` 等）。2026-12-22 的开发机实测可正常取址并解密播放（73xxxxx 歌曲，THUNDERCRYP3 加密、H.264 + 双 MP2 音轨），2026-12-25 同一出口曾出现 `token-fail`，属于歌源侧波动。
- **曲库初始化失败 / 一直卡在 0%**：确认主机能访问 `mconn.cherryonline.cn`；查看 `docker compose logs` 中的 `library sync failed`；页面在失败后会显示「重试」按钮。
- **无法自动播放声音**：浏览器要求用户手势后才能有声播放。首次点歌后如果出现「点击开始播放」，点一下即可；之后自动续歌可正常播放。iOS 上音量由系统控制，页面音量滑杆可能无效。
- **手机扫不开二维码**：播放端请用主机局域网 IP（如 `http://192.168.1.10:8080/`）打开，不要用 `localhost`；手机与主机需在同一网段。
- **多个播放端同时开会有回声**：所有播放端都会跟随同一状态出声，请只在一台设备打开 `/` 作为播放端，其余设备用 `/remote`。
- **缓存占满磁盘**：调小 `KTV_CACHE_MAX_GB`（如 `2`）；超限会自动按最近使用淘汰已完成的歌曲缓存。
- **清晰度**：取址沿用上游参数（`resolution=720`，H.265 关闭）；实测源站对部分歌曲返回 480p，源站给什么清晰度就播什么。仅支持 H.264 视频 + 可转 AAC 的音频；遇到非 H.264 源会明确报错。
- **网页端支持范围**：现代 Chrome/Edge/Firefox/Android 浏览器（hls.js）与 Safari（原生 HLS，含 iOS）。iOS 原生 HLS 不支持就地切轨时，前端会带着新音轨重载并恢复到当前播放位置。v1 不包含麦克风/评分/均衡器/公放随机/多房间/账号与公网部署。
- **Docker 构建或运行时容器内 Node 报 `spawn sh EACCES`（少数 Proxmox VE / AppArmor 主机）**：某些 PVE 主机的 AppArmor 默认配置（`docker-default`）会拒绝容器内 Node 创建 unix socket，导致 Node 无法 `spawn` 子进程（`npm ci` 和 ffmpeg 启动都会失败）。可给 compose 服务加 `security_opt: ["apparmor=unconfined"]` 临时绕过，或修复宿主机的 AppArmor / docker-default 配置；普通 Docker 主机不需要此设置。

## 验证记录与交接验收

开发机（Windows，Node 24，ffmpeg 9.0.1，无 Docker）已验证：

- 后端 71 项 Vitest、前端 21 项 Vitest 全部通过；`npm run build` 前后端构建通过。
- 最终整分支复核发现的 3 个关键问题（播放端事件监听在真实首屏加载时未挂载、非 200/截断的歌曲流会被缓存为完成、切歌到已缓存歌曲或清空队列时未取消在途任务）已修复，并补充了 happy-dom 组件测试与真实 ffmpeg 管线回归测试。
- 真实 Muse 曲库同步：全新数据目录启动后约 1 分钟完成同步（`/api/v1/library/status` → `ready:true`）；真实中文歌名搜索、歌手搜索、热门分页可用。
- 真实曲库点歌：`POST /api/v1/queue` 成功；当日该出口对歌源取址返回 `token-fail`（页面显示「无法取到歌曲地址」），房间正确进入 `error` 态并可重试/切歌。2026-12-22 开发机实测歌源可取址，并验证了 THUNDERCRYP3 解密与「H.264 + 双 MP2 → 双 AAC HLS」管线（加密合成 TS + 真实 ffmpeg 集成测试）。
- 前端 `dist` 由服务端正常托管（`/`、`/remote`、静态资源均 200）。

2026-12-25 另在一台 PVE 9.1.1 主机（Debian 13，x86_64，Docker 26.1.5 / Compose 2.26.1）上完成容器部署验证：

- 容器启动后约 12 秒完成真实 Muse 曲库同步（`/data/muse.db` 约 1.04GB）；首页 `/`、`/remote`、`/api/v1/health`、`/api/v1/state` 均正常。
- 真实中文搜索（`月亮`）、歌手搜索（`周杰伦`）、热门排行返回真实曲目；点歌后 **1~2 秒**完成取址 → 下载 → THUNDERCRYP3 解密 → HLS（视频 + 原唱/伴唱双 AAC 音轨）；`master.m3u8`、`video.m3u8`、两条音频列表与 `.ts` 分片（约 1MB/段，TS 同步字节校验通过）均可通过局域网访问。
- 原伴唱切换、音量、暂停/拖动/继续、切歌、重唱、WebSocket 状态广播、容器重启后的队列/音量/原伴唱恢复（不自动播放）均验证通过；Windows 本机可经 `http://192.168.1.77:8080/` 访问。
- 该主机的 AppArmor 默认配置阻止容器内 Node `spawn`（见常见问题），因此测试时：完整构建阶段（`npm ci`/`npm run build`）在 `--security-opt apparmor=unconfined` 的 Node 容器中执行，运行镜像按 Dockerfile 的运行阶段构建，compose 用 override 加了 `apparmor=unconfined` 启动；Dockerfile 本身已据此补上构建工具 `python3/make/g++` 与 `APT_MIRROR` 构建参数。

以下仍需在你手头的设备上验收（开发机缺环境）：

1. 在一台普通 Docker 主机（非上述 AppArmor 异常主机）上验证完整 `docker compose up -d --build` 一步构建、`/api/v1/health` 健康状态与数据卷持久化。
2. 多架构镜像：如需分发，执行 `docker buildx build --platform linux/amd64,linux/arm64 -t maidong-ktv-web:latest .`，并验证 arm64 运行与性能（`docker stats` 观察点歌到出声的耗时与 CPU）。
3. 浏览器实测（Windows Chrome/Edge、Android Chrome、iOS Safari）：点歌 → 播放 → 切原唱/伴唱（iOS 验证原生 HLS 重载回退）→ 暂停/继续/重唱/切歌/拖动/音量/全屏；`/` 与 `/remote` 双端同步；自动续歌。

## 许可与致谢

- 上游框架与协议：原作者 **Maidong Developer Team（杨家三郎）**，原项目：[gitee.com/weishilong/maidong-ktv](https://gitee.com/weishilong/maidong-ktv)、[github.com/ktv668899/maidong-ktv](https://github.com/ktv668899/maidong-ktv)。本仓库保留上游完整协议（[LICENSE](./LICENSE)），衍生版本同样必须**免费、开源、禁止商用**，并保留原作者信息与本协议。
- 本项目为个人学习与非营利使用场景下的网页版实现；歌曲、MV 及曲库内容版权归各版权方所有，请遵守所在地区法律法规。
- 若您是付费购买到本软件，说明您被骗了，请立即向平台举报并申请退款。
