/**
 * Lightweight keyed async mutex.
 *
 * Serializes asynchronous read-modify-write critical sections sharing the
 * same logical key (e.g. chrome.storage.local index arrays or saved scripts)
 * in strict FIFO order without blocking unrelated keys.
 */

const locks = new Map<string, Promise<unknown>>();

export async function withKeyLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => next);
  locks.set(key, tail);

  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (locks.get(key) === tail) {
      locks.delete(key);
    }
  }
}
