import { useEffect, useState } from 'preact/hooks';
import type { RoomStore, RoomStoreState } from './store';

export function useRoomStore(store: RoomStore): RoomStoreState {
  const [value, setValue] = useState<RoomStoreState>(store.get());
  useEffect(() => {
    setValue(store.get());
    const unsubscribe = store.subscribe(() => setValue(store.get()));
    return unsubscribe;
  }, [store]);
  return value;
}
