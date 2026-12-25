import { useEffect, useRef, useState } from 'preact/hooks';
import { addToQueue, searchSongs } from '../api';
import type { SongJson } from '../types';
import { SongList } from './SongList';

export interface SearchPanelProps {
  queuedIds?: ReadonlySet<string>;
  onToast?: (message: string) => void;
}

export function SearchPanel({ queuedIds, onToast }: SearchPanelProps) {
  const [type, setType] = useState<'song' | 'singer'>('song');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SongJson[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [searchedKey, setSearchedKey] = useState('');
  const nextPageRef = useRef(2);
  const abortRef = useRef<AbortController | null>(null);
  const activeKeyRef = useRef('');
  const toastRef = useRef(onToast);
  toastRef.current = onToast;

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  async function runSearch(keyword: string, mode: 'song' | 'singer', page: number, append: boolean) {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const key = `${mode}|${keyword}`;
    activeKeyRef.current = key;
    setBusy(true);
    try {
      const data = await searchSongs({ q: keyword, type: mode, page, pageSize: 20 }, controller.signal);
      if (abortRef.current !== controller) return;
      setResults((prev) => (append ? [...prev, ...data.songs] : data.songs));
      setHasMore(data.hasMore);
      nextPageRef.current = page + 1;
      setSearchedKey(key);
      setQuery(keyword);
      setType(mode);
      if (page === 1 && data.hasMore) {
        window.setTimeout(() => {
          if (activeKeyRef.current === key) {
            searchSongs({ q: keyword, type: mode, page: 2, pageSize: 20 }).catch(() => {});
          }
        }, 500);
      }
    } catch (error) {
      if ((error as { name?: string })?.name === 'AbortError') return;
      toastRef.current?.(error instanceof Error ? error.message : '搜索失败');
    } finally {
      if (abortRef.current === controller) setBusy(false);
    }
  }

  function switchMode(mode: 'song' | 'singer') {
    abortRef.current?.abort();
    setType(mode);
    setQuery('');
    setResults([]);
    setHasMore(false);
    setSearchedKey('');
    setBusy(false);
  }

  function onSubmit(event: Event) {
    event.preventDefault();
    const keyword = query.trim();
    if (!keyword) {
      toastRef.current?.(type === 'singer' ? '请输入歌手名称' : '请输入歌曲名称');
      return;
    }
    const key = `${type}|${keyword}`;
    if (key === searchedKey && results.length > 0) return;
    activeKeyRef.current = key;
    void runSearch(keyword, type, 1, false);
  }

  async function order(song: SongJson) {
    try {
      await addToQueue(song.id);
      toastRef.current?.('已加入歌单');
    } catch (error) {
      toastRef.current?.(error instanceof Error ? error.message : '点歌失败');
    }
  }

  return (
    <section class="search-panel">
      <div class="seg" role="group" aria-label="搜索方式">
        <button type="button" class={type === 'song' ? 'active' : ''} onClick={() => switchMode('song')}>
          歌曲
        </button>
        <button type="button" class={type === 'singer' ? 'active' : ''} onClick={() => switchMode('singer')}>
          歌手
        </button>
      </div>
      <form class="search-box" onSubmit={onSubmit}>
        <input
          value={query}
          onInput={(event) => setQuery((event.target as HTMLInputElement).value)}
          placeholder={type === 'singer' ? '输入歌手名或拼音' : '输入歌曲名或拼音'}
          autocomplete="off"
        />
        <button type="submit" disabled={busy}>
          搜索
        </button>
      </form>
      {(results.length > 0 || searchedKey) && (
        <div class="search-results">
          <SongList
            songs={results}
            mode="search"
            queuedIds={queuedIds}
            onAction={(action, song) => {
              if (action === 'order') void order(song);
            }}
          />
          {hasMore && (
            <button
              type="button"
              class="btn-more"
              disabled={busy}
              onClick={() => void runSearch(query, type, nextPageRef.current, true)}
            >
              加载更多
            </button>
          )}
        </div>
      )}
    </section>
  );
}
