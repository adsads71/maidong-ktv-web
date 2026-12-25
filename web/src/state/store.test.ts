import { describe, expect, it, vi } from 'vitest';
import { createRoomStore, connectRoomSocket, reconnectDelay } from './store';
import type { RoomSnapshot } from '../types';

class FakeSocket {
  onopen: any = null;
  onmessage: any = null;
  onclose: any = null;
  onerror: any = null;
  closed = false;
  constructor(public url: string) {}
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.({});
  }
  message(data: unknown) {
    this.onmessage?.({ data: JSON.stringify(data) });
  }
  drop() {
    this.onclose?.({});
  }
}

const snapshot = (v: number) => ({ stateVersion: v }) as RoomSnapshot;

describe('room store', () => {
  it('notifies subscribers and skips identical updates', () => {
    const store = createRoomStore();
    const fn = vi.fn();
    store.subscribe(fn);
    store.setState(snapshot(1));
    expect(fn).toHaveBeenCalledTimes(1);
    store.setState(snapshot(1));
    expect(fn).toHaveBeenCalledTimes(1);
    expect(store.get().state).toEqual(snapshot(1));
  });

  it('reconnects with backoff and ignores stale socket events after reconnect', () => {
    const store = createRoomStore();
    const sockets: FakeSocket[] = [];
    const timers: Array<() => void> = [];
    connectRoomSocket(store, {
      url: 'ws://test/ws',
      createSocket: (u) => {
        const s = new FakeSocket(u);
        sockets.push(s);
        return s;
      },
      schedule: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      cancelSchedule: () => {},
    });
    expect(sockets).toHaveLength(1);
    expect(sockets[0]!.url).toBe('ws://test/ws');
    sockets[0]!.open();
    expect(store.get().connected).toBe(true);
    sockets[0]!.message({ type: 'state', state: snapshot(1) });
    expect(store.get().state).toEqual(snapshot(1));

    sockets[0]!.drop();
    expect(store.get().connected).toBe(false);
    timers.shift()!();
    expect(sockets).toHaveLength(2);
    sockets[1]!.open();
    sockets[1]!.message({ type: 'state', state: snapshot(2) });
    expect(store.get()).toMatchObject({ connected: true, state: snapshot(2) });

    sockets[0]!.drop(); // stale event must be ignored
    expect(store.get().connected).toBe(true);
    expect(timers).toHaveLength(0);

    expect([reconnectDelay(0), reconnectDelay(1), reconnectDelay(3), reconnectDelay(10)]).toEqual([
      1000, 2000, 8000, 10000,
    ]);
  });

  it('stops reconnecting after disconnect() is called', () => {
    const store = createRoomStore();
    const sockets: FakeSocket[] = [];
    const timers: Array<() => void> = [];
    const disconnect = connectRoomSocket(store, {
      url: 'ws://test/ws',
      createSocket: (u) => {
        const s = new FakeSocket(u);
        sockets.push(s);
        return s;
      },
      schedule: (fn) => {
        timers.push(fn);
        return timers.length;
      },
      cancelSchedule: () => {},
    });
    sockets[0]!.drop();
    expect(timers).toHaveLength(1);
    disconnect();
    expect(sockets[0]!.closed).toBe(true);
    timers.shift()!();
    expect(sockets).toHaveLength(1);
  });
});
