export interface Arrivals<Key> {
  waitFor(key: Key, timeoutMs: number): Promise<boolean>;
  arrive(key: Key): void;
}

// Several callers may wait for the same key at once; each one is woken, or told false when its time runs out.
export function createArrivals<Key>(): Arrivals<Key> {
  const waiters = new Map<Key, Set<() => void>>();
  const remove = (key: Key, wake: () => void): void => {
    const set = waiters.get(key);
    set?.delete(wake);
    if (set?.size === 0) waiters.delete(key);
  };
  return {
    waitFor: (key, timeoutMs) =>
      new Promise((resolve) => {
        const wake = (): void => {
          clearTimeout(timer);
          resolve(true);
        };
        const timer = setTimeout(() => {
          remove(key, wake);
          resolve(false);
        }, timeoutMs);
        waiters.set(key, (waiters.get(key) ?? new Set()).add(wake));
      }),
    arrive(key) {
      const set = waiters.get(key);
      waiters.delete(key);
      set?.forEach((wake) => {
        wake();
      });
    },
  };
}
