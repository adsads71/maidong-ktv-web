import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { patchAudio, playerAction, seekTo, triggerLibrarySync } from '../api';
import { HotPanel } from '../components/HotPanel';
import { QrCode } from '../components/QrCode';
import { QueuePanel } from '../components/QueuePanel';
import { SearchPanel } from '../components/SearchPanel';
import { roomStore, type RoomStoreState } from '../state/store';
import { useRoomStore } from '../state/useRoomStore';
import { formatTime, libraryViewState } from './playerUtils';
import { usePlayer } from './usePlayer';
import './player.css';
import '../styles.css';

type DrawerTab = 'search' | 'queue';

export function PlayerPage() {
  const { state, connected }: RoomStoreState = useRoomStore(roomStore);
  const { videoRef, playBlocked, unlock } = usePlayer(state);

  const [toast, setToast] = useState('');
  const toastTimer = useRef<number | null>(null);
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimer = useRef<number | null>(null);
  const [drawer, setDrawer] = useState<DrawerTab | null>(null);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);

  function showToast(message: string): void {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 1800);
  }

  async function run(task: () => Promise<unknown>, doneMessage?: string): Promise<void> {
    try {
      await task();
      if (doneMessage) showToast(doneMessage);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '操作失败');
    }
  }

  function wakeControls(): void {
    setControlsVisible(true);
    if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setControlsVisible(false), 3000);
  }

  useEffect(
    () => () => {
      if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    },
    [],
  );

  const hasCurrent = Boolean(state?.current);
  const playing = state?.playing === true;

  useEffect(() => {
    if (!hasCurrent || !playing) {
      setControlsVisible(true);
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
      return;
    }
    wakeControls();
    return () => {
      if (hideTimer.current !== null) window.clearTimeout(hideTimer.current);
    };
  }, [hasCurrent, playing]);

  const queuedIds = useMemo(() => new Set((state?.queue ?? []).map((song) => song.id)), [state?.queue]);
  const remoteUrl = `${location.origin}/remote`;
  const localHost = location.hostname === 'localhost' || location.hostname === '127.0.0.1';

  if (!state) {
    return (
      <div class="player-page">
        <div class="loading-screen">
          <div class="spinner" />
          <p>正在连接麦动 KTV…</p>
        </div>
      </div>
    );
  }

  const view = libraryViewState(state.library);

  if (view === 'gate') {
    return (
      <div class="player-page gate-screen">
        <div class="brand">
          <h1>
            麦动 <em>KTV</em>
          </h1>
        </div>
        <p class="gate-progress">正在初始化曲库 {state.library.progress}%</p>
        <div class="progress-bar">
          <i style={{ width: `${Math.max(0, Math.min(100, state.library.progress))}%` }} />
        </div>
        <p class="muted">{state.library.message || '首次启动需要下载曲库，请稍候…'}</p>
        {state.library.error && (
          <div class="gate-error">
            <p>{state.library.error}</p>
            <button
              type="button"
              class="btn-primary"
              onClick={() => void run(() => triggerLibrarySync(), '已重新开始同步')}
            >
              重试
            </button>
          </div>
        )}
        {!connected && <div class="offline-banner">连接中断，正在重新连接…</div>}
        {toast && <div id="toast" class="show">{toast}</div>}
      </div>
    );
  }

  const current = state.current;
  const durationMax = Math.max(1, state.durationSec || 0);
  const sliderValue = seekDraft ?? Math.min(state.positionSec || 0, durationMax);
  const chromeVisible = controlsVisible || !playing || state.phase !== 'ready' || drawer !== null;
  const isUpdating = view === 'updating';

  async function toggleFullscreen(): Promise<void> {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      /* ignore */
    }
  }

  return (
    <div class="player-page" onPointerMove={hasCurrent ? wakeControls : undefined}>
      {!connected && <div class="offline-banner">连接中断，正在重新连接…</div>}

      <div class={`stage${hasCurrent ? '' : ' hidden'}`}>
        <video
          ref={videoRef}
          class="player-video"
          playsInline
          onClick={wakeControls}
        />
      </div>

      {hasCurrent && current && (
        <>
          <div class={`stage-top${chromeVisible ? ' visible' : ''}`}>
            <div class="now-meta">
              <span class="playing-tag">正在播放</span>
              <b>{current.title}</b>
              <span class="song-singer">{current.singer}</span>
              <span class="next-label">下一首：{state.next?.title || '队列为空'}</span>
            </div>
            <div class="stage-top-actions">
              {isUpdating && <span class="updating-chip">正在更新曲库…{state.library.progress}%</span>}
              <button
                type="button"
                class="qr-mini"
                aria-label="扫码点歌"
                onClick={() => setDrawer(drawer === 'search' ? null : 'search')}
              >
                <QrCode value={remoteUrl} size={72} />
              </button>
            </div>
          </div>

          <div class="stage-overlays">
            {state.phase === 'preparing' && (
              <div class="stage-overlay">
                <div class="spinner" />
                <p>正在准备《{current.title}》…</p>
              </div>
            )}
            {state.phase === 'error' && (
              <div class="stage-overlay error">
                <h2>播放失败</h2>
                <p>{state.error || '歌曲暂时无法播放'}</p>
                <div class="overlay-actions">
                  <button
                    type="button"
                    class="btn-primary"
                    onClick={() => void run(() => playerAction('replay'))}
                  >
                    重试
                  </button>
                  <button
                    type="button"
                    class="btn-ghost"
                    onClick={() => void run(() => playerAction('next'))}
                  >
                    切歌
                  </button>
                </div>
              </div>
            )}
            {playBlocked && state.phase === 'ready' && (
              <div class="stage-overlay unlock">
                <button type="button" class="btn-primary btn-large" onClick={unlock}>
                  点击开始播放
                </button>
              </div>
            )}
          </div>

          <div class={`stage-bottom${chromeVisible ? ' visible' : ''}`}>
            <div class="progress-row">
              <span>{formatTime(seekDraft ?? state.positionSec)}</span>
              <input
                type="range"
                min={0}
                max={durationMax}
                step={1}
                value={sliderValue}
                disabled={state.durationSec <= 0 || state.phase !== 'ready'}
                aria-label="播放进度"
                onInput={(event) => setSeekDraft(Number((event.target as HTMLInputElement).value))}
                onChange={(event) => {
                  const value = Number((event.target as HTMLInputElement).value);
                  setSeekDraft(null);
                  void run(() => seekTo(value));
                }}
              />
              <span>{formatTime(state.durationSec)}</span>
            </div>
            <div class="controls-row">
              <div class="controls-left">
                <button
                  type="button"
                  class="icon-btn"
                  aria-label="重唱"
                  title="重唱"
                  onClick={() => void run(() => playerAction('replay'))}
                >
                  ↻
                </button>
                <button
                  type="button"
                  class="icon-btn primary"
                  aria-label={state.playing ? '暂停' : '继续'}
                  title={state.playing ? '暂停' : '继续'}
                  onClick={() => void run(() => playerAction(state.playing ? 'pause' : 'resume'))}
                >
                  {state.playing ? 'Ⅱ' : '▶'}
                </button>
                <button
                  type="button"
                  class="icon-btn"
                  aria-label="切歌"
                  title="切歌"
                  onClick={() => void run(() => playerAction('next'))}
                >
                  ›|
                </button>
                {state.hasAccompany && (
                  <div class="seg vocal-seg" role="group" aria-label="原伴唱">
                    <button
                      type="button"
                      class={state.vocalMode === 'original' ? 'active' : ''}
                      onClick={() => void run(() => patchAudio({ vocalMode: 'original' }))}
                    >
                      原唱
                    </button>
                    <button
                      type="button"
                      class={state.vocalMode === 'accompany' ? 'active' : ''}
                      onClick={() => void run(() => patchAudio({ vocalMode: 'accompany' }))}
                    >
                      伴唱
                    </button>
                  </div>
                )}
              </div>
              <div class="controls-right">
                <div class="volume-control" onPointerDown={(event) => event.stopPropagation()}>
                  <span aria-hidden="true">♪</span>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={volumeDraft ?? state.musicVolume}
                    aria-label="音乐音量"
                    onInput={(event) => setVolumeDraft(Number((event.target as HTMLInputElement).value))}
                    onChange={(event) => {
                      const value = Number((event.target as HTMLInputElement).value);
                      setVolumeDraft(null);
                      void run(() => patchAudio({ musicVolume: value }));
                    }}
                  />
                  <b>{volumeDraft ?? state.musicVolume}%</b>
                </div>
                <button
                  type="button"
                  class="btn-chip"
                  onClick={() => setDrawer(drawer === 'queue' ? null : 'queue')}
                >
                  已点 {state.queueSize}
                </button>
                <button
                  type="button"
                  class="btn-chip"
                  onClick={() => setDrawer(drawer === 'search' ? null : 'search')}
                >
                  点歌
                </button>
                <button type="button" class="icon-btn" aria-label="全屏" title="全屏" onClick={() => void toggleFullscreen()}>
                  ⛶
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {!hasCurrent && (
        <div class="idle-page">
          <header class="idle-header">
            <div class="brand">
              <h1>
                麦动 <em>KTV</em>
              </h1>
              <p>{connected ? '打开即唱 · 无需麦克风' : '正在连接…'}</p>
            </div>
            <div class="header-actions">
              {isUpdating && <span class="updating-chip">正在更新曲库…{state.library.progress}%</span>}
              <button
                type="button"
                class="btn-ghost"
                disabled={state.library.syncing}
                onClick={() => void run(() => triggerLibrarySync().then(() => undefined), '已开始检查曲库更新')}
              >
                更新曲库
              </button>
            </div>
          </header>
          <main class="idle-grid">
            <section class="idle-side">
              <article class="glass-card qr-card">
                <h2>手机扫码点歌</h2>
                <QrCode value={remoteUrl} size={168} />
                <p class="muted">{localHost ? '请改用局域网 IP 访问本页，手机才能扫码连上' : remoteUrl}</p>
              </article>
              <div class="glass-card">
                <QueuePanel state={state} onToast={showToast} />
              </div>
            </section>
            <section class="idle-main">
              <div class="glass-card">
                <h2 class="section-title">想唱什么？</h2>
                <SearchPanel queuedIds={queuedIds} onToast={showToast} />
              </div>
              <div class="glass-card">
                <HotPanel queuedIds={queuedIds} onToast={showToast} enabled={state.library.ready} />
              </div>
            </section>
          </main>
        </div>
      )}

      {drawer && (
        <div class="drawer-backdrop" onClick={() => setDrawer(null)}>
          <aside class="player-drawer" onClick={(event) => event.stopPropagation()}>
            <div class="drawer-head">
              <div class="seg">
                <button
                  type="button"
                  class={drawer === 'search' ? 'active' : ''}
                  onClick={() => setDrawer('search')}
                >
                  点歌
                </button>
                <button
                  type="button"
                  class={drawer === 'queue' ? 'active' : ''}
                  onClick={() => setDrawer('queue')}
                >
                  已点
                </button>
              </div>
              <button type="button" class="btn-ghost" aria-label="关闭" onClick={() => setDrawer(null)}>
                关闭
              </button>
            </div>
            <div class="drawer-body">
              {drawer === 'search' ? (
                <>
                  <SearchPanel queuedIds={queuedIds} onToast={showToast} />
                  <HotPanel queuedIds={queuedIds} onToast={showToast} enabled={state.library.ready} />
                </>
              ) : (
                <QueuePanel state={state} onToast={showToast} />
              )}
            </div>
          </aside>
        </div>
      )}

      {toast && <div id="toast" class="show">{toast}</div>}
    </div>
  );
}
