/*
 * ListenBrainz source of the recommendation engine (opt-in, off by default:
 * Settings › Recommendations › Sources). Open data from MetaBrainz, no key.
 * While the option is off, BD.net refuses these hosts: not a single request.
 *
 * What is sent: artist names, MusicBrainz ids, ISRCs and track titles. Never
 * anything about the user (no account, no listening history).
 *
 * Bridges (docs/recommandation.md § 3.4, § 3.5, § 4.4):
 *   Deezer artist -> MBID   MusicBrainz isrc/{isrc} (an ISRC from the log), else a
 *                           strict artist-name search. 1 request/s, cached forever,
 *                           paused for 2 minutes after two failures (never retried
 *                           with a wait: a busy MusicBrainz must not slow a mix).
 *   MBID -> Deezer artist   ListenBrainz metadata/artist: its "free streaming" link
 *                           when it is Deezer's, else Deezer's artist search with the
 *                           exact name.
 *   recording -> Deezer     ListenBrainz metadata/recording (name, artist, length),
 *                           then Deezer's search with a duration check (±3 s).
 */
BD.recoLB = {
  mb: "https://musicbrainz.org/ws/2",
  lb: "https://api.listenbrainz.org/1",
  labs: "https://labs.api.listenbrainz.org",
  ALGO: "session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30",
  breaker: { until: 0, fails: 0 },

  enabled: () => BD.net.metabrainzAllowed(),
  norm: (s) => String(s || "").toLocaleLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim(),

  /** MusicBrainz through the breaker: a busy server costs two requests, then 2 minutes of silence. */
  async mbJson(url) {
    if (BD.net.now() < this.breaker.until) throw new Error("MusicBrainz paused");
    try {
      const r = await BD.net.json(url, { ttl: BD.net.TTL.forever });
      this.breaker.fails = 0;
      return r;
    } catch (err) {
      if (++this.breaker.fails >= 2) this.breaker.until = BD.net.now() + 2 * 60000;
      throw err;
    }
  },

  async kvGet(key) {
    try {
      return await BD.idb.get("kv", key);
    } catch {
      return undefined;
    }
  },

  /** MBID of a Deezer artist { id, name, isrc? }, or null. Cached forever (also "none"). */
  failed: new Map(), // artist id -> time of a lookup that errored: retried after 5 minutes

  async mbid(artist) {
    const key = `mbid:${artist.id}`;
    const known = await this.kvGet(key);
    if (known) return known.mbid || null;
    if (BD.net.now() - (this.failed.get(artist.id) || 0) < 5 * 60000) return null;
    try {
      return await this.lookupMbid(artist, key);
    } catch (err) {
      this.failed.set(artist.id, BD.net.now());
      throw err;
    }
  },

  async lookupMbid(artist, key) {
    const want = this.norm(artist.name);
    let mbid = null;
    if (artist.isrc) {
      const r = await this.mbJson(`${this.mb}/isrc/${encodeURIComponent(artist.isrc)}?fmt=json&inc=artist-credits`).catch(() => undefined);
      for (const rec of r?.recordings || []) {
        const hit = (rec["artist-credit"] || []).find((c) => this.norm(c.artist?.name || c.name) === want);
        if (hit?.artist?.id) {
          mbid = hit.artist.id;
          break;
        }
      }
    }
    if (!mbid) {
      const r = await this.mbJson(`${this.mb}/artist/?query=${encodeURIComponent(`artist:"${artist.name}"`)}&fmt=json&limit=5`);
      const hit = (r?.artists || []).find((a) => this.norm(a.name) === want && (a.score ?? 100) >= 90);
      mbid = hit?.id || null;
    }
    BD.idb.put("kv", { mbid, at: Date.now() }, key).catch(() => {});
    return mbid;
  },

  /** ListenBrainz similar artists (session-based), best first. */
  async similar(mbid, limit = 15) {
    const r = await BD.net.json(`${this.labs}/similar-artists/json?artist_mbids=${mbid}&algorithm=${this.ALGO}`, { ttl: BD.net.TTL.similar });
    return (Array.isArray(r) ? r : []).slice(0, limit).map((a) => ({ mbid: a.artist_mbid, name: String(a.name || ""), score: Number(a.score) || 0 }));
  },

  /** metadata/artist for up to 25 MBIDs: { mbid: { name, deezerId, tags: [{ tag, count }] } }. */
  async artists(mbids) {
    const out = {};
    for (let i = 0; i < mbids.length; i += 25) {
      const chunk = mbids.slice(i, i + 25);
      const r = await BD.net.json(`${this.lb}/metadata/artist/?artist_mbids=${chunk.join(",")}&inc=tag`, { ttl: BD.net.TTL.similar });
      for (const a of Array.isArray(r) ? r : []) {
        const link = Object.values(a.rels || {}).find((u) => /deezer\.com\/(?:\w+\/)?artist\/\d+/.test(String(u)));
        out[a.artist_mbid || a.mbid] = {
          name: String(a.name || ""),
          deezerId: link ? String(link).match(/artist\/(\d+)/)[1] : null,
          tags: (a.tag?.artist || []).map((t) => ({ tag: String(t.tag || ""), count: Number(t.count) || 0 })).filter((t) => t.tag)
        };
      }
    }
    return out;
  },

  /** Deezer artist id from ListenBrainz metadata, else Deezer's search with the exact name. */
  async deezerArtist(meta) {
    if (meta?.deezerId) return meta.deezerId;
    if (!meta?.name) return null;
    const list = await BD.recoSources.deezer.searchArtist(meta.name, 5).catch(() => []);
    return list.find((a) => this.norm(a.name) === this.norm(meta.name))?.id || null;
  },

  /** lb-radio/artist: recordings of the artist and similar ones, { artistMbid: [{ recording_mbid, similar_artist_name }] }. */
  async radioArtist(mbid) {
    return (await BD.net.json(`${this.lb}/lb-radio/artist/${mbid}?mode=medium&max_similar_artists=8&max_recordings_per_artist=2&pop_begin=0&pop_end=100`, { ttl: BD.net.TTL.radio })) || {};
  },

  async radioTag(tag, count = 25) {
    const r = await BD.net.json(`${this.lb}/lb-radio/tags?tag=${encodeURIComponent(tag)}&operator=or&pop_begin=0&pop_end=100&count=${count}`, { ttl: BD.net.TTL.radio });
    return (Array.isArray(r) ? r : []).map((x) => x.recording_mbid).filter(Boolean);
  },

  /** metadata/recording for MBIDs: [{ mbid, name, artist, length (s) }]. */
  async recordings(mbids) {
    if (!mbids.length) return [];
    const r = await BD.net.json(`${this.lb}/metadata/recording/?recording_mbids=${mbids.slice(0, 25).join(",")}&inc=artist`, { ttl: BD.net.TTL.forever });
    return Object.entries(r || {}).map(([mbid, v]) => ({ mbid, name: String(v.recording?.name || ""), artist: String(v.artist?.artists?.[0]?.name || v.artist?.name || ""), length: (Number(v.recording?.length) || 0) / 1000 }));
  },

  /** A recording on Deezer: search artist + title, same artist name, duration within 3 s when known. */
  async toDeezer(rec) {
    if (!rec.name || !rec.artist) return null;
    const q = `artist:"${rec.artist.replace(/"/g, "")}" track:"${rec.name.replace(/"/g, "")}"`;
    const r = await BD.net.json(`https://api.deezer.com/search?q=${encodeURIComponent(q)}&limit=5`, { ttl: BD.net.TTL.search }).catch(() => null);
    const hit = (r?.data || []).find((t) => this.norm(t.artist?.name) === this.norm(rec.artist) && (!rec.length || Math.abs(t.duration - rec.length) <= 3));
    return hit ? BD.recoSources.track(hit) : null;
  },

  /** MBIDs of the seeds (Deezer artists), with an ISRC from the log when there is one. */
  async seedMbids(seeds, profile, n = 4) {
    const isrcOf = (id) => [...(profile?.tracks?.values() || [])].find((t) => t.artistId === id && t.isrc)?.isrc || "";
    const out = [];
    for (const s of seeds.slice(0, n)) {
      const mbid = await this.mbid({ id: s.id, name: s.name, isrc: isrcOf(s.id) }).catch(() => null);
      if (mbid) out.push({ ...s, mbid });
    }
    return out;
  },

  // ---------- generators ----------
  /**
   * Similar artists by ListenBrainz for the seeds, mapped to Deezer:
   * Map deezerId -> { id, name, score, seeds[] }. Feeds G1's convergence and its
   * ListenBrainz-only candidates.
   */
  async similarArtists(seeds, profile) {
    const withMbid = await this.seedMbids(seeds, profile, 4);
    const lists = await BD.recoSources.pool(withMbid, 2, (s) => this.similar(s.mbid, 15));
    const agg = new Map();
    lists.forEach((list, i) => (list || []).forEach((a, rank) => {
      const e = agg.get(a.mbid) || { mbid: a.mbid, name: a.name, score: 0, seeds: [] };
      e.score += (withMbid[i].weight ?? 1) * (1 - rank / 20);
      if (e.seeds.length < 2) e.seeds.push(withMbid[i].name);
      agg.set(a.mbid, e);
    }));
    const best = [...agg.values()].sort((a, b) => b.score - a.score).slice(0, 25);
    const meta = await this.artists(best.map((e) => e.mbid));
    const out = new Map();
    const ids = await BD.recoSources.pool(best, 3, (e) => this.deezerArtist(meta[e.mbid] || { name: e.name }));
    best.forEach((e, i) => ids[i] && out.set(ids[i], { id: ids[i], name: e.name, score: e.score, seeds: e.seeds }));
    return out;
  },

  /** G1, ListenBrainz half: top tracks of the best similar artists Deezer did not suggest. */
  async g1(lbArtists, { exclude = new Set(), artists = 5, perArtist = 4 } = {}) {
    const best = [...lbArtists.values()].filter((a) => !exclude.has(a.id)).slice(0, artists);
    const tops = await BD.recoSources.pool(best, 3, (a) => BD.recoSources.deezer.top(a.id, perArtist));
    return tops.flatMap((tracks, i) => (tracks || []).map((track) => ({ track, generator: "g1", reasons: [{ t: "related", seeds: best[i].seeds, source: "listenbrainz" }] })));
  },

  /** Recordings -> Deezer candidates (at most `max` searches). */
  async resolve(recordingMbids, max, make) {
    const recs = await this.recordings(recordingMbids.slice(0, 25));
    const picked = recs.slice(0, max);
    const tracks = await BD.recoSources.pool(picked, 3, (r) => this.toDeezer(r));
    return tracks.map((t, i) => t && make(t, picked[i])).filter(Boolean);
  },

  /** Recording MBID of a track from its ISRC (MusicBrainz), cached forever. */
  async recordingMbid(track) {
    if (!track.isrc) return null;
    const key = `rec:${track.id}`;
    const known = await this.kvGet(key);
    if (known) return known.mbid || null;
    const r = await this.mbJson(`${this.mb}/isrc/${encodeURIComponent(track.isrc)}?fmt=json&inc=artist-credits`);
    const mbid = r?.recordings?.[0]?.id || null;
    BD.idb.put("kv", { mbid, at: Date.now() }, key).catch(() => {});
    return mbid;
  },

  SIMILAR_RECORDINGS: ["session_based_days_7500_session_300_contribution_5_threshold_15_limit_50_skip_30", "session_based_days_9000_session_300_contribution_5_threshold_15_limit_50_skip_30", "session_based_days_180_session_300_contribution_5_threshold_15_limit_50_skip_30"],

  /** Track-level neighbours (labs similar-recordings), trying the known algorithm ids in turn. */
  async similarRecordings(mbid) {
    for (const algo of this.SIMILAR_RECORDINGS) {
      const r = await BD.net.json(`${this.labs}/similar-recordings/json?recording_mbids=${mbid}&algorithm=${algo}`, { ttl: BD.net.TTL.similar }).catch(() => undefined);
      if (Array.isArray(r) && r.length) return r.map((x) => ({ mbid: x.recording_mbid, name: String(x.recording_name || ""), artist: String(x.artist_credit_name || ""), score: Number(x.score) || 0, length: 0 }));
    }
    return [];
  },

  /**
   * G4 (ListenBrainz side) — recordings listened to in the same sessions as your
   * recent likes (similar-recordings), else the ListenBrainz radio of their artists.
   */
  async g4(profile, { now = Date.now(), max = 10 } = {}) {
    const loved = BD.recoSources.recentLoved(profile, { now, n: 2 }).filter((t) => t.isrc);
    const out = [];
    for (const t of loved) {
      const mbid = await this.recordingMbid(t).catch(() => null);
      if (!mbid) continue;
      const seen = new Set();
      const recs = (await this.similarRecordings(mbid)).filter((r) => r.artist && !seen.has(r.artist) && seen.add(r.artist)).slice(0, Math.ceil(max / loved.length));
      const tracks = await BD.recoSources.pool(recs, 3, (r) => this.toDeezer(r));
      tracks.forEach((track) => track && out.push({ track, generator: "g4", reasons: [{ t: "similar-track", seed: t.title, source: "listenbrainz" }] }));
    }
    if (out.length) return out;
    return this.g4radio(profile, { now, max });
  },

  async g4radio(profile, { now = Date.now(), max = 10 } = {}) {
    const recent = new Map();
    for (const t of profile.tracks.values()) {
      if ((t.liked || t.completes) && now - (t.last || t.firstPositive) < 30 * 86400000) recent.set(t.artistId, (recent.get(t.artistId) || 0) + (t.liked ? 3 : 1));
    }
    const seeds = [...recent].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([id]) => ({ id, name: profile.artists.get(id)?.name || "" })).filter((s) => s.name);
    const withMbid = await this.seedMbids(seeds, profile, 2);
    const out = [];
    for (const s of withMbid) {
      const radio = await this.radioArtist(s.mbid);
      const recs = Object.entries(radio).filter(([mbid]) => mbid !== s.mbid).flatMap(([, list]) => list.map((x) => x.recording_mbid));
      out.push(...(await this.resolve(recs, Math.ceil(max / withMbid.length), (track) => ({ track, generator: "g4", reasons: [{ t: "radio", seed: s.name, source: "listenbrainz" }] }))));
    }
    return out;
  },

  /** Your dominant tags, from ListenBrainz's artist tags weighted by affinity. */
  async tags(profile, top, n = 2) {
    const withMbid = await this.seedMbids(top, profile, 6);
    if (!withMbid.length) return [];
    const meta = await this.artists(withMbid.map((s) => s.mbid));
    const weight = new Map();
    for (const s of withMbid) for (const t of meta[s.mbid]?.tags || []) weight.set(t.tag, (weight.get(t.tag) || 0) + (s.weight ?? 1) * Math.log2(1 + t.count));
    return [...weight].sort((a, b) => b[1] - a[1]).slice(0, n).map(([tag]) => tag);
  },

  /** G5 — recordings of your dominant tags. */
  async g5(profile, top, { max = 8 } = {}) {
    const tags = await this.tags(profile, top, 2);
    const out = [];
    for (const tag of tags) {
      const recs = await this.radioTag(tag, 25);
      out.push(...(await this.resolve(recs, Math.ceil(max / tags.length), (track) => ({ track, generator: "g5", tags: 1, reasons: [{ t: "tag", tag, source: "listenbrainz" }] }))));
    }
    return out;
  }
};
