import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StreamCache } from './cache.js';

describe('StreamCache', () => {
  it('evicts least-recently-used done songs except protected and removes incomplete', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-'));
    const cache = new StreamCache(root, 15);
    for (const m of ['a', 'b', 'c']) {
      fs.mkdirSync(cache.dirFor(m));
      fs.writeFileSync(path.join(cache.dirFor(m), 'v_00000.ts'), Buffer.alloc(10));
      cache.markDone(m);
    }
    const t = Date.now() / 1000;
    fs.utimesSync(cache.dirFor('a'), t - 300, t - 300);
    fs.utimesSync(cache.dirFor('b'), t - 200, t - 200);
    fs.utimesSync(cache.dirFor('c'), t - 100, t - 100);
    expect(cache.totalBytes()).toBe(30);
    cache.evictIfNeeded('c');
    expect(cache.hasDone('a')).toBe(false);
    expect(cache.hasDone('b')).toBe(false);
    expect(cache.hasDone('c')).toBe(true);
    expect(cache.totalBytes()).toBe(10);

    fs.mkdirSync(cache.dirFor('partial'));
    fs.mkdirSync(cache.dirFor('keepme'));
    cache.cleanupIncomplete('keepme');
    expect(fs.existsSync(cache.dirFor('partial'))).toBe(false);
    expect(fs.existsSync(cache.dirFor('keepme'))).toBe(true);
  });

  it('touch refreshes access time used by eviction', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cache-'));
    const cache = new StreamCache(root, 15);
    for (const m of ['a', 'b']) {
      fs.mkdirSync(cache.dirFor(m));
      fs.writeFileSync(path.join(cache.dirFor(m), 'v_00000.ts'), Buffer.alloc(10));
      cache.markDone(m);
    }
    const t = Date.now() / 1000;
    fs.utimesSync(cache.dirFor('a'), t - 300, t - 300);
    fs.utimesSync(cache.dirFor('b'), t - 200, t - 200);
    cache.touch('a');
    cache.evictIfNeeded();
    expect(cache.hasDone('a')).toBe(true);
    expect(cache.hasDone('b')).toBe(false);
  });
});
