import { describe, expect, it } from 'vitest';
import { buildMasterPlaylist } from './master.js';

describe('buildMasterPlaylist', () => {
  it('marks the default audio rendition', () => {
    const a = buildMasterPlaylist({ hasAccompany: true });
    expect(a).toMatch(/#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="原唱".*DEFAULT=YES/);
    expect(a).toMatch(/#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="伴唱".*DEFAULT=NO/);
    expect(a).toContain('AUDIO="aud"');
    expect(a.trim().endsWith('video.m3u8')).toBe(true);

    const b = buildMasterPlaylist({ hasAccompany: true, defaultVocal: 'accompany' });
    expect(b).toMatch(/NAME="伴唱".*DEFAULT=YES/);
    expect(b).toMatch(/NAME="原唱".*DEFAULT=NO/);

    const single = buildMasterPlaylist({ hasAccompany: false });
    expect(single).not.toContain('EXT-X-MEDIA');
    expect(single).toContain('#EXT-X-STREAM-INF:BANDWIDTH=2000000');
    expect(single.trim().endsWith('video.m3u8')).toBe(true);
  });
});
