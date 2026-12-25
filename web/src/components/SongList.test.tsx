import { renderToString } from 'preact-render-to-string';
import { describe, expect, it } from 'vitest';
import { SongList } from './SongList';
import type { SongJson } from '../types';

const mk = (id: string, title = '月亮代表我的心'): SongJson => ({
  id,
  musicno: id,
  title,
  singer: '邓丽君',
  category: '国语',
  language: '国语',
  filename: id + '.ts',
  accomp: 0,
  favorite: false,
  playCount: 0,
  hasOriginal: false,
  hasAccompany: false,
  hasLyric: false,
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
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script>');
  });

  it('renders empty state', () => {
    expect(renderToString(<SongList mode="search" songs={[]} />)).toContain('暂无歌曲');
  });
});
