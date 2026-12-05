/*
 * Candidate sources and generators of the recommendation engine
 * (docs/recommandation.md § 3 and § 4.3). Every network call goes through
 * BD.net (core/41-net.js): rate limits, retries, cache.
 *
 * A source is an object of async functions returning normalized data. Deezer's
 * public API (api.deezer.com, no key, no cookie) is always there; ListenBrainz
 * (reco-listenbrainz.js) is opt-in. Everything stays free and keyless.
 *
 * A generator returns candidates { track, generator, reasons[] }:
 *   track    { id, title, duration, rank, explicit, readable, artistId, artist, albumId, album, cover }
 *   reasons  [{ t: "related" | "radio" | "rediscover" | "new" | "seed", ... }] for "Why this track?"
 */
BD.recoSources = {
  /** api.deezer.com track -> our track shape. */
  track(t, album) {
    return {
      id: String(t.id),
      title: String(t.title_short || t.title || ""),
      duration: Number(t.duration) || 0,
      rank: Number(t.rank) || 0,
      explicit: Boolean(t.explicit_lyrics),
      readable: t.readable !== false,
      artistId: String(t.artist?.id || ""),
      artist: String(t.artist?.name || ""),
      albumId: String(t.album?.id || album?.id || ""),
      album: String(t.album?.title || album?.title || ""),
      cover: String(t.md5_image || t.album?.md5_image || album?.md5_image || ""),
      release: String(t.release_date || album?.release_date || "")
    };
  },

  deezer: {
    api: "https://api.deezer.com",
    async related(artistId, limit = 20) {
      const r = await BD.net.json(`${this.api}/artist/${artistId}/related?limit=${limit}`, { ttl: BD.net.TTL.similar });
      return (r?.data || []).map((a) => ({ id: String(a.id), name: String(a.name || ""), fans: Number(a.nb_fan) || 0 }));
    },
    async top(artistId, limit = 10) {
      const r = await BD.net.json(`${this.api}/artist/${artistId}/top?limit=${limit}`, { ttl: BD.net.TTL.top });
      return (r?.data || []).map((t) => BD.recoSources.track(t));
    },
    async radio(artistId, limit = 25) {
      const r = await BD.net.json(`${this.api}/artist/${artistId}/radio?limit=${limit}`, { ttl: BD.net.TTL.radio });
      return (r?.data || []).map((t) => BD.recoSources.track(t));
    },
    async albums(artistId, limit = 10) {
      const r = await BD.net.json(`${this.api}/artist/${artistId}/albums?limit=${limit}`, { ttl: BD.net.TTL.albums });
      return (r?.data || []).map((a) => ({ id: String(a.id), title: String(a.title || ""), release: String(a.release_date || ""), type: String(a.record_type || ""), md5_image: a.md5_image || "" }));
    },
    async albumTracks(album, limit = 50) {
      const r = await BD.net.json(`${this.api}/album/${album.id}/tracks?limit=${limit}`, { ttl: BD.net.TTL.top });
      return (r?.data || []).map((t) => BD.recoSources.track(t, album));
    },
    async artist(artistId) {
      const a = await BD.net.json(`${this.api}/artist/${artistId}`, { ttl: BD.net.TTL.similar });
      return a ? { id: String(a.id), name: String(a.name || ""), picture: String(a.picture_medium || "") } : null;
    },
    async trackInfo(trackId) {
      const t = await BD.net.json(`${this.api}/track/${trackId}`, { ttl: BD.net.TTL.forever });
      return t ? { ...BD.recoSources.track(t), isrc: String(t.isrc || "") } : null;
    },
    /** The user's Flow and public playlists (public API, no cookie; logged-in users only). */
    async flow(userId, limit = 50) {
      const r = await BD.net.json(`${this.api}/user/${userId}/flow?limit=${limit}`, { ttl: BD.net.TTL.radio });
      return (r?.data || []).map((t) => BD.recoSources.track(t));
    },
    async playlists(userId, limit = 25) {
      const r = await BD.net.json(`${this.api}/user/${userId}/playlists?limit=${limit}`, { ttl: BD.net.TTL.radio });
      return (r?.data || []).filter((p) => p.creator?.id ? String(p.creator.id) === String(userId) : true).map((p) => ({ id: String(p.id), title: String(p.title || ""), loved: Boolean(p.is_loved_track), time: Number(p.time_mod || p.time_add) || 0 }));
    },
    async playlistTracks(playlistId, limit = 100) {
      const r = await BD.net.json(`${this.api}/playlist/${playlistId}/tracks?limit=${limit}`, { ttl: BD.net.TTL.radio });
      return (r?.data || []).map((t) => BD.recoSources.track(t));
    },
    /** Deezer's public radios (genres and moods): [{ id, title, picture }]. */
    async radios() {
      const r = await BD.net.json(`${this.api}/radio?limit=100`, { ttl: 7 * BD.net.DAY });
      return (r?.data || []).map((x) => ({ id: String(x.id), title: String(x.title || "").trim(), picture: String(x.picture_medium || "") }));
    },
    async radioTracks(radioId, limit = 50) {
      const r = await BD.net.json(`${this.api}/radio/${radioId}/tracks?limit=${limit}`, { ttl: BD.net.TTL.radio });
      return (r?.data || []).map((t) => BD.recoSources.track(t));
    },
    async searchArtist(q, limit = 6) {
      const r = await BD.net.json(`${this.api}/search/artist?q=${encodeURIComponent(q)}&limit=${limit}`, { ttl: BD.net.TTL.search });
      return (r?.data || []).map((a) => ({ id: String(a.id), name: String(a.name || ""), picture: String(a.picture_small || ""), fans: Number(a.nb_fan) || 0 }));
    }
  },

  /** Run `fn` over items with at most `n` at a time (the host queue still rate-limits). */
  async pool(items, n, fn) {
    const out = new Array(items.length);
    let i = 0;
    const worker = async () => {
      while (i < items.length) {
        const k = i++;
        try {
          out[k] = await fn(items[k], k);
        } catch (err) {
          BD.log("reco source failed:", err.message);
          out[k] = null;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
    return out;
  },

  // ---------- generators ----------
  /**
   * G1 — close neighbours: related artists of the seeds (the top artists, or the
   * mix's seed artist), weighted by the seeds' affinity and the rank in each
   * list, then the best ones' top tracks.
   */
  async g1(seeds, { relatedOf = 6, artists = 12, perArtist = 5, exclude = new Set(), convergence, boost = null } = {}) {
    const d = this.deezer;
    const lists = await this.pool(seeds.slice(0, relatedOf), 4, (s) => d.related(s.id));
    // ListenBrainz's similar artists (a promise of Map deezerId -> artist), when on:
    // an artist both sources suggest is a safer bet (study § 4.3, "convergence").
    const both = boost ? await boost : null;
    const score = new Map();
    lists.forEach((list, i) => {
      const seed = seeds[i];
      (list || []).forEach((a, rank) => {
        if (exclude.has(a.id)) return;
        const e = score.get(a.id) || { artist: a, score: 0, seeds: [] };
        e.score += Math.max(0.2, seed.weight ?? 1) * (1 - rank / 25);
        if (e.seeds.length < 3) e.seeds.push(seed.name);
        score.set(a.id, e);
        convergence?.set(a.id, (convergence.get(a.id) || 0) + 1);
      });
    });
    if (both) for (const e of score.values()) if (both.has(e.artist.id)) (e.score += 1), (e.both = true);
    const best = [...score.values()].sort((a, b) => b.score - a.score).slice(0, artists);
    const tops = await this.pool(best, 4, (e) => d.top(e.artist.id, perArtist));
    const out = [];
    tops.forEach((tracks, i) => {
      for (const track of tracks || []) out.push({ track, generator: "g1", reasons: [{ t: "related", seeds: best[i].seeds.slice(0, 2), source: best[i].both ? "both" : "deezer" }] });
    });
    return out;
  },

  /**
   * G2 — second circle, for discovery: the related artists of the seeds' closest
   * related artists, minus the first circle and what you know.
   */
  async g2(seeds, { hubs = 4, artists = 6, perArtist = 3, exclude = new Set() } = {}) {
    const d = this.deezer;
    const first = await this.pool(seeds.slice(0, 3), 3, (s) => d.related(s.id));
    const circle = new Map();
    first.forEach((list, i) => (list || []).slice(0, 8).forEach((a) => !circle.has(a.id) && circle.set(a.id, { artist: a, seed: seeds[i].name })));
    const via = [...circle.values()].filter((e) => !exclude.has(e.artist.id)).slice(0, hubs);
    const second = await this.pool(via, 4, (e) => d.related(e.artist.id));
    const score = new Map();
    second.forEach((list, i) => (list || []).forEach((a, rank) => {
      if (exclude.has(a.id) || circle.has(a.id) || seeds.some((s) => s.id === a.id)) return;
      const e = score.get(a.id) || { artist: a, score: 0, via: via[i].artist.name, seed: via[i].seed };
      e.score += 1 - rank / 25;
      score.set(a.id, e);
    }));
    const best = [...score.values()].sort((a, b) => b.score - a.score).slice(0, artists);
    const tops = await this.pool(best, 4, (e) => d.top(e.artist.id, perArtist));
    return tops.flatMap((tracks, i) => (tracks || []).map((track) => ({ track, generator: "g2", reasons: [{ t: "second", via: best[i].via, seed: best[i].seed, source: "deezer" }] })));
  },

  /**
   * G4 (Deezer side) — Deezer's own "Mix inspired by this track" around recent
   * likes and full plays: gw-light song.getSearchTrackMix, read-only, with the
   * page's session (works logged out too). Kept in memory for the day.
   */
  trackMixCache: new Map(),
  async trackMix(trackId) {
    const hit = this.trackMixCache.get(trackId);
    if (hit && Date.now() - hit.at < 86400000) return hit.tracks;
    const sess = await BD.recoLog.session();
    if (!sess?.token) return [];
    const r = await BD.recoLog.gw("song.getSearchTrackMix", { sng_id: String(trackId), start_with_input_track: false }, sess.token);
    const tracks = (r?.data || [])
      .filter((s) => s.SNG_ID && s.ART_ID)
      .map((s) => ({ id: String(s.SNG_ID), title: String(s.SNG_TITLE || ""), duration: Number(s.DURATION) || 0, rank: Number(s.RANK_SNG) || 0, explicit: String(s.EXPLICIT_LYRICS) === "1", readable: true, artistId: String(s.ART_ID), artist: String(s.ART_NAME || ""), albumId: String(s.ALB_ID || ""), album: String(s.ALB_TITLE || ""), cover: /^[0-9a-f]{32}$/.test(s.ALB_PICTURE || "") ? s.ALB_PICTURE : "" }));
    this.trackMixCache.set(trackId, { at: Date.now(), tracks });
    return tracks;
  },

  /** Seeds of G4: the tracks you liked or played through lately, most recent first. */
  recentLoved(profile, { now = Date.now(), n = 2, days = 30 } = {}) {
    return [...profile.tracks.values()]
      .filter((t) => (t.liked || t.completes) && now - (t.last || t.firstPositive) < days * 86400000)
      .sort((a, b) => (b.last || b.firstPositive) - (a.last || a.firstPositive))
      .slice(0, n);
  },

  async g4(profile, { now = Date.now(), seeds = null, per = 15 } = {}) {
    const picked = seeds || this.recentLoved(profile, { now });
    const lists = await this.pool(picked, 2, (t) => this.trackMix(t.id));
    return lists.flatMap((list, i) =>
      (list || [])
        .filter((t) => t.id !== String(picked[i].id))
        .slice(0, per)
        .map((track) => ({ track, generator: "g4", reasons: [{ t: "trackmix", seed: picked[i].title, source: "deezer" }] }))
    );
  },

  /**
   * Deezer's own output, reranked (logged in only): the user's Flow as a candidate
   * pool, the tracks of their own playlists, and playlist co-occurrence — artists
   * that share playlists with the artists you love get a `cooc` feature.
   * Returns { candidates, cooc: Map artistId -> 0..1 }.
   */
  async deezerOwn(userId, profile, { playlists = 5 } = {}) {
    const d = this.deezer;
    const [flow, lists] = await Promise.all([d.flow(userId).catch(() => []), d.playlists(userId).catch(() => [])]);
    const recent = lists.filter((p) => !p.loved).sort((a, b) => b.time - a.time).slice(0, playlists);
    const tracks = await this.pool(recent, 3, (p) => d.playlistTracks(p.id));
    const loved = new Set(this.topArtistsIds(profile));
    const cooc = new Map();
    const out = flow.map((track) => ({ track, generator: "flow", reasons: [{ t: "flow", source: "deezer" }] }));
    tracks.forEach((list, i) => {
      const artists = new Set((list || []).map((t) => t.artistId));
      const lovedHere = [...artists].filter((a) => loved.has(a)).length;
      for (const a of artists) if (lovedHere - (loved.has(a) ? 1 : 0) > 0) cooc.set(a, (cooc.get(a) || 0) + 1);
      for (const track of list || []) out.push({ track, generator: "pl", reasons: [{ t: "playlist", name: recent[i].title, source: "deezer" }] });
    });
    const max = Math.max(1, ...cooc.values());
    for (const [a, n] of cooc) cooc.set(a, n / max);
    return { candidates: out, cooc };
  },

  topArtistsIds: (profile) => BD.recoEngine.topArtists(profile, 20).map((a) => a.id),

  /**
   * Moods: Deezer's public radios whose title fits the mood (no fixed ids: the
   * list changes by country and over time). Order = preference.
   */
  MOODS: {
    chill: [/chill|acoustic|cosy|lounge|relax|summer afternoon|bossa/i],
    focus: [/focus|piano|classical|minimal|film score|ambient/i],
    energy: [/workout|edm|hard rock|techno|dance|electronic|rock/i],
    party: [/party|happy hour|disco|hits|funk|reggaeton|dance/i],
    night: [/night|sad|jazz|soul|lo-?fi|r&b|r’n’b|blues/i]
  },

  async moodRadios(mood, n = 2) {
    const all = await this.deezer.radios();
    const re = this.MOODS[mood]?.[0];
    if (!re) return [];
    const seen = new Set();
    // Event and test radios ("Hair Fashion Night 2017", "test forro") are not moods.
    const junk = /fashion|festival|\btest\b|\b(19|20)\d\d\b|sound city|institut/i;
    return all.filter((r) => re.test(r.title) && !junk.test(r.title) && !seen.has(r.title.toLowerCase()) && seen.add(r.title.toLowerCase())).slice(0, n);
  },

  /** Candidates of a mood mix: its radios' tracks. */
  async mood(mood) {
    const radios = await this.moodRadios(mood, 2);
    const lists = await this.pool(radios, 2, (r) => this.deezer.radioTracks(r.id, 50));
    return lists.flatMap((list, i) => (list || []).map((track) => ({ track, generator: "mood", reasons: [{ t: "mood", mood, radio: radios[i].title, source: "deezer" }] })));
  },

  /** G3 — artist radios chosen by Deezer. */
  async g3(seeds, { radios = 4, limit = 25 } = {}) {
    const lists = await this.pool(seeds.slice(0, radios), 4, (s) => this.deezer.radio(s.id, limit));
    const out = [];
    lists.forEach((tracks, i) => {
      for (const track of tracks || []) out.push({ track, generator: "g3", reasons: [{ t: "radio", seed: seeds[i].name, source: "deezer" }] });
    });
    return out;
  },

  /**
   * G6 — rediscovery, from the log alone: tracks you liked or played to the end
   * at least twice, not played for 6 months (shorter when the log is young).
   */
  g6(profile, { now = Date.now(), min = 20 } = {}) {
    const day = 86400000;
    const loved = [...profile.tracks.values()].filter((t) => t.liked || t.completes >= 2);
    let out = [];
    for (const days of [180, 60, 21]) {
      out = loved.filter((t) => now - (t.last || t.firstPositive || 0) > days * day);
      if (out.length >= min) break;
    }
    return out.map((t) => ({
      track: { id: t.id, title: t.title, duration: t.duration, rank: t.rank || 0, explicit: Boolean(t.explicit), readable: true, artistId: t.artistId, artist: t.artist, albumId: t.albumId || "", album: "", cover: "" },
      generator: "g6",
      reasons: [{ t: "rediscover", last: t.last || t.firstPositive || 0, liked: t.liked }]
    }));
  },

  /**
   * Favorites — tracks of the log you finished or liked, not in the last 3 days.
   * No request. Keeps "For you" familiar where Deezer's lists are about neighbours;
   * the fatigue and "already played" features keep heavy rotation in check.
   */
  fav(profile, { now = Date.now(), max = 60 } = {}) {
    const day = 86400000;
    return [...profile.tracks.values()]
      .filter((t) => (t.liked || t.completes >= 1) && now - (t.last || t.firstPositive || 0) > 3 * day && t.skips <= t.completes)
      .sort((a, b) => b.completes + (b.liked ? 3 : 0) - (a.completes + (a.liked ? 3 : 0)))
      .slice(0, max)
      .map((t) => ({
        track: { id: t.id, title: t.title, duration: t.duration, rank: t.rank || 0, explicit: Boolean(t.explicit), readable: true, artistId: t.artistId, artist: t.artist, albumId: t.albumId || "", album: "", cover: "" },
        generator: "fav",
        reasons: [{ t: "fav", liked: t.liked, plays: t.completes }]
      }));
  },

  /** G7 — releases of the last 60 days by the top artists: their best tracks. */
  async g7(seeds, { artists = 5, albums = 3, perAlbum = 3, now = Date.now() } = {}) {
    const lists = await this.pool(seeds.slice(0, artists), 4, (s) => this.deezer.albums(s.id, 10));
    const fresh = [];
    lists.forEach((list, i) => {
      for (const a of list || []) {
        const age = (now - Date.parse(a.release)) / 86400000;
        if (age >= 0 && age <= 60) fresh.push({ album: a, seed: seeds[i] });
      }
    });
    fresh.sort((a, b) => Date.parse(b.album.release) - Date.parse(a.album.release));
    const picked = fresh.slice(0, albums);
    const tracks = await this.pool(picked, 3, (e) => this.deezer.albumTracks(e.album));
    const out = [];
    tracks.forEach((list, i) => {
      const best = (list || []).filter((t) => t.artistId === picked[i].seed.id || !t.artistId).sort((a, b) => b.rank - a.rank).slice(0, perAlbum);
      for (const track of best) out.push({ track: { ...track, artistId: track.artistId || picked[i].seed.id, artist: track.artist || picked[i].seed.name }, generator: "g7", reasons: [{ t: "new", date: picked[i].album.release, album: picked[i].album.title, source: "deezer" }] });
    });
    return out;
  },

  /** The seed artist's own top tracks (artist and track mixes). */
  async seedTop(seed, limit = 10) {
    return (await this.deezer.top(seed.id, limit)).map((track) => ({ track, generator: "seed", reasons: [{ t: "seed", seed: seed.name }] }));
  }
};
