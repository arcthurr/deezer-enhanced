/*
 * Recommendation engine, the pure part: profile, ranking features, score,
 * diversity re-ranking, online learning and the bandit over generators.
 * No DOM, no network, no storage: everything comes in as arguments, so it runs
 * in Node too (test/reco-kit.mjs, npm run reco:eval).
 * Study: docs/recommandation.md § 4.2 (profile), § 4.5 (score), § 4.6 (re-rank).
 */
BD.recoEngine = {
  DAY: 86400000,
  HALF_SHORT: 60, // days
  HALF_LONG: 730,

  /** Time-of-day slot × weekday / weekend: "evening-we". */
  bucket(hour, weekday) {
    const slot = hour >= 5 && hour < 11 ? "morning" : hour >= 11 && hour < 18 ? "day" : hour >= 18 && hour < 23 ? "evening" : "night";
    return `${slot}-${weekday === 0 || weekday === 6 ? "we" : "wd"}`;
  },

  /** Signal of one log record, before the replay bonus (study § 4.1). */
  signal(r) {
    if (r.endReason === "seed-like") return 3;
    let w = 0;
    if (r.endReason === "complete") w = 1;
    else if (r.endReason === "skip") w = r.listened < 30 ? -1.5 : -0.3;
    else if (r.endReason === "stop") w = r.listened >= 30 ? 0.3 : 0;
    if (r.liked) w += 3;
    return w;
  },

  /** Does this record count as a positive / negative example (learning, bandit)? */
  outcome(r) {
    if (r.liked || r.endReason === "complete") return 1;
    if (r.endReason === "skip" && r.listened < 30) return 0;
    return null;
  },

  /**
   * The profile, from all log records (any order). Small and fast: one pass.
   *   artists  Map id -> { id, name, short, long, aff, pos, plays, recent, last, ctx: { bucket: w } }
   *   tracks   Map id -> { id, artistId, artist, title, duration, explicit, plays, completes, skips, liked, last, firstPositive }
   *   ctxTotal { bucket: positive weight }, posTotal: positive weight, count
   */
  profile(records, now = Date.now()) {
    const artists = new Map();
    const tracks = new Map();
    const ctxTotal = {};
    let posTotal = 0;
    const sorted = records.slice().sort((a, b) => a.startedAt - b.startedAt);
    for (const r of sorted) {
      if (!r.trackId || !r.artistId) continue;
      let t = tracks.get(r.trackId);
      if (!t) {
        t = { id: r.trackId, artistId: r.artistId, artist: r.artist, title: r.title, duration: r.duration, explicit: r.explicit, rank: r.rank, albumId: r.albumId, isrc: r.isrc || "", plays: 0, completes: 0, skips: 0, liked: false, last: 0, lastComplete: 0, firstPositive: 0 };
        tracks.set(r.trackId, t);
      }
      if (r.isrc && !t.isrc) t.isrc = r.isrc;
      let w = this.signal(r);
      // Played again to the end within 7 days of the last full play: +1.5.
      if (r.endReason === "complete" && t.lastComplete && r.startedAt - t.lastComplete < 7 * this.DAY) w += 1.5;
      const seed = r.endReason === "seed-like";
      if (!seed) {
        t.plays++;
        t.last = Math.max(t.last, r.startedAt);
      }
      if (r.endReason === "complete") {
        t.completes++;
        t.lastComplete = r.startedAt;
      }
      if (r.endReason === "skip" && r.listened < 30) t.skips++;
      if (r.liked || seed) t.liked = true;
      if (w > 0 && !t.firstPositive) t.firstPositive = r.startedAt;

      let a = artists.get(r.artistId);
      if (!a) {
        a = { id: r.artistId, name: r.artist, short: 0, long: 0, aff: 0, pos: 0, plays: 0, recent: 0, last: 0, ctx: {} };
        artists.set(r.artistId, a);
      }
      const age = Math.max(0, (now - r.startedAt) / this.DAY);
      a.short += w * 0.5 ** (age / this.HALF_SHORT);
      a.long += w * 0.5 ** (age / this.HALF_LONG);
      if (!seed) {
        a.plays++;
        a.last = Math.max(a.last, r.startedAt);
        if (age < 14) a.recent++;
      }
      if (w > 0) {
        a.pos += w;
        posTotal += w;
        const b = this.bucket(r.hour ?? new Date(r.startedAt).getHours(), r.weekday ?? new Date(r.startedAt).getDay());
        a.ctx[b] = (a.ctx[b] || 0) + w;
        ctxTotal[b] = (ctxTotal[b] || 0) + w;
      }
    }
    for (const a of artists.values()) a.aff = 0.6 * a.short + 0.4 * a.long;
    return { artists, tracks, ctxTotal, posTotal, count: records.length, now };
  },

  /** Artists with a positive affinity, best first. */
  topArtists(profile, n = 20) {
    return [...profile.artists.values()].filter((a) => a.aff > 0).sort((a, b) => b.aff - a.aff).slice(0, n);
  },

  /** -1..1: how much more this artist is played in this context than overall. */
  contextFit(profile, artistId, bucket) {
    const a = profile.artists.get(String(artistId));
    const total = profile.ctxTotal[bucket] || 0;
    if (!a || a.pos <= 0 || total < 10 || profile.posTotal <= 0) return 0;
    const inCtx = (a.ctx[bucket] || 0) / total;
    const overall = a.pos / profile.posTotal;
    return Math.max(-1, Math.min(1, (inCtx - overall) / Math.max(overall, 0.01)));
  },

  isKnown(profile, artistId) {
    const a = profile.artists.get(String(artistId));
    return Boolean(a && a.pos > 0);
  },

  FEATURES: ["artist", "tags", "conv", "novelty", "context", "pop", "fatigue", "played", "cooc"],

  /** Feature vector of a candidate (all about -1..1). */
  features(c, profile, ctx) {
    const a = profile.artists.get(String(c.track.artistId));
    const t = profile.tracks.get(String(c.track.id));
    const rank = Number(c.track.rank) || 0;
    return {
      artist: a ? Math.tanh(a.aff / 4) : 0,
      tags: c.tags || 0,
      conv: Math.min(1, Math.max(0, ((ctx.convergence?.get(String(c.track.artistId)) || 1) - 1) / 2)),
      novelty: !this.isKnown(profile, c.track.artistId) ? 1 : t ? 0 : 0.4,
      context: this.contextFit(profile, c.track.artistId, ctx.bucket),
      pop: rank > 0 ? Math.min(1, Math.log10(rank) / 6) : 0.3,
      fatigue: a ? 1 - Math.exp(-a.recent / 8) : 0,
      played: t ? t.plays / (t.plays + 2) : 0,
      // Shares playlists with the artists you love (your own playlists, logged in).
      cooc: ctx.cooc?.get(String(c.track.artistId)) || 0
    };
  },

  /**
   * Hand-set weights (study § 4.5). `discovery` 0..1 is the Familiar ↔ Discovery
   * slider: it moves the novelty and popularity weights.
   */
  weights(discovery = 0.3, kind = "foryou") {
    const w = { artist: 1.2, tags: 0.5, conv: 0.5, novelty: -0.6 + 1.6 * discovery, context: 0.4, pop: 0.4 - 0.5 * discovery, fatigue: -0.8, played: -0.6, cooc: 0.4 };
    if (kind === "rediscover") Object.assign(w, { played: 0.6, novelty: -1, fatigue: -1.2 });
    return w;
  },

  /**
   * Score = Σ (hand weight + learned weight) × feature. The learned part only
   * counts after `model.minEvents` mix-sourced reactions (V2).
   */
  score(f, w, model) {
    const learned = model && model.n >= (model.minEvents ?? 20) ? model.w : null;
    let s = model && learned ? model.bias || 0 : 0;
    for (const k of this.FEATURES) s += ((w[k] || 0) + (learned ? learned[k] || 0 : 0)) * (f[k] || 0);
    return s;
  },

  /**
   * Re-rank for diversity (study § 4.6): at most 2 tracks per artist in any 20,
   * never the same artist twice in a row, about `target` share of discoveries,
   * never 3 discoveries in a row in the first 10 tracks, and each generator
   * within its quota (bandit). Constraints relax only when nothing else fits.
   * `cands` are { track, generator, score, discovery }, any order.
   */
  arrange(cands, { n = 50, target = 0.3, quotas = null, perArtist = 2, early = 10, first = null } = {}) {
    const pool = cands.filter((c) => c !== first).sort((a, b) => b.score - a.score);
    const out = first ? [first] : []; // `first`: forced opener (an artist mix starts with the artist)
    const used = first ? { [first.generator]: 1 } : {};
    let discoveries = first?.discovery ? 1 : 0;
    const fits = (c, level) => {
      const pos = out.length;
      const last = out[pos - 1];
      if (last && last.track.artistId === c.track.artistId) return false;
      if (level < 3) {
        const recent = out.slice(Math.max(0, pos - 19)).filter((x) => x.track.artistId === c.track.artistId).length;
        if (recent >= perArtist) return false;
      }
      if (level < 2 && pos < early && c.discovery && last?.discovery && out[pos - 2]?.discovery) return false;
      if (level < 1 && quotas && (used[c.generator] || 0) >= (quotas[c.generator] ?? Infinity)) return false;
      return true;
    };
    while (out.length < n && pool.length) {
      const wantDiscovery = discoveries < target * (out.length + 1) - 0.5 ? true : discoveries > target * (out.length + 1) + 0.5 ? false : null;
      let pick = -1;
      // The familiar / discovery balance first (even over the bandit's quotas), then anything that fits.
      if (wantDiscovery !== null) for (let level = 0; level <= 1 && pick < 0; level++) pick = pool.findIndex((c) => c.discovery === wantDiscovery && fits(c, level));
      for (let level = 0; level <= 3 && pick < 0; level++) pick = pool.findIndex((c) => fits(c, level));
      if (pick < 0) break; // only the same artist as the previous track is left
      const [c] = pool.splice(pick, 1);
      out.push(c);
      used[c.generator] = (used[c.generator] || 0) + 1;
      if (c.discovery) discoveries++;
    }
    return out;
  },

  // ---------- taste clusters ("daily mixes") ----------
  /**
   * Group your top artists by taste. Two artists are linked when one is in the
   * other's related list, or when their related lists share at least `overlap`
   * artists. Weighted label propagation (deterministic: heaviest artists first),
   * then clusters smaller than `minSize` join the one they share most related
   * artists with. Returns up to `max` clusters, heaviest first:
   *   [{ artists: [{ id, name, weight }], weight }]
   */
  clusterArtists(artists, related, { max = 6, minSize = 2, overlap = 3, rounds = 12 } = {}) {
    const ids = artists.map((a) => a.id);
    const byId = new Map(artists.map((a) => [a.id, a]));
    const rel = new Map(ids.map((id) => [id, new Set(related.get(id) || [])]));
    const shared = (a, b) => {
      let n = 0;
      for (const x of rel.get(a)) if (rel.get(b).has(x)) n++;
      return n;
    };
    const edges = new Map(ids.map((id) => [id, new Map()]));
    for (let i = 0; i < ids.length; i++)
      for (let j = i + 1; j < ids.length; j++) {
        const a = ids[i];
        const b = ids[j];
        const direct = rel.get(a).has(b) || rel.get(b).has(a);
        const common = shared(a, b);
        if (!direct && common < overlap) continue;
        const w = (direct ? 2 : 0) + common / 5;
        edges.get(a).set(b, w);
        edges.get(b).set(a, w);
      }
    const label = new Map(ids.map((id) => [id, id]));
    const order = artists.slice().sort((x, y) => y.weight - x.weight).map((a) => a.id);
    for (let r = 0; r < rounds; r++) {
      let changed = false;
      for (const id of order) {
        const votes = new Map();
        for (const [n, w] of edges.get(id)) votes.set(label.get(n), (votes.get(label.get(n)) || 0) + w * (byId.get(n).weight || 1));
        if (!votes.size) continue;
        const best = [...votes].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
        if (best !== label.get(id) && (votes.get(best) || 0) > (votes.get(label.get(id)) || 0)) {
          label.set(id, best);
          changed = true;
        }
      }
      if (!changed) break;
    }
    let groups = new Map();
    for (const id of ids) groups.set(label.get(id), [...(groups.get(label.get(id)) || []), id]);
    // Small groups join the group they share most related artists with (if any).
    const big = () => [...groups.entries()].filter(([, m]) => m.length >= minSize);
    for (const [key, members] of [...groups.entries()].filter(([, m]) => m.length < minSize)) {
      let best = null;
      let score = 0;
      for (const [k, m] of big()) {
        const sc = members.reduce((s, a) => s + m.reduce((t, b) => t + shared(a, b) + (rel.get(a).has(b) || rel.get(b).has(a) ? 3 : 0), 0), 0);
        if (sc > score) (best = k), (score = sc);
      }
      if (best) {
        groups.get(best).push(...members);
        groups.delete(key);
      }
    }
    return [...groups.values()]
      .filter((m) => m.length >= minSize)
      .map((m) => {
        const list = m.map((id) => byId.get(id)).sort((a, b) => b.weight - a.weight);
        return { artists: list, weight: list.reduce((s, a) => s + a.weight, 0) };
      })
      .sort((a, b) => b.weight - a.weight)
      .slice(0, max);
  },

  // ---------- online learning (V2) ----------
  /** A fresh logistic-regression model over FEATURES. */
  newModel() {
    return { w: Object.fromEntries(this.FEATURES.map((k) => [k, 0])), bias: 0, n: 0, minEvents: 20 };
  },

  /**
   * One SGD step of L2-regularized logistic regression on (f, y), where the
   * hand-set weights are the prior: the model learns a correction to them.
   * Learned weights stay within ±2.
   */
  learn(model, f, y, hand, { rate = 0.05, l2 = 0.01 } = {}) {
    const z = this.score(f, hand, null) + model.bias + this.FEATURES.reduce((s, k) => s + (model.w[k] || 0) * (f[k] || 0), 0);
    const p = 1 / (1 + Math.exp(-z));
    const g = y - p;
    for (const k of this.FEATURES) {
      const v = (model.w[k] || 0) + rate * (g * (f[k] || 0) - l2 * (model.w[k] || 0));
      model.w[k] = Math.max(-2, Math.min(2, v));
    }
    model.bias = Math.max(-2, Math.min(2, model.bias + rate * (g - l2 * model.bias)));
    model.n++;
    return p;
  },

  // ---------- bandit over generators (V2) ----------
  /** Gamma(k, 1) sample for k >= 1 (Marsaglia–Tsang), with a pluggable random. */
  gamma(k, rnd = Math.random) {
    if (k < 1) return this.gamma(k + 1, rnd) * rnd() ** (1 / k);
    const d = k - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v;
      do {
        // Box–Muller normal sample.
        x = Math.sqrt(-2 * Math.log(rnd() || 1e-12)) * Math.cos(2 * Math.PI * rnd());
        v = 1 + c * x;
      } while (v <= 0);
      v = v ** 3;
      const u = rnd();
      if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
    }
  },

  beta(a, b, rnd) {
    const x = this.gamma(a, rnd);
    return x / (x + this.gamma(b, rnd));
  },

  /** Record one outcome for a generator in a context: bandit[gen][bucket] = [successes, failures]. */
  reward(bandit, generator, bucket, y) {
    const g = (bandit[generator] ||= {});
    const s = (g[bucket] ||= [0, 0]);
    s[y ? 0 : 1]++;
    return bandit;
  },

  /**
   * Thompson sampling: each available generator draws θ ~ Beta(4 + s, 4 + f)
   * (context counts, plus a quarter of the counts of other contexts), then gets
   * a share of `n` proportional to θ, with at least `floor` slots to keep exploring.
   * The Beta(4, 4) prior keeps a new user's mixes balanced until reactions come in.
   */
  quotas(bandit, generators, bucket, n = 50, { floor = 3, rnd = Math.random, prior = 4 } = {}) {
    if (!generators.length) return {};
    const theta = {};
    for (const g of generators) {
      let s = 0;
      let f = 0;
      for (const [b, [bs, bf]] of Object.entries(bandit?.[g] || {})) {
        const k = b === bucket ? 1 : 0.25;
        s += k * bs;
        f += k * bf;
      }
      theta[g] = this.beta(prior + s, prior + f, rnd);
    }
    const sum = Object.values(theta).reduce((x, y) => x + y, 0) || 1;
    const out = {};
    for (const g of generators) out[g] = Math.max(floor, Math.round((theta[g] / sum) * n));
    return out;
  }
};
