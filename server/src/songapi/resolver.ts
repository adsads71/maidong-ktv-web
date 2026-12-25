import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AndroidBridge } from './bridge.js';
import { loadKtvApi, type KtvApiInstance, type KtvApiModule } from './loader.js';

export const FIXED_DEVICE_SN = '2d7bb4a7d7f8';

export interface DeviceIdentity {
  mac: string;
  sn: string;
}

export interface SongResolver {
  readonly api: KtvApiInstance;
  resolve(musicno: string, resolution?: string, h265?: boolean): Promise<string | null>;
}

export interface CreateResolverOptions {
  identity: DeviceIdentity;
  bridge: AndroidBridge;
  jsPath?: string;
  mod?: KtvApiModule;
}

const DEFAULT_JS_PATH = fileURLToPath(new URL('./ktv_api.js', import.meta.url));

/**
 * Loads the persistent device identity from `<dataDir>/device.json`.
 * `sn` is always the fixed upstream value; `mac` is a random 12-hex id created once.
 */
export function loadOrCreateDeviceIdentity(dataDir: string): DeviceIdentity {
  const file = path.join(dataDir, 'device.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { mac?: unknown };
    if (parsed && typeof parsed.mac === 'string' && /^[0-9a-f]{12}$/.test(parsed.mac)) {
      return { mac: parsed.mac, sn: FIXED_DEVICE_SN };
    }
  } catch {
    /* missing or invalid, regenerate below */
  }
  const mac = crypto.randomBytes(6).toString('hex');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ mac, sn: FIXED_DEVICE_SN }));
  return { mac, sn: FIXED_DEVICE_SN };
}

/** Mirrors the upstream bridge: maxDeviceRetries 0 and regenerateDevice pins the identity. */
export function createPinnedApi(mod: KtvApiModule, identity: DeviceIdentity): KtvApiInstance {
  const api = new mod.KtvApi({ mac: identity.mac, sn: identity.sn, maxDeviceRetries: 0, debug: false });
  const originalRegenerate = api.regenerateDevice.bind(api);
  api.regenerateDevice = () => {
    originalRegenerate();
    api.mac = identity.mac;
    api.sn = identity.sn;
  };
  return api;
}

export function createSongResolver(opts: CreateResolverOptions): SongResolver {
  const mod = opts.mod ?? loadKtvApi({ jsPath: opts.jsPath ?? DEFAULT_JS_PATH, android: opts.bridge });
  mod.CONFIG.VER = '2.0';
  mod.CONFIG.VN = '4.1.3.03281430';
  const api = createPinnedApi(mod, opts.identity);

  return {
    api,
    async resolve(musicno, resolution = '720', h265 = false) {
      if (!musicno) return null;
      const url = await api.getSongUrl(musicno, resolution, h265);
      if (typeof url !== 'string' || !url) return null;
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
      } catch {
        return null;
      }
      return url;
    },
  };
}
