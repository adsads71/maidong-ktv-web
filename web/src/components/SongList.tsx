import type { SongJson } from '../types';

export type SongListMode = 'search' | 'hot' | 'queue';
export type SongListAction = 'order' | 'top' | 'remove';

export interface SongListProps {
  songs: SongJson[];
  mode: SongListMode;
  currentId?: string | null;
  queuedIds?: ReadonlySet<string>;
  onAction?: (action: SongListAction, song: SongJson) => void;
}

export function SongList({ songs, mode, currentId, queuedIds, onAction }: SongListProps) {
  if (!songs.length) return <div class="empty">暂无歌曲</div>;
  return (
    <div class="song-list">
      {songs.map((song, index) => {
        const isCurrent = mode === 'queue' && song.id === currentId;
        const queued = queuedIds?.has(song.id) === true;
        return (
          <div class={`song${isCurrent ? ' current' : ''}`} data-id={song.id} key={song.id}>
            <div class="song-index">{isCurrent ? '♪' : String(index + 1).padStart(2, '0')}</div>
            <div class="song-info">
              {isCurrent && <span class="playing-tag">正在播放</span>}
              <b>{song.title}</b>
              <p>
                {song.singer}
                {song.language ? ` · ${song.language}` : ''}
              </p>
            </div>
            <div class="song-actions">
              {mode !== 'queue' &&
                (queued ? (
                  <button type="button" class="btn-order" disabled>
                    已点
                  </button>
                ) : (
                  <button type="button" class="btn-order" onClick={() => onAction?.('order', song)}>
                    点歌
                  </button>
                ))}
              {mode === 'queue' && !isCurrent && (
                <>
                  <button type="button" class="btn-top" onClick={() => onAction?.('top', song)}>
                    置顶
                  </button>
                  <button
                    type="button"
                    class="btn-delete"
                    aria-label="删除"
                    onClick={() => onAction?.('remove', song)}
                  >
                    ×
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
