import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('uses defaults', () => {
    const c = loadConfig({});
    expect(c.port).toBe(8080);
    expect(c.host).toBe('0.0.0.0');
    expect(c.cacheMaxBytes).toBe(5 * 1024 ** 3);
    expect(c.libraryTtlDays).toBe(30);
    expect(c.dataDir.endsWith('data')).toBe(true);
    expect(c.staticDir.replace(/\\/g, '/').endsWith('web/dist')).toBe(true);
  });
  it('reads env overrides', () => {
    const c = loadConfig({ PORT: '9001', HOST: '127.0.0.1', DATA_DIR: '/x', STATIC_DIR: '/srv/ui', KTV_CACHE_MAX_GB: '0.5', KTV_LIBRARY_SYNC_TTL_DAYS: '7' });
    expect(c).toMatchObject({ port: 9001, host: '127.0.0.1', dataDir: '/x', staticDir: '/srv/ui', cacheMaxBytes: Math.floor(0.5 * 1024 ** 3), libraryTtlDays: 7 });
  });
  it('falls back to defaults on invalid numbers', () => {
    const c = loadConfig({ PORT: 'abc', KTV_CACHE_MAX_GB: '-1', KTV_LIBRARY_SYNC_TTL_DAYS: '0' });
    expect(c.port).toBe(8080);
    expect(c.cacheMaxBytes).toBe(5 * 1024 ** 3);
    expect(c.libraryTtlDays).toBe(30);
  });
});
