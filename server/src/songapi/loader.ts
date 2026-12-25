import fs from 'node:fs';
import vm from 'node:vm';
import type { AndroidBridge } from './bridge.js';

export interface KtvApiInstance {
  mac: string;
  sn: string;
  token: string;
  regenerateDevice(): void;
  getSongUrl(musicno: string, resolution?: string, h265?: boolean): Promise<string | null>;
}

export interface KtvApiModule {
  KtvApi: new (opts: Record<string, unknown>) => KtvApiInstance;
  CONFIG: Record<string, any>;
}

/**
 * Runs the upstream ES5 ktv_api.js in an isolated vm context.
 * `window` is left undefined so the IIFE's `global` is the sandbox itself: KtvApi / KtvApiConfig
 * and the `android` bridge all live on the same object.
 */
export function loadKtvApi(opts: { jsPath: string; android: AndroidBridge }): KtvApiModule {
  const code = fs.readFileSync(opts.jsPath, 'utf8');
  const sandbox: Record<string, unknown> = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    module: { exports: {} },
    exports: {},
    android: opts.android,
  };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: opts.jsPath });
  return {
    KtvApi: sandbox.KtvApi as KtvApiModule['KtvApi'],
    CONFIG: sandbox.KtvApiConfig as Record<string, any>,
  };
}
