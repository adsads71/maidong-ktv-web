import { useEffect, useRef, useState } from 'preact/hooks';
import { addToQueue, getHot } from '../api';
import type { SongJson } from '../types';
import { SongList } from './SongList';

export interface HotPanelProps {
  queuedIds?: ReadonlySet<string>;
  onToast?: (message: string) => void;
  pageSize?: number;
  enabled?: boolean;
}

export function HotPanel({ queuedIds, onToast, pageSize = 10, enabled = true }: HotPanelProps) {
  const [songs, setSongs] = useState<SongJson[]>([]);
  const [page, setPage] = useState(1);
  const [hasPrevious, setHasPrevious] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busyRef = useRef(false);
  const toastRef = useRef(onToast);
  toastRef.current = onToast;

  async function load(target: number): Promise<void> {
    if (target < 1 || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const data = await getHot(target, pageSize);
      setSongs(data.songs);
      setPage(data.page);
      setHasPrevious(data.hasPrevious);
      setHasMore(data.hasMore);
    } catch (err) {
      const message = err instanceof Error ? err.message : '热歌排行加载失败';
      setError('热歌排行加载失败');
      toastRef.current?.(message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    if (enabled) void load(1);
  }, [enabled, pageSize]);

  async function order(song: SongJson) {
    try {
      await addToQueue(song.id);
      toastRef.current?.('已加入歌单');
    } catch (err) {
      toastRef.current?.(err instanceof Error ? err.message : '点歌失败');
    }
  }

  return (
    <section class="hot-panel">
      <div class="panel-title">
        <b>热歌排行</b>
        <span>
          {songs.length ? `第 ${(page - 1) * pageSize + 1}-${(page - 1) * pageSize + songs.length} 名` : '暂无数据'}
        </span>
      </div>
      {error ? (
        <div class="empty compact">{error}</div>
      ) : (
        <SongList
          songs={songs}
          mode="hot"
          queuedIds={queuedIds}
          onAction={(action, song) => {
            if (action === 'order') void order(song);
          }}
        />
      )}
      <div class="rank-pager">
        <button type="button" disabled={!hasPrevious || busy} onClick={() => void load(page - 1)}>
          上一页
        </button>
        <b>第 {page} 页</b>
        <button type="button" disabled={!hasMore || busy} onClick={() => void load(page + 1)}>
          下一页
        </button>
      </div>
    </section>
  );
}
