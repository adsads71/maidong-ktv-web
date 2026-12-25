import type { FastifyInstance } from 'fastify';
import websocket from '@fastify/websocket';
import type { WebSocket } from 'ws';
import type { LibraryService } from './library/service.js';
import type { Room } from './room/room.js';

export interface Realtime {
  broadcastState(): void;
  close(): Promise<void>;
}

export function registerRealtime(
  app: FastifyInstance,
  deps: { room: Room; library: LibraryService },
): Realtime {
  const clients = new Set<WebSocket>();

  const stateMessage = (): string => JSON.stringify({ type: 'state', state: deps.room.snapshot() });

  const broadcastState = (): void => {
    const payload = stateMessage();
    for (const client of clients) {
      if (client.readyState !== 1) continue;
      try {
        client.send(payload);
      } catch {
        /* ignore broken clients */
      }
    }
  };

  app.register(websocket);
  app.register(async (instance) => {
    instance.get('/ws', { websocket: true }, (socket) => {
      clients.add(socket);
      try {
        socket.send(stateMessage());
      } catch {
        /* ignore */
      }
      socket.on('close', () => clients.delete(socket));
      socket.on('error', () => clients.delete(socket));
    });
  });

  const unsubscribeRoom = deps.room.subscribe(() => broadcastState());
  const unsubscribeLibrary = deps.library.onChange(() => broadcastState());
  const pingTimer = setInterval(() => {
    for (const client of clients) {
      try {
        client.ping();
      } catch {
        /* ignore */
      }
    }
  }, 30_000);
  pingTimer.unref?.();

  return {
    broadcastState,
    async close(): Promise<void> {
      clearInterval(pingTimer);
      unsubscribeRoom();
      unsubscribeLibrary();
      for (const client of clients) {
        try {
          client.terminate();
        } catch {
          /* ignore */
        }
      }
      clients.clear();
    },
  };
}
