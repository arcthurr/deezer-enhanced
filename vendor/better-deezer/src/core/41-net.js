/*
 * Network for the recommendation engine: one request queue per host, with a
 * rate limit, a timeout, retries with backoff, and a JSON cache with a time to
 * live in IndexedDB (store "cache", see 40-idb.js).
 *
 *   const data = await BD.net.json(url, { ttl: BD.net.TTL.top })
 *   // data, or null when the API says "not found" (also cached, 7 days)
 *
 * Only the hosts below may be called (docs/privacy.md lists them). MetaBrainz
 * hosts are refused unless the user turned ListenBrainz on (Settings ›
 * Recommendations): with the option off, not a single request goes there.
 * Requests never carry cookies (credentials: "omit").
 */
BD.net = {
  DAY: 86400000,
  get TTL() {
    const d = this.DAY;
    return { similar: 30 * d, top: 7 * d, radio: 1 * d, albums: 3 * d, search: 7 * d, forever: Infinity, notFound: 7 * d };
  },

  /**
   * Per-host policy. rate = requests per second refilled, burst = bucket size.
   * `headers: true` follows X-RateLimit-Remaining / X-RateLimit-Reset-In (ListenBrainz).
   * `retries` (default 2) on network errors, 429 and 5xx.
   * Deezer's real limit is unverified (about 50 per 5 s is often quoted): stay well below.
   */
  hosts: {
    "api.deezer.com": { rate: 10, burst: 20 },
    "musicbrainz.org": { rate: 1, burst: 1, metabrainz: true, retries: 0 }, // busy = skip, never wait
    "api.listenbrainz.org": { rate: 5, burst: 10, headers: true, metabrainz: true },
    "labs.api.listenbrainz.org": { rate: 5, burst: 10, headers: true, metabrainz: true }
  },

  stats: { requests: {}, cacheHits: 0, memoryHits: 0, errors: 0, retries: 0 },
  memory: new Map(), // url -> { at, ttl, data } (this page load only)
  inflight: new Map(), // url -> Promise
  buckets: {}, // host -> { tokens, last, until, chain }

  /** Overridable in tests. */
  fetch: (...args) => fetch(...args),
  now: () => Date.now(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),

  metabrainzAllowed: () => BD.settings.get("reco:listenbrainz", false) === true,

  policy(url) {
    let host;
    try {
      host = new URL(url).hostname;
    } catch {
      throw new Error(`bad URL: ${url}`);
    }
    const p = this.hosts[host];
    if (!p) throw new Error(`host not allowed: ${host}`);
    if (p.metabrainz && !this.metabrainzAllowed()) throw new Error(`ListenBrainz is off: ${host} not called`);
    return { host, ...p };
  },

  /** Wait for a token of the host's bucket. Calls are serialized per host. */
  slot(p) {
    const b = (this.buckets[p.host] ||= { tokens: p.burst, last: this.now(), until: 0, chain: Promise.resolve() });
    const take = async () => {
      for (;;) {
        const now = this.now();
        if (b.until > now) {
          await this.sleep(b.until - now);
          continue;
        }
        b.tokens = Math.min(p.burst, b.tokens + ((now - b.last) / 1000) * p.rate);
        b.last = now;
        if (b.tokens >= 1) {
          b.tokens -= 1;
          return;
        }
        await this.sleep(Math.ceil(((1 - b.tokens) / p.rate) * 1000));
      }
    };
    const next = b.chain.then(take, take);
    b.chain = next.catch(() => {});
    return next;
  },

  async readCache(url) {
    const m = this.memory.get(url);
    if (m && this.now() - m.at < m.ttl) {
      this.stats.memoryHits++;
      return m;
    }
    try {
      const c = await BD.idb.get("cache", url);
      if (c && this.now() - c.at < c.ttl) {
        this.memory.set(url, c);
        this.stats.cacheHits++;
        return c;
      }
    } catch {
      /* no IndexedDB: memory cache only */
    }
    return null;
  },

  writeCache(url, data, ttl) {
    const entry = { key: url, at: this.now(), ttl, data };
    this.memory.set(url, entry);
    BD.idb.put("cache", entry).catch(() => {});
  },

  /** JSON from an allowed host, through the cache. null = not found. */
  json(url, { ttl = this.TTL.top, fresh = false } = {}) {
    const p = this.policy(url); // throws before any request for a refused host
    if (this.inflight.has(url)) return this.inflight.get(url);
    const job = (async () => {
      if (!fresh) {
        const hit = await this.readCache(url);
        if (hit) return hit.data;
      }
      const { data, notFound } = await this.request(url, p);
      this.writeCache(url, data, notFound ? this.TTL.notFound : ttl);
      return data;
    })();
    this.inflight.set(url, job);
    job.finally(() => this.inflight.delete(url)).catch(() => {});
    return job;
  },

  async request(url, p, attempt = 0) {
    await this.slot(p);
    this.stats.requests[p.host] = (this.stats.requests[p.host] || 0) + 1;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    let res, body;
    try {
      res = await this.fetch(url, { credentials: "omit", signal: ctrl.signal, headers: { Accept: "application/json" } });
      if (p.headers) this.followHeaders(p, res);
      if (res.status === 404) return { data: null, notFound: true };
      if (res.status === 429 || res.status >= 500) throw Object.assign(new Error(`HTTP ${res.status}`), { retry: true });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      body = await res.json();
    } catch (err) {
      clearTimeout(timer);
      const retry = err.retry || err.name === "AbortError" || err instanceof TypeError;
      if (retry && attempt < (p.retries ?? 2)) {
        this.stats.retries++;
        await this.sleep(1000 * 3 ** attempt);
        return this.request(url, p, attempt + 1);
      }
      this.stats.errors++;
      throw err;
    }
    clearTimeout(timer);
    // api.deezer.com answers 200 with { error: { code } }: 800 = no data, 4 = quota.
    const code = body?.error?.code;
    if (code === 800 || code === 801 || code === 803) return { data: null, notFound: true };
    if (code === 4 || code === 700) {
      if (attempt < 2) {
        this.stats.retries++;
        await this.sleep(2000 * (attempt + 1));
        return this.request(url, p, attempt + 1);
      }
      this.stats.errors++;
      throw new Error(`API quota (${code})`);
    }
    if (body?.error) {
      this.stats.errors++;
      throw new Error(`API error ${code ?? ""} ${body.error.message || body.error.type || ""}`.trim());
    }
    return { data: body, notFound: false };
  },

  /** ListenBrainz: when the window is used up, pause the host until it resets. */
  followHeaders(p, res) {
    const remaining = Number(res.headers?.get?.("X-RateLimit-Remaining"));
    const resetIn = Number(res.headers?.get?.("X-RateLimit-Reset-In"));
    if (Number.isFinite(remaining) && remaining <= 1 && Number.isFinite(resetIn)) {
      this.buckets[p.host].until = this.now() + (resetIn + 0.5) * 1000;
    }
  },

  /** Drop the API cache (Settings › Recommendations › Erase). */
  async clear() {
    this.memory.clear();
    await BD.idb.clear("cache").catch(() => {});
  },

  resetStats() {
    this.stats = { requests: {}, cacheHits: 0, memoryHits: 0, errors: 0, retries: 0 };
  }
};
