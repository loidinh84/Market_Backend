const store = new Map();
const inFlight = new Map();
const MAX_CACHE_ENTRIES = 200;

export function getCached(key) {
  const entry = store.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    store.delete(key);
    return undefined;
  }
  return entry.value;
}

export function setCached(key, value, ttlMs) {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) return value;
  if (store.size >= MAX_CACHE_ENTRIES && !store.has(key)) {
    const oldestKey = store.keys().next().value;
    if (oldestKey !== undefined) store.delete(oldestKey);
  }
  store.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
  return value;
}

export function invalidateCache(key) {
  if (key === undefined) {
    store.clear();
    return;
  }
  store.delete(key);
}

/**
 * Đọc giá trị từ RAM cache theo TTL; gom các yêu cầu đồng thời trên cùng 1 key
 * thành 1 lần truy vấn DB duy nhất để giảm tải khi cold-start hoặc nhiều người vào cùng lúc.
 */
export async function getOrSetCache(key, ttlMs, loaderFn) {
  const hit = getCached(key);
  if (hit !== undefined) return hit;

  const pending = inFlight.get(key);
  if (pending) return pending;

  const promise = Promise.resolve()
    .then(() => loaderFn())
    .then((value) => {
      if (value !== undefined) {
        setCached(key, value, ttlMs);
      }
      return value;
    })
    .finally(() => {
      inFlight.delete(key);
    });

  inFlight.set(key, promise);
  return promise;
}
