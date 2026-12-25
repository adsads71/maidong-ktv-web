import { parentPort } from 'node:worker_threads';
import { handleWorkerMethod, type WorkerState } from './workerHandlers.js';

const state: WorkerState = { db: null };

if (parentPort) {
  parentPort.on('message', (msg: { id: number; method: string; params?: unknown }) => {
    try {
      const result = handleWorkerMethod(state, msg.method, msg.params);
      parentPort!.postMessage({ id: msg.id, result });
    } catch (err) {
      parentPort!.postMessage({ id: msg.id, error: err instanceof Error ? err.message : String(err) });
    }
  });
}
