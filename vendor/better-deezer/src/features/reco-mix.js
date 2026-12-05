/*
 * Better Deezer Mix: builds a mix (sources -> candidates -> filters -> score ->
 * diversity re-rank), plays it in batches of 20 through Deezer's queue, and
 * appends the next batch when 3 tracks are left. Also answers "Why this track?".
 *
 * Kinds: "foryou", "discovery", "rediscover", "artist" (seed: { id, name }),
 * "track" (seed: { id, title, artistId, artist }).
 *
 * The tracks of our mixes are remembered (kv "mixTracks", last 1000) so that
 * the listening log can tag them "bd-mix:<generator>" and learn from them.
 */
BD.recoMix = {
  BATCH: 20,
  SIZE: 50,
  LB_BUDGET: 4000, // ms ListenBrainz may add to a mix
  LB_BOOST_WAIT: 1500, // ms G1 waits for ListenBrainz's similar artists
  LB_GRACE: 800, // ms ListenBrainz may run past Deezer's part
  session: null,
  entries: new Map(), // trackId -> { generator, reasons, f, at }
  lastMix: null,
  busy: false,

  // ---------- settings ----------
  discovery: () => Math.max(0, Math.min(100, Number(BD.settings.get("reco:discovery", 30)) || 0)) / 100,
  hideExplicit: () => BD.settings.get("pages:hideExplicit", false) === true,
  norm: (s) => String(s || "").toLocaleLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, ""),

  /** Remembered mix tracks (survives reloads, so late log records still get their source). */
  async load() {
    try {
      const saved = await BD.idb.get("kv", "mixTracks");
      if (saved) for (const [id, e] of saved) if (!this.entries.has(id)) this.entries.set(id, e);
    } catch {}
  },

  save() {
    const list = [...this.entries].sort((a, b) => a[1].at - b[1].at).slice(-1000);
    this.entries = new Map(list);
    BD.idb.put("kv", list, "mixTracks").catch(() => {});
  },

  sourceOf(trackId) {
    return this.entries.get(String(trackId)) || null;
  },

  async model() {
    try {
      return (await BD.idb.get("kv", "model")) || BD.recoEngine.newModel();
    } catch {
      return BD.recoEngine.newModel();
    }
  },

  async bandit() {
    try {
      return (await BD.idb.get("kv", "bandit")) || {};
    } catch {
      return {};
    }
  },

  // ---------- compute ----------
  /**
   * Build a ranked mix. Returns { tracks, cold, reason } where each track is
   * the track shape of reco-sources.js plus { generator, reasons, f, score }.
   * `cold` is true when there is nothing to start from (empty log, no seed).
   */
  async compute({ kind = "foryou", seed = null, n = this.SIZE, exclude = new Set(), upcoming = [], records = null, now = Date.now(), artists: picked = null, rnd = Math.random } = {}) {
    const E = BD.recoEngine;
    const S = BD.recoSources;
    const t0 = Date.now();
    const before = { req: Object.values(BD.net.stats.requests).reduce((a, b) => a + b, 0), hits: BD.net.stats.cacheHits + BD.net.stats.memoryHits };
    records ||= await BD.recoLog.all();
    const profile = E.profile(records, now);
    const d = new Date(now);
    const ctx = { bucket: E.bucket(d.getHours(), d.getDay()), convergence: new Map() };
    let top = E.topArtists(profile, 20).map((a) => ({ id: a.id, name: a.name, weight: Math.tanh(a.aff / 4) }));
    // Cold start: the artists picked on the home card count until the log knows better.
    if (kind === "cluster") {
      // A daily mix: its own artists are the seeds, nothing else.
      const ids = new Set(seed.artists.map((a) => String(a.id)));
      top = seed.artists.map((a) => ({ id: String(a.id), name: a.name, weight: Math.max(0.3, Math.tanh((profile.artists.get(String(a.id))?.aff || 1) / 4)) }));
      picked = null;
      ctx.only = ids;
    } else if (!picked?.length && top.length < 3) picked = BD.settings.get("reco:coldArtists", []);
    if (picked?.length) top = picked.map((a) => ({ id: String(a.id), name: a.name, weight: 1 })).concat(top.filter((a) => !picked.some((p) => String(p.id) === a.id)));

    let discovery = this.discovery();
    const jobs = [];
    // ListenBrainz (opt-in): its similar artists, within a time budget (slow lookups
    // finish in the background and are cached for the next mix). G1 waits for them
    // to favor artists both sources suggest.
    const budget = (p, fallback, ms = this.LB_BUDGET) => Promise.race([p.catch(() => fallback), new Promise((r) => setTimeout(() => r(fallback), ms))]);
    const lbOn = Boolean(BD.recoLB?.enabled()) && !["rediscover", "cluster", "mood"].includes(kind) && (top.length || seed);
    const lbSeeds = kind === "artist" ? [{ id: String(seed.id), name: seed.name, weight: 1 }] : kind === "track" ? [{ id: String(seed.artistId), name: seed.artist, weight: 1 }] : top;
    const lbSimilarFull = lbOn ? BD.recoLB.similarArtists(lbSeeds, profile) : null;
    const lbSimilar = lbOn ? budget(lbSimilarFull, new Map(), this.LB_BOOST_WAIT) : null;
    if (kind === "artist" || kind === "track") {
      const artist = kind === "artist" ? { id: String(seed.id), name: seed.name, weight: 1 } : { id: String(seed.artistId), name: seed.artist, weight: 1 };
      jobs.push(S.seedTop(artist, 10), S.g1([artist], { relatedOf: 1, artists: 12, perArtist: 4, convergence: ctx.convergence, boost: lbSimilar }), S.g3([artist], { radios: 1, limit: 40 }));
      if (kind === "track") jobs.push(S.g4(profile, { seeds: [{ id: String(seed.id), title: seed.title }], per: 40 }));
    } else if (kind === "rediscover") {
      discovery = 0;
      jobs.push(Promise.resolve(S.g6(profile, { now, min: n })));
    } else {
      if (!top.length && kind !== "mood") return { tracks: [], cold: true, reason: "cold" };
      if (kind === "discovery") {
        discovery = Math.max(0.7, discovery);
        const known = new Set([...profile.artists.values()].filter((a) => a.pos > 0).map((a) => a.id));
        jobs.push(S.g1(top, { relatedOf: 8, artists: 14, perArtist: 4, exclude: known, convergence: ctx.convergence, boost: lbSimilar }), S.g2(top, { exclude: known }), S.g3(top.slice(0, 3), { radios: 2 }), S.g7(top, { now, artists: 3 }));
      } else if (kind === "mood") {
        // A mood: Deezer's mood radios, reranked by your taste (known and related artists
        // first, disliked ones out), plus close artists' top tracks that fit the radios' artists.
        jobs.push(
          (async () => {
            const cands = await S.mood(seed.mood);
            const rel = await S.pool(top.slice(0, 4), 4, (a) => S.deezer.related(a.id));
            ctx.near = new Set(rel.flat().filter(Boolean).map((a) => a.id));
            return cands;
          })()
        );
      } else if (kind === "cluster") {
        const favs = S.fav(profile, { now, max: 200 }).filter((c) => ctx.only.has(c.track.artistId));
        jobs.push(S.g1(top, { relatedOf: 6, artists: 10, perArtist: 4, convergence: ctx.convergence }), S.g3(top.slice(0, 3), { radios: 3 }), Promise.resolve(favs));
      } else {
        jobs.push(S.g1(top, { convergence: ctx.convergence, boost: lbSimilar }), S.g3(top), Promise.resolve(S.g6(profile, { now, min: 10 })), Promise.resolve(S.fav(profile, { now })), S.g7(top, { now }), S.g4(profile, { now }));
      }
    }
    // ListenBrainz's own candidates: similar artists Deezer did not suggest, G4, G5.
    let lbArtists = new Map();
    if (lbOn) {
      const L = BD.recoLB;
      const known = new Set([...profile.artists.values()].filter((a) => a.pos > 0).map((a) => a.id));
      const lbJob = (async () => {
        lbArtists = await lbSimilarFull;
        const parts = [L.g1(lbArtists, { exclude: kind === "discovery" ? known : new Set() })];
        if (kind === "foryou") parts.push(L.g4(profile, { now }), L.g5(profile, top));
        if (kind === "discovery") parts.push(L.g5(profile, top));
        return (await Promise.all(parts.map((p) => p.catch(() => [])))).flat();
      })();
      // Never make the mix wait for ListenBrainz: what arrives by the time Deezer's part
      // is done (plus a short grace) counts, the rest is cached for the next mix.
      const deezerDone = Promise.allSettled(jobs.slice()).then(() => new Promise((r) => setTimeout(r, this.LB_GRACE)));
      jobs.push(Promise.race([budget(lbJob, []), deezerDone.then(() => [])]));
    }
    // Logged in: the user's Flow and playlists as extra pools, playlist co-occurrence as a feature.
    if (kind === "foryou" || kind === "discovery") {
      jobs.push(
        (async () => {
          const user = await (this.userOf ? this.userOf() : BD.recoLog.user());
          if (!user) return [];
          const own = await S.deezerOwn(user.id, profile);
          ctx.cooc = own.cooc;
          return kind === "discovery" ? own.candidates.filter((c) => c.generator === "flow") : own.candidates;
        })().catch(() => [])
      );
    }
    const lists = await Promise.all(jobs.map((j) => j.catch((err) => (BD.log("generator failed:", err.message), []))));

    // Merge duplicates: one candidate per song (same artist and title, whatever the
    // album or the id), every generator's reasons kept.
    const byId = new Map();
    const gensByArtist = new Map();
    const songKey = (t) => `${t.artistId}|${this.norm(t.title).replace(/\s*[([].*?[)\]]/g, "").replace(/\s+-\s+.*$/, "").trim()}`;
    const seedKey = kind === "track" ? songKey({ artistId: String(seed.artistId), title: seed.title || "" }) : null;
    for (const c of lists.flat()) {
      if (!c?.track?.id || !c.track.artistId) continue;
      const key = songKey(c.track);
      if (key === seedKey) continue;
      const e = byId.get(key);
      if (e) {
        e.reasons.push(...c.reasons.filter((r) => !e.reasons.some((x) => x.t === r.t)));
      } else byId.set(key, { ...c, reasons: c.reasons.slice() });
      const g = gensByArtist.get(c.track.artistId) || new Set();
      g.add(c.generator);
      gensByArtist.set(c.track.artistId, g);
    }
    // Convergence: how many generators (and seeds' related lists) point to the artist.
    // An artist suggested by both Deezer and ListenBrainz counts once more, and says so.
    for (const [id, g] of gensByArtist) ctx.convergence.set(id, Math.max(ctx.convergence.get(id) || 0, 0) + g.size + (lbArtists.has(id) ? 1 : 0));
    for (const c of byId.values()) {
      if (!lbArtists.has(c.track.artistId)) continue;
      for (const r of c.reasons) if (r.t === "related" && r.source === "deezer") r.source = "both";
    }

    // Filters: blocklist, explicit, unreadable, already queued, played in the last 3 days.
    const block = BD.settings.get("reco:blocklist", []).map(this.norm).filter(Boolean);
    // "Less like this" (30 days) and this session's skips: 2 quick skips on an artist
    // drop it for the session; 2 on a cluster (same seed artist) push it down.
    const less = this.lessList(now);
    const live = this.sessionStats;
    const queued = new Set(upcoming.map(String));
    const recent = now - 3 * E.DAY;
    const hideExplicit = this.hideExplicit();
    const seedId = kind === "track" ? String(seed.id) : null;
    const cands = [];
    for (const c of byId.values()) {
      const t = c.track;
      if (!t.readable || exclude.has(t.id) || queued.has(t.id) || t.id === seedId) continue;
      if (hideExplicit && t.explicit) continue;
      const played = profile.tracks.get(t.id);
      if (played && played.last > recent) continue;
      if (played && played.skips >= 2 && played.completes === 0) continue; // skipped twice, never finished
      const text = this.norm(`${t.artist} ${t.title}`);
      if (block.some((term) => text.includes(term))) continue;
      if (less.has(t.artistId) || (live.artists.get(t.artistId) || 0) >= 2) continue;
      cands.push(c);
    }

    const model = await this.model();
    const w = E.weights(discovery, kind);
    for (const c of cands) {
      c.f = E.features(c, profile, ctx);
      c.score = E.score(c.f, w, model);
      if (this.clusterSkipped(c.reasons)) c.score -= 1;
      if (kind === "mood") {
        const a = profile.artists.get(c.track.artistId);
        if (a && a.aff < 0) c.score -= 3;
        if (ctx.near?.has(c.track.artistId) || (a && a.aff > 0)) c.score += 0.8;
      }
      // A mix from a track: Deezer's own neighbours of that track are the closest source.
      if (kind === "track" && c.generator === "g4") c.score += 0.6;
      c.discovery = !E.isKnown(profile, c.track.artistId);
    }
    const gens = [...new Set(cands.map((c) => c.generator))];
    const quotas = kind === "foryou" || kind === "discovery" || kind === "cluster" ? E.quotas(await this.bandit(), gens, ctx.bucket, n, { rnd }) : null;
    // An artist mix opens with the artist's own best track.
    let opener = null;
    if (kind === "artist") {
      const own = cands.filter((c) => c.track.artistId === String(seed.id)).sort((a, b) => b.score - a.score)[0];
      if (own) {
        opener = own;
        cands.splice(cands.indexOf(own), 1);
      }
    }
    const arranged = E.arrange(cands, { n: seedId ? n - 1 : n, target: discovery, quotas, first: opener });

    let tracks = arranged.map((c) => ({ ...c.track, generator: c.generator, reasons: c.reasons, f: c.f, score: c.score }));
    if (seedId) tracks = [{ id: seedId, title: seed.title || "", artistId: String(seed.artistId), artist: seed.artist || "", generator: "seed", reasons: [{ t: "seed-track" }] }, ...tracks];

    const after = { req: Object.values(BD.net.stats.requests).reduce((a, b) => a + b, 0), hits: BD.net.stats.cacheHits + BD.net.stats.memoryHits };
    this.lastMix = { kind, ms: Date.now() - t0, requests: after.req - before.req, cacheHits: after.hits - before.hits, candidates: cands.length, tracks: tracks.length, quotas, at: now };
    BD.log("mix", this.lastMix);
    return { tracks, cold: false, reason: tracks.length ? "" : "empty", candidates: cands };
  },

  // ---------- playback ----------
  remember(tracks, now = Date.now()) {
    for (const t of tracks) this.entries.set(String(t.id), { generator: t.generator, reasons: t.reasons, f: t.f, at: now, kind: this.session?.kind, artist: t.artist, title: t.title });
    this.save();
  },

  // ---------- ready mixes: computed ahead, so a click plays at once ----------
  ready: new Map(), // key -> { tracks, at }
  preparing: new Map(), // key -> Promise
  READY_TTL: 30 * 60000,

  keyOf(kind, seed) {
    const id = seed ? seed.id || seed.mood || (seed.artists || []).map((a) => a.id).join(",") : "";
    return id ? `${kind}:${id}` : kind;
  },

  isReady(kind, seed) {
    const r = this.ready.get(this.keyOf(kind, seed));
    return Boolean(r && Date.now() - r.at < this.READY_TTL);
  },

  /** Compute a mix ahead and keep it (30 minutes). Shared promise while it runs. */
  prepare(kind, seed = null, options = {}) {
    const key = this.keyOf(kind, seed);
    if (this.isReady(kind, seed)) return Promise.resolve(this.ready.get(key));
    if (this.preparing.has(key)) return this.preparing.get(key);
    const job = this.compute({ kind, seed, ...options })
      .then((res) => {
        if (res.cold || !res.tracks.length) return null;
        const r = { tracks: res.tracks, at: Date.now() };
        this.ready.set(key, r);
        BD.emit("reco:ready", key);
        return r;
      })
      .catch(() => null)
      .finally(() => this.preparing.delete(key));
    this.preparing.set(key, job);
    return job;
  },

  /** Drop every ready mix (settings changed, data imported or erased). */
  invalidate() {
    this.ready.clear();
    BD.emit("reco:ready", null);
  },

  /**
   * Build (or take the ready one) and play a mix. Resolves { ok, reason, tracks }:
   * reason is "cold" (ask for artists), "empty", "player" (Deezer's player did
   * not take the list: show the tracks instead) or "error".
   * options: { tracks } a fixed list (weekly), { label } shown on the card,
   * { artists } picked on a cold start.
   */
  /** Wait (up to `ms`) for the start, resume or extension in flight: a second click is not dropped. */
  async whenFree(ms = 4000) {
    const end = Date.now() + ms;
    while (this.busy && Date.now() < end) await new Promise((r) => setTimeout(r, 50));
    return !this.busy;
  },

  async start(kind, seed = null, options = {}) {
    if (!(await this.whenFree())) return { ok: false, reason: "busy" };
    this.busy = true;
    BD.emit("reco:mix", { state: "building", kind });
    try {
      const state = await BD.dz.state();
      const key = this.keyOf(kind, seed);
      let res;
      if (options.tracks) res = { tracks: options.tracks, cold: false, reason: "" };
      else if (this.isReady(kind, seed) && !options.artists) {
        res = { tracks: this.ready.get(key).tracks, cold: false, reason: "", ready: true };
        this.ready.delete(key); // played: the next one is prepared fresh
      } else res = await this.compute({ kind, seed, upcoming: [], ...options });
      if (res.cold || !res.tracks.length) {
        BD.emit("reco:mix", { state: res.reason, kind });
        return { ok: false, reason: res.reason };
      }
      this.sessionStats = { artists: new Map(), seeds: new Map() };
      // options.all (the mix page): the whole list is in the queue, played from options.index.
      const batch = res.tracks.slice(0, options.all ? 200 : this.BATCH);
      const from = Math.max(0, Math.min(batch.length - 1, Number(options.index) || 0));
      this.session = {
        id: Date.now().toString(36),
        kind,
        seed,
        key,
        label: options.label || "",
        fixed: Boolean(options.tracks),
        artists: options.artists || null,
        pool: res.tracks.slice(batch.length),
        used: new Set(res.tracks.map((t) => t.id)),
        order: batch.map((t) => t.id),
        index: from,
        stopAfter: false,
        startedAt: Date.now()
      };
      this.resumable = null;
      this.remember(batch);
      const ok = state ? await BD.dz.play(batch.map((t) => t.id), from) : false;
      if (ok) {
        this.saveSession();
        BD.settings.set("reco:mixesStarted", (Number(BD.settings.get("reco:mixesStarted", 0)) || 0) + 1);
      }
      BD.emit("reco:mix", { state: ok ? "playing" : "player", kind, tracks: res.tracks });
      return { ok, reason: ok ? "" : "player", tracks: res.tracks, ready: Boolean(res.ready) };
    } catch (err) {
      BD.warn("mix failed:", err);
      BD.emit("reco:mix", { state: "error", kind, message: err.message });
      return { ok: false, reason: "error" };
    } finally {
      this.busy = false;
    }
  },

  // ---------- the current mix: position, stop after this batch, resume after a reload ----------
  /** { label, kind, position, total, stopAfter } when the playing track belongs to our mix, else null. */
  nowPlaying(state) {
    const s = this.session;
    if (!s || !state?.song) return null;
    const i = s.order.indexOf(state.song.id);
    if (i < 0) return null;
    return { kind: s.kind, key: s.key, label: s.label, position: i + 1, total: s.order.length, stopAfter: s.stopAfter, playing: state.playing };
  },

  setStopAfter(on) {
    if (!this.session) return;
    this.session.stopAfter = Boolean(on);
    this.saveSession();
  },

  saveSession() {
    const s = this.session;
    if (!s) return BD.idb.delete("kv", "session").catch(() => {});
    const { used, ...rest } = s;
    BD.idb.put("kv", { ...rest, used: [...used], savedAt: Date.now() }, "session").catch(() => {});
  },

  /** On load: a mix from the last 12 hours can be resumed from the card. */
  async loadSession() {
    const saved = await BD.idb.get("kv", "session").catch(() => null);
    if (!saved?.order?.length || Date.now() - (saved.savedAt || 0) > 12 * 3600000) return null;
    this.resumable = { ...saved, used: new Set(saved.used || []) };
    BD.emit("reco:ready", "resume");
    return this.resumable;
  },

  /** Play the saved mix again from the track it was on. */
  async resume() {
    const r = this.resumable;
    if (!r) return { ok: false, reason: "empty" };
    if (!(await this.whenFree())) return { ok: false, reason: "busy" };
    this.busy = true;
    try {
      const rest = r.order.slice(Math.max(0, r.index));
      const ids = rest.concat(r.pool.splice(0, Math.max(0, this.BATCH - rest.length)).map((t) => t.id)).slice(0, this.BATCH);
      if (!ids.length) return { ok: false, reason: "empty" };
      this.session = { ...r, order: ids, index: 0 };
      this.resumable = null;
      const ok = await BD.dz.play(ids, 0);
      if (ok) this.saveSession();
      BD.emit("reco:mix", { state: ok ? "playing" : "player", kind: r.kind });
      return { ok, reason: ok ? "" : "player" };
    } finally {
      this.busy = false;
    }
  },

  /** Called every few seconds: keep the position, and append the next batch when 3 tracks are left. */
  async watch() {
    const s = this.session;
    if (!s || this.busy) return;
    const state = await BD.dz.state();
    if (!state?.song) return;
    const i = s.order.indexOf(state.song.id);
    if (i < 0) return;
    if (i !== s.index) {
      s.index = i;
      this.saveSession();
    }
    if (s.stopAfter || state.count - state.index - 1 > 3) return;
    this.busy = true;
    try {
      if (s.pool.length < this.BATCH && !s.fixed) {
        const res = await this.compute({ kind: s.kind, seed: s.seed, exclude: s.used, upcoming: state.upcoming, artists: s.artists });
        for (const t of res.tracks) {
          if (s.kind === "track" && t.generator === "seed" && t.id === String(s.seed.id)) continue;
          if (!s.used.has(t.id)) s.pool.push(t);
          s.used.add(t.id);
        }
      }
      const batch = s.pool.splice(0, this.BATCH);
      if (!batch.length) return;
      this.remember(batch);
      if (await BD.dz.queue(batch.map((t) => t.id))) {
        s.order.push(...batch.map((t) => t.id));
        this.saveSession();
      }
      BD.emit("reco:mix", { state: "extended", kind: s.kind, added: batch.length });
    } catch (err) {
      BD.log("mix extend failed:", err.message);
    } finally {
      this.busy = false;
    }
  },

  // ---------- seeds from an album or a playlist ----------
  /**
   * "Start a mix" from an album, a playlist or an artist card:
   * { kind, seed, label } for start(). An album seeds a track mix on its most
   * popular track; a playlist a cluster mix on its main artists.
   */
  async seedFrom(type, id) {
    const d = BD.recoSources.deezer;
    if (type === "artist") {
      const a = await d.artist(id);
      return a ? { kind: "artist", seed: { id: a.id, name: a.name }, label: a.name } : null;
    }
    if (type === "album") {
      const album = await BD.net.json(`${d.api}/album/${id}`, { ttl: BD.net.TTL.similar });
      const tracks = (album?.tracks?.data || []).slice().sort((a, b) => (b.rank || 0) - (a.rank || 0));
      const t = tracks[0];
      if (!t) return null;
      return { kind: "track", seed: { id: String(t.id), title: t.title, artistId: String(t.artist?.id || album.artist?.id), artist: t.artist?.name || album.artist?.name || "" }, label: album.title };
    }
    if (type === "playlist") {
      const [info, tracks] = await Promise.all([BD.net.json(`${d.api}/playlist/${id}?limit=1`, { ttl: BD.net.TTL.radio }).catch(() => null), d.playlistTracks(id)]);
      const count = new Map();
      for (const t of tracks) if (t.artistId) count.set(t.artistId, { id: t.artistId, name: t.artist, n: (count.get(t.artistId)?.n || 0) + 1 });
      const artists = [...count.values()].sort((a, b) => b.n - a.n).slice(0, 6).map(({ id: aid, name }) => ({ id: aid, name }));
      if (!artists.length) return null;
      return { kind: "cluster", seed: { id: `pl${id}`, artists, names: artists.slice(0, 3).map((a) => a.name) }, label: info?.title || artists[0].name };
    }
    return null;
  },

  // ---------- daily mixes (taste clusters) ----------
  /**
   * 3 to 6 clusters of your top artists, computed once a day (kv "daily"):
   * [{ id, artists: [{ id, name }], names }]. Costs one related-artists request
   * per top artist the first time (cached 30 days).
   */
  async dailyMixes({ records = null, now = Date.now(), force = false } = {}) {
    const day = new Date(now).toISOString().slice(0, 10);
    if (!force) {
      const saved = await BD.idb.get("kv", "daily").catch(() => null);
      if (saved?.day === day) return saved.mixes;
    }
    records ||= await BD.recoLog.all();
    const E = BD.recoEngine;
    const profile = E.profile(records, now);
    const top = E.topArtists(profile, 40).map((a) => ({ id: a.id, name: a.name, weight: Math.tanh(a.aff / 4) }));
    if (top.length < 6) return [];
    const lists = await BD.recoSources.pool(top, 4, (a) => BD.recoSources.deezer.related(a.id, 20));
    const related = new Map(top.map((a, i) => [a.id, (lists[i] || []).map((r) => r.id)]));
    const clusters = E.clusterArtists(top, related, { max: 6, minSize: 2 }).filter((c) => c.artists.length >= 2);
    // At least 3 daily mixes: the heaviest artists left alone get one each.
    const used = new Set(clusters.flatMap((c) => c.artists.map((a) => a.id)));
    for (const a of top) if (clusters.length < 3 && !used.has(a.id)) clusters.push({ artists: [a], weight: a.weight });
    const mixes = clusters.map((c, i) => ({ id: `daily-${day}-${i + 1}`, artists: c.artists.map((a) => ({ id: a.id, name: a.name })), names: c.artists.slice(0, 3).map((a) => a.name) }));
    BD.idb.put("kv", { day, mixes }, "daily").catch(() => {});
    return mixes;
  },

  // ---------- weekly discoveries ----------
  /** Monday of the week of `now`, as "YYYY-MM-DD" (local time). */
  weekOf(now = Date.now()) {
    const d = new Date(now);
    d.setHours(12, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  },

  /**
   * 30 discoveries, made once on the first visit of the week (from Monday) and
   * kept all week: { week, tracks, played }. `played` drives the "New" badge.
   */
  async weekly({ records = null, now = Date.now() } = {}) {
    const week = this.weekOf(now);
    const saved = await BD.idb.get("kv", "weekly").catch(() => null);
    if (saved?.week === week && saved.tracks?.length) return saved;
    const res = await this.compute({ kind: "discovery", n: 30, records, now });
    if (!res.tracks.length) return null;
    const out = { week, tracks: res.tracks.map(({ f, score, ...t }) => ({ ...t, f })), played: false };
    BD.idb.put("kv", out, "weekly").catch(() => {});
    return out;
  },

  async weeklyPlayed() {
    const saved = await BD.idb.get("kv", "weekly").catch(() => null);
    if (saved && !saved.played) BD.idb.put("kv", { ...saved, played: true }, "weekly").catch(() => {});
  },

  // ---------- this session, "less / more like this" ----------
  sessionStats: { artists: new Map(), seeds: new Map() },

  /** Seed artists a candidate is tied to ("close to X", "X's radio"...). */
  seedsOf(reasons) {
    return (reasons || []).flatMap((r) => [...(r.seeds || []), r.seed, r.via].filter((x) => typeof x === "string" && x));
  },

  clusterSkipped(reasons) {
    return this.seedsOf(reasons).some((name) => (this.sessionStats.seeds.get(name) || 0) >= 2);
  },

  /** A quick skip of one of our tracks, counted for the rest of the session. */
  sessionSkip(rec) {
    const st = this.sessionStats;
    st.artists.set(rec.artistId, (st.artists.get(rec.artistId) || 0) + 1);
    for (const name of this.seedsOf(this.entries.get(rec.trackId)?.reasons)) st.seeds.set(name, (st.seeds.get(name) || 0) + 1);
  },

  /** Artists the user asked for less of, still within their 30 days. */
  lessList(now = Date.now()) {
    const all = BD.settings.get("reco:less", {});
    return new Set(Object.entries(all).filter(([, until]) => until > now).map(([id]) => id));
  },

  /** "Less like this": skip now, and no track of this artist in mixes for 30 days. */
  async lessLikeThis(song) {
    if (!song?.artistId) return false;
    const now = Date.now();
    const all = Object.fromEntries(Object.entries(BD.settings.get("reco:less", {})).filter(([, until]) => until > now));
    all[song.artistId] = now + 30 * BD.recoEngine.DAY;
    BD.settings.set("reco:less", all);
    this.sessionStats.artists.set(song.artistId, 2);
    if (this.session) this.session.pool = this.session.pool.filter((t) => t.artistId !== song.artistId);
    BD.anchors.nextButton()?.click();
    return true;
  },

  /**
   * "More like this": 5 neighbours of the playing track right after it (Deezer's
   * own track mix, else the artist's related artists), one per artist.
   */
  async moreLikeThis(song) {
    if (!song?.id) return [];
    const state = await BD.dz.state();
    const skip = new Set([song.id, ...(state?.upcoming || [])]);
    const less = this.lessList();
    let pool = (await BD.recoSources.trackMix(song.id).catch(() => [])).map((track) => ({ track, generator: "g4", reasons: [{ t: "trackmix", seed: song.title, source: "deezer" }] }));
    if (pool.length < 5 && song.artistId) pool = pool.concat(await BD.recoSources.g1([{ id: song.artistId, name: song.artist, weight: 1 }], { relatedOf: 1, artists: 6, perArtist: 2 }).catch(() => []));
    const artists = new Set([song.artistId]);
    const picked = [];
    for (const c of pool) {
      const t = c.track;
      if (picked.length >= 5) break;
      if (skip.has(t.id) || artists.has(t.artistId) || less.has(t.artistId) || (this.hideExplicit() && t.explicit)) continue;
      artists.add(t.artistId);
      picked.push({ ...t, generator: c.generator, reasons: c.reasons });
    }
    if (!picked.length) return [];
    this.remember(picked);
    return (await BD.dz.next(picked.map((t) => t.id))) ? picked : [];
  },

  // ---------- learning (V2) ----------
  /**
   * A log record of one of our tracks: one step of the logistic regression on
   * its ranking features, and one reward for its generator in its context.
   * Positive: played to the end or liked; negative: skipped before 30 s.
   */
  async feedback(rec) {
    if (!String(rec?.source || "").startsWith("bd-mix:")) return;
    const E = BD.recoEngine;
    const y = E.outcome(rec);
    if (y === null) return;
    if (y === 0) this.sessionSkip(rec);
    const entry = this.entries.get(rec.trackId);
    try {
      const generator = rec.source.slice(7);
      const bandit = await this.bandit();
      E.reward(bandit, generator, E.bucket(rec.hour, rec.weekday), y);
      await BD.idb.put("kv", bandit, "bandit");
      const f = rec.f || entry?.f;
      if (f) {
        const model = await this.model();
        E.learn(model, f, y, E.weights(this.discovery(), entry?.kind || "foryou"));
        await BD.idb.put("kv", model, "model");
      }
    } catch (err) {
      BD.log("reco feedback:", err.message);
    }
  },

  // ---------- "Why this track?" ----------
  slotName(bucket) {
    const slot = bucket.split("-")[0];
    return {
      morning: BD.t("le matin", "in the morning"),
      day: BD.t("en journée", "during the day"),
      evening: BD.t("le soir", "in the evening"),
      night: BD.t("la nuit", "at night")
    }[slot];
  },

  list(names) {
    const n = names.filter(Boolean);
    if (n.length <= 1) return n[0] || "";
    return BD.t("{a} et {b}", "{a} and {b}", { a: n.slice(0, -1).join(", "), b: n[n.length - 1] });
  },

  /** One line for a mix track, or "" when it is not from our mix. `profile` adds the context part. */
  explain(trackId, profile = null) {
    const e = this.entries.get(String(trackId));
    if (!e) return "";
    const parts = [];
    const by = (source) => (source === "listenbrainz" ? "ListenBrainz" : source === "both" ? BD.t("Deezer et ListenBrainz", "Deezer and ListenBrainz") : "Deezer");
    const found = new Set();
    for (const r of e.reasons || []) {
      if (r.t === "related" && r.seeds?.length) {
        let line = BD.t("Proche de {names}", "Close to {names}", { names: this.list(r.seeds) });
        if (profile) {
          const d = new Date();
          const bucket = BD.recoEngine.bucket(d.getHours(), d.getDay());
          const seedIds = [...profile.artists.values()].filter((a) => r.seeds.includes(a.name)).map((a) => a.id);
          const often = seedIds.some((id) => BD.recoEngine.contextFit(profile, id, bucket) > 0.3);
          line += often ? BD.t(", que vous écoutez souvent {when}", ", which you often play {when}", { when: this.slotName(bucket) }) : BD.t(", que vous écoutez souvent", ", which you play often");
        }
        parts.push(line);
        found.add(by(r.source));
      } else if (r.t === "second") {
        parts.push(BD.t("Proche de {via}, lui-même proche de {seed}", "Close to {via}, itself close to {seed}", { via: r.via, seed: r.seed }));
        found.add(by(r.source));
      } else if (r.t === "trackmix") {
        parts.push(BD.t("Dans le mix de Deezer inspiré par « {title} »", "From Deezer's mix inspired by “{title}”", { title: r.seed }));
        found.add(by(r.source));
      } else if (r.t === "similar-track") {
        parts.push(BD.t("Écouté par les mêmes personnes que « {title} »", "Played by the same people as “{title}”", { title: r.seed }));
        found.add(by(r.source));
      } else if (r.t === "mood") {
        parts.push(BD.t("Ambiance {mood} · radio « {radio} »", "{mood} mood · “{radio}” radio", { mood: BD.recoUI?.moodName?.(r.mood) || r.mood, radio: r.radio }));
        found.add(by(r.source));
      } else if (r.t === "flow") {
        parts.push(BD.t("Dans votre Flow, choisi pour vous", "From your Flow, picked for you"));
        found.add(by(r.source));
      } else if (r.t === "playlist") {
        parts.push(BD.t("Dans votre playlist « {name} »", "From your playlist “{name}”", { name: r.name }));
      } else if (r.t === "radio") {
        parts.push(BD.t("Dans la radio de {name}", "From {name}'s radio", { name: r.seed }));
        found.add(by(r.source));
      } else if (r.t === "rediscover") {
        const months = Math.max(1, Math.round((Date.now() - (r.last || 0)) / (30 * 86400000)));
        parts.push(r.liked ? BD.t("Un coup de cœur pas écouté depuis {n} mois", "A favorite you haven't played in {n} months", { n: months }) : BD.t("Vous l'écoutiez souvent, plus depuis {n} mois", "You used to play it, not for {n} months", { n: months }));
      } else if (r.t === "new") {
        parts.push(BD.t("Nouveauté : {album}", "New release: {album}", { album: r.album || "" }));
        found.add(by(r.source));
      } else if (r.t === "fav") {
        parts.push(r.liked ? BD.t("Un de vos coups de cœur", "One of your favorites") : r.plays > 1 ? BD.t("Vous l'avez écouté {n} fois en entier", "You played it to the end {n} times", { n: r.plays }) : BD.t("Vous l'avez déjà écouté jusqu'au bout", "You've played it to the end before"));
      } else if (r.t === "seed") {
        parts.push(BD.t("Titre phare de {name}", "Top track of {name}", { name: r.seed }));
      } else if (r.t === "seed-track") {
        parts.push(BD.t("Le titre de départ du mix", "The track this mix started from"));
      } else if (r.t === "tag") {
        parts.push(BD.t("Pour votre goût du {tag}", "For your taste for {tag}", { tag: r.tag }));
        found.add(by(r.source));
      }
    }
    if (!parts.length) return "";
    let text = parts.slice(0, 2).join(" · ");
    if (found.size) text += ` · ${BD.t("trouvé par {who}", "found by {who}", { who: this.list([...found]) })}`;
    return text;
  }
};
