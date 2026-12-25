import type { RoomSnapshot } from '../types';

export interface RoomStoreState {
  state: RoomSnapshot | null;
  connected: boolean;
}

export interface RoomStore {
  get(): RoomStoreState;
  setState(state: RoomSnapshot): void;
  setConnected(connected: boolean): void;
  subscribe(fn: () => void): () => void;
}

function shallowEqualSnapshot(current: RoomSnapshot | null, next: RoomSnapshot): boolean {
  if (current === next) return true;
  if (!current) return false;
  const currentKeys = Object.keys(current) as Array<keyof RoomSnapshot>;
  const nextKeys = Object.keys(next) as Array<keyof RoomSnapshot>;
  if (currentKeys.length !== nextKeys.length) return false;
  for (const key of currentKeys) {
    if (current[key] !== next[key]) return false;
  }
  return true;
}

export function createRoomStore(): RoomStore {
  let current: RoomStoreState = { state: null, connected: false };
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const fn of listeners) fn();
  };
  return {
    get: () => current,
    setState(state) {
      if (shallowEqualSnapshot(current.state, state)) return;
      current = { ...current, state };
      notify();
    },
    setConnected(connected) {
      if (current.connected === connected) return;
      current = { ...current, connected };
      notify();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

export const roomStore = createRoomStore();

export function reconnectDelay(attempt: number): number {
  return Math.min(10000, 1000 * 2 ** Math.min(attempt, 4));
}

export interface WebSocketLike {
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  close(): void;
}

export interface ConnectRoomSocketOptions {
  url?: string;
  createSocket?: (url: string) => WebSocketLike;
  schedule?: (fn: () => void, ms: number) => unknown;
  cancelSchedule?: (id: unknown) => void;
}

export function connectRoomSocket(store: RoomStore, opts: ConnectRoomSocketOptions = {}): () => void {
  const url = opts.url ?? `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const createSocket = opts.createSocket ?? ((u: string) => new WebSocket(u) as unknown as WebSocketLike);
  const schedule = opts.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancelSchedule =
    opts.cancelSchedule ?? ((id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>));

  let closed = false;
  let attempt = 0;
  let currentSocket: WebSocketLike | null = null;
  let lastSocket: WebSocketLike | null = null;
  let timer: unknown = null;

  const scheduleReconnect = () => {
    if (closed || timer !== null) return;
    const delay = reconnectDelay(attempt);
    attempt = Math.min(attempt + 1, 10);
    timer = schedule(() => {
      timer = null;
      if (!closed) connect();
    }, delay);
  };

  const connect = () => {
    if (closed) return;
    const socket = createSocket(url);
    currentSocket = socket;
    lastSocket = socket;
    socket.onopen = () => {
      if (socket !== currentSocket) return;
      attempt = 0;
      store.setConnected(true);
    };
    socket.onmessage = (event) => {
      if (socket !== currentSocket) return;
      try {
        const msg = JSON.parse(String(event.data));
        if (msg && msg.type === 'state' && msg.state) {
          store.setState(msg.state as RoomSnapshot);
          store.setConnected(true);
        }
      } catch {
        /* ignore malformed messages */
      }
    };
    const handleClose = () => {
      if (socket !== currentSocket) return;
      currentSocket = null;
      store.setConnected(false);
      scheduleReconnect();
    };
    socket.onclose = handleClose;
    socket.onerror = handleClose;
  };

  connect();

  return () => {
    closed = true;
    if (timer !== null) {
      cancelSchedule(timer);
      timer = null;
    }
    const socket = currentSocket ?? lastSocket;
    currentSocket = null;
    lastSocket = null;
    if (socket) {
      socket.onopen = null;
      socket.onmessage = null;
      socket.onclose = null;
      socket.onerror = null;
      try {
        socket.close();
      } catch {
        /* ignore */
      }
    }
  };
}
