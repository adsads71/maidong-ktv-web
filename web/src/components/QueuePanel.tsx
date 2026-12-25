import { useRef } from 'preact/hooks';
import { removeQueue, topQueue } from '../api';
import type { RoomSnapshot, SongJson } from '../types';
import { SongList, type SongListAction } from './SongList';

export interface QueuePanelProps {
  state: RoomSnapshot | null;
  onToast?: (message: string) => void;
}

export function QueuePanel({ state, onToast }: QueuePanelProps) {
  const songs = state?.queue ?? [];
  const toastRef = useRef(onToast);
  toastRef.current = onToast;

  async function handleAction(action: SongListAction, song: SongJson) {
    try {
      if (action === 'top') {
        await topQueue(song.id);
        toastRef.current?.('已置顶为下一首');
      } else if (action === 'remove') {
        await removeQueue(song.id);
        toastRef.current?.('已从歌单移除');
      }
    } catch (error) {
      toastRef.current?.(error instanceof Error ? error.message : '操作失败');
    }
  }

  return (
    <section class="queue-panel">
      <div class="panel-title">
        <b>已点歌单</b>
        <span>{songs.length} 首</span>
      </div>
      {songs.length === 0 ? (
        <div class="empty">还没有点歌</div>
      ) : (
        <SongList
          mode="queue"
          songs={songs}
          currentId={state?.current?.id ?? null}
          onAction={(action, song) => void handleAction(action, song)}
        />
      )}
    </section>
  );
}
