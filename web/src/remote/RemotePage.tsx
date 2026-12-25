import { useRef, useState } from 'preact/hooks';
import { patchAudio, playerAction, triggerLibrarySync } from '../api';
import { HotPanel } from '../components/HotPanel';
import { QueuePanel } from '../components/QueuePanel';
import { SearchPanel } from '../components/SearchPanel';
import { libraryViewState } from '../player/playerUtils';
import { roomStore } from '../state/store';
import { useRoomStore } from '../state/useRoomStore';
import './remote.css';
import '../styles.css';

type RemoteTab = 'remote' | 'search' | 'queue';

export function RemotePage() {
  const { state, connected } = useRoomStore(roomStore);
  const [tab, setTab] = useState<RemoteTab>('remote');
  const [toast, setToast] = useState('');
  const toastTimer = useRef<number | null>(null);
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);

  function showToast(message: string): void {
    setToast(message);
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 1600);
  }

  async function run(task: () => Promise<unknown>, doneMessage?: string): Promise<void> {
    try {
      await task();
      if (doneMessage) showToast(doneMessage);
    } catch (error) {
      showToast(error instanceof Error ? error.message : '操作失败');
    }
  }

  if (!state) {
    return (
      <div class="remote-page">
        <div class="loading-screen">
          <div class="spinner" />
          <p>正在连接麦动 KTV…</p>
        </div>
        {!connected && <div class="offline-banner">连接中断，正在重新连接…</div>}
      </div>
    );
  }

  const view = libraryViewState(state.library);
  const current = state.current;
  const idle = !current;
  const queuedIds = new Set(state.queue.map((song) => song.id));

  return (
    <div class="remote-page">
      {!connected && <div class="offline-banner">连接中断，正在重新连接…</div>}
      <header class="remote-topbar">
        <div class="brand">
          <h1>
            麦动 <em>KTV</em>
          </h1>
          <p>{connected ? '已连接麦动 KTV' : '正在连接麦动 KTV…'}</p>
        </div>
        <button type="button" class="queue-badge" onClick={() => setTab('queue')}>
          <b>{state.queueSize}</b>
          <span>已点歌曲</span>
        </button>
      </header>

      <main class="remote-main">
        {tab === 'remote' && (
          <section class="remote-tab">
            {view === 'gate' && (
              <article class="glass-card gate-card">
                <h2>
                  {state.library.error ? '曲库初始化失败' : `曲库初始化中… ${state.library.progress}%`}
                </h2>
                {!state.library.error && (
                  <div class="progress-bar">
                    <i style={{ width: `${Math.max(0, Math.min(100, state.library.progress))}%` }} />
                  </div>
                )}
                <p class="muted">{state.library.message || '首次启动需要下载曲库，请稍候…'}</p>
                {state.library.error && (
                  <>
                    <p class="error-text">{state.library.error}</p>
                    <button
                      type="button"
                      class="btn-primary"
                      onClick={() => void run(() => triggerLibrarySync(), '已开始重新同步')}
                    >
                      重试
                    </button>
                  </>
                )}
              </article>
            )}
            {view === 'updating' && (
              <div class="updating-line">正在更新曲库…{state.library.progress}%（可正常点歌）</div>
            )}
            {view !== 'gate' && state.library.error && (
              <div class="library-error-line">
                <span>曲库更新失败：{state.library.error}</span>
                <button
                  type="button"
                  class="btn-ghost"
                  onClick={() => void run(() => triggerLibrarySync(), '已开始重新同步')}
                >
                  重试
                </button>
              </div>
            )}
            <article class="glass-card now-card">
              <div class="eyebrow">
                <span class={`playing-dot${state.playing && !idle ? ' on' : ''}`} />
                {idle ? '当前没有播放' : state.playing ? '正在播放' : '已暂停'}
              </div>
              <h2>{current?.title || '暂无歌曲'}</h2>
              <p>{current ? `${current.singer}${current.language ? ` · ${current.language}` : ''}` : '请先点一首喜欢的歌'}</p>
            </article>

            <div class="controls">
              <button type="button" disabled={idle} onClick={() => void run(() => playerAction('replay'))}>
                ↻<span>重唱</span>
              </button>
              <button
                type="button"
                class="primary"
                disabled={idle || view === 'gate'}
                onClick={() => void run(() => playerAction(state.playing ? 'pause' : 'resume'))}
              >
                {state.playing ? 'Ⅱ' : '▶'}
                <span>{state.playing ? '暂停' : '继续'}</span>
              </button>
              <button type="button" disabled={idle} onClick={() => void run(() => playerAction('next'))}>
                ›|<span>切歌</span>
              </button>
            </div>

            <article class="glass-card audio-panel">
              <div class="panel-title">
                <b>声音控制</b>
                <span>即时生效</span>
              </div>
              <div class="seg vocal-seg" role="group" aria-label="原伴唱">
                <button
                  type="button"
                  class={state.vocalMode === 'original' ? 'active' : ''}
                  disabled={!state.hasAccompany}
                  onClick={() => void run(() => patchAudio({ vocalMode: 'original' }))}
                >
                  原唱
                </button>
                <button
                  type="button"
                  class={state.vocalMode === 'accompany' ? 'active' : ''}
                  disabled={!state.hasAccompany}
                  onClick={() => void run(() => patchAudio({ vocalMode: 'accompany' }))}
                >
                  伴唱
                </button>
              </div>
              {!state.hasAccompany && (
                <p class="muted">{current ? '当前歌曲不支持原伴唱切换' : '点歌后可按歌曲切换原唱 / 伴唱'}</p>
              )}
              <div class="audio-row">
                <span>音乐音量</span>
                <b>{volumeDraft ?? state.musicVolume}%</b>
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
              </div>
              <p class="muted">无需麦克风，直接跟唱</p>
            </article>

            <article class="glass-card next-card">
              <div>
                <small>下一首</small>
                <b>{state.next?.title || '队列为空'}</b>
              </div>
              <button type="button" class="btn-ghost" onClick={() => setTab('queue')}>
                查看队列 ›
              </button>
            </article>
          </section>
        )}

        {tab === 'search' && (
          <section class="remote-tab">
            {view === 'gate' ? (
              <article class="glass-card gate-card">
                <h2>曲库初始化中… {state.library.progress}%</h2>
                <p class="muted">完成后即可搜索点歌</p>
              </article>
            ) : (
              <>
                <article class="glass-card">
                  <SearchPanel queuedIds={queuedIds} onToast={showToast} />
                </article>
                <article class="glass-card">
                  <HotPanel queuedIds={queuedIds} onToast={showToast} enabled={state.library.ready} />
                </article>
              </>
            )}
          </section>
        )}

        {tab === 'queue' && (
          <section class="remote-tab">
            <article class="glass-card">
              <QueuePanel state={state} onToast={showToast} />
            </article>
          </section>
        )}
      </main>

      <nav class="remote-nav">
        <button type="button" class={tab === 'remote' ? 'active' : ''} onClick={() => setTab('remote')}>
          遥控
        </button>
        <button type="button" class={tab === 'search' ? 'active' : ''} onClick={() => setTab('search')}>
          点歌
        </button>
        <button type="button" class={tab === 'queue' ? 'active' : ''} onClick={() => setTab('queue')}>
          已点{state.queueSize > 0 ? <b class="nav-count">{state.queueSize}</b> : null}
        </button>
      </nav>

      {toast && (
        <div id="toast" class="show">
          {toast}
        </div>
      )}
    </div>
  );
}
