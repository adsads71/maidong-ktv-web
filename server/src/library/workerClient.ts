import { Worker } from 'node:worker_threads';

export interface LibraryWorker {
  call<T>(method: string, params?: unknown): Promise<T>;
  close(): Promise<void>;
}

export function spawnLibraryWorker(): LibraryWorker {
  const entry = new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);
  const worker = new Worker(entry);
  let nextId = 1;
  let closed = false;
  const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();

  const failAll = (error: Error) => {
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };

  worker.on('message', (msg: { id: number; result?: unknown; error?: string }) => {
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.error !== undefined) p.reject(new Error(msg.error));
    else p.resolve(msg.result);
  });
  worker.on('error', (err) => failAll(err instanceof Error ? err : new Error(String(err))));
  worker.on('exit', (code) => failAll(new Error(`library worker exited (${code})`)));

  return {
    call<T>(method: string, params?: unknown): Promise<T> {
      if (closed) return Promise.reject(new Error('library worker is closed'));
      return new Promise<T>((resolve, reject) => {
        const id = nextId;
        nextId += 1;
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, method, params });
      });
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      failAll(new Error('library worker is closed'));
      await worker.terminate();
    },
  };
}
