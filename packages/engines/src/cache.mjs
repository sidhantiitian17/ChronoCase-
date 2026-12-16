// A small in-process cache for results that are slow to build but cheap to version.
// get(key, version, build) returns the cached value while the version is unchanged,
// shares one build between concurrent callers, and never keeps a failed build.
export class VersionedCache {
  constructor({ max = 64, ttlMs = 10 * 60_000, now = () => Date.now() } = {}) {
    this.max = max;
    this.ttlMs = ttlMs;
    this.now = now;
    this.entries = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key, version, build) {
    const hit = this.entries.get(key);
    if (hit && hit.version === version && this.now() - hit.at < this.ttlMs) {
      this.entries.delete(key);
      this.entries.set(key, hit); // most recently used last
      this.hits += 1;
      return hit.value;
    }
    this.misses += 1;
    const value = Promise.resolve().then(build);
    const entry = { version, value, at: this.now() };
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value);
    value.catch(() => { if (this.entries.get(key) === entry) this.entries.delete(key); });
    return value;
  }

  clear() { this.entries.clear(); }
}
