// Recommendation engine checks in Node, on the recorded fixtures (test/fixtures/reco):
// profile, ranking, diversity, filters, request budget, learning, bandit.
//   node test/reco-unit.mjs        (part of npm test / npm run check)
import { loadReco, fixtureFetch, readFixtures, readLog } from "./reco-kit.mjs";

const results = [];
const check = (name, ok, detail = "") => {
  results.push(Boolean(ok));
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};

const NOW = Date.parse("2026-12-04T19:30:00Z");
const fixtures = readFixtures();
const log = readLog();
const kit = (settings = {}) => {
  const seen = [];
  const BD = loadReco({ fetch: fixtureFetch(fixtures, seen), settings: { "reco:discovery": 30, ...settings } });
  return { BD, seen };
};

// ---------- profile ----------
{
  const { BD } = kit();
  const E = BD.recoEngine;
  const p = E.profile(log, NOW);
  const top = E.topArtists(p, 20);
  const christine = [...p.artists.values()].find((a) => a.name === "Christine and the Queens");
  check("profile: most played artist on top", top[0]?.name === "Daft Punk", top.slice(0, 3).map((a) => a.name).join(", "));
  check("profile: an artist skipped most of the time has a negative affinity", christine && christine.aff < 0 && !top.some((a) => a.id === christine.id), christine?.aff.toFixed(2));
  check("profile: context buckets filled (evening listener on weekdays)", (p.ctxTotal["evening-wd"] || 0) > (p.ctxTotal["morning-wd"] || 0));
  check("signal weights follow the study (complete +1, skip < 30 s −1.5, like +3)", E.signal({ endReason: "complete" }) === 1 && E.signal({ endReason: "skip", listened: 10 }) === -1.5 && E.signal({ endReason: "skip", listened: 60 }) === -0.3 && E.signal({ endReason: "complete", liked: true }) === 4);
}

// ---------- "For you" mix ----------
const isDiverse = (tracks) => {
  for (let i = 0; i < tracks.length; i++) {
    if (i && tracks[i].artistId === tracks[i - 1].artistId) return `same artist twice at ${i}`;
    const window = tracks.slice(Math.max(0, i - 19), i + 1).filter((t) => t.artistId === tracks[i].artistId).length;
    if (window > 2) return `3 tracks of ${tracks[i].artist} within 20 at ${i}`;
  }
  return "";
};
{
  const { BD, seen } = kit();
  const res = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW });
  const cold = BD.recoMix.lastMix;
  const tracks = res.tracks;
  check("for you: 50 tracks", tracks.length === 50, String(tracks.length));
  check("for you: fewer than 40 requests with a cold cache", cold.requests < 40 && seen.filter((u) => u.startsWith("https:")).length === cold.requests, `${cold.requests} requests`);
  const warm = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW });
  check("for you: under 3 s and no request with a warm cache", BD.recoMix.lastMix.ms < 3000 && BD.recoMix.lastMix.requests === 0 && warm.tracks.length === 50, `${BD.recoMix.lastMix.ms} ms`);
  const why = isDiverse(tracks);
  check("diversity: never the same artist twice in a row, at most 2 per 20 tracks", !why, why);
  const p = BD.recoEngine.profile(log, NOW);
  const disc = tracks.map((t) => !BD.recoEngine.isKnown(p, t.artistId));
  const threeInRow = disc.slice(0, 10).some((d, i) => i >= 2 && d && disc[i - 1] && disc[i - 2]);
  check("early session: never 3 discoveries in a row in the first 10", !threeInRow, disc.slice(0, 10).map((d) => (d ? "D" : "f")).join(""));
  const share = disc.filter(Boolean).length / tracks.length;
  check("discovery share near the slider (30 %)", share >= 0.2 && share <= 0.45, `${Math.round(share * 100)} %`);
  check("every track says why it is there", tracks.every((t) => t.reasons?.length && t.generator), "");
  BD.recoMix.remember(tracks);
  const texts = tracks.map((t) => BD.recoMix.explain(t.id, p));
  check("“Why this track?” has a sentence for every track", texts.every((s) => s.length > 10), texts.slice(0, 3).join(" | "));
  check("explanations name Deezer as the source", texts.some((s) => /found by Deezer/.test(s)));
  const recentIds = new Set(log.filter((r) => r.startedAt > NOW - 3 * 86400000).map((r) => r.trackId));
  check("filter: nothing played in the last 3 days", !tracks.some((t) => recentIds.has(t.id)), `${recentIds.size} recent`);
  check("filter: no unreadable track", tracks.every((t) => t.readable !== false));
  const gens = new Set(tracks.map((t) => t.generator));
  check("several generators contribute (G1, G3, G6...)", gens.size >= 3, [...gens].join(","));
  const next = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW, exclude: new Set(tracks.map((t) => t.id)), upcoming: tracks.slice(0, 5).map((t) => t.id) });
  check("next batch: no track of the first one", next.tracks.length >= 20 && !next.tracks.some((t) => tracks.some((x) => x.id === t.id)), String(next.tracks.length));
}

// ---------- this session ----------
{
  const { BD } = kit();
  const first = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW });
  BD.recoMix.remember(first.tracks);
  const victim = first.tracks.find((t) => t.generator === "g1" && t.reasons[0]?.seeds?.length);
  const twoOf = first.tracks.filter((t) => t.artistId === victim.artistId).slice(0, 2);
  const skip = (t) => BD.recoMix.feedback({ trackId: t.id, artistId: t.artistId, source: `bd-mix:${t.generator}`, endReason: "skip", listened: 4, hour: 20, weekday: 2 });
  await skip(twoOf[0]);
  await skip(twoOf[1] || twoOf[0]);
  const next = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW, exclude: new Set(first.tracks.map((t) => t.id)) });
  check("session: 2 quick skips on an artist drop it from the next batch", !next.tracks.some((t) => t.artistId === victim.artistId), victim.artist);
  const seed = victim.reasons[0].seeds[0];
  const tied = next.tracks.filter((t) => t.reasons.some((r) => (r.seeds || []).includes(seed)));
  check("session: its cluster (same seed artist) is pushed down", BD.recoMix.clusterSkipped(victim.reasons) && tied.every((t) => next.tracks.indexOf(t) >= 3), `${seed}: ${tied.map((t) => next.tracks.indexOf(t)).join(",")}`);
  BD.settings.set("reco:less", { [first.tracks[0].artistId]: NOW + 30 * 86400000 });
  const after = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW });
  check("Less like this: the artist is left out for 30 days", !after.tracks.some((t) => t.artistId === first.tracks[0].artistId));
}

// ---------- taste clusters ----------
{
  const { BD } = kit();
  const E = BD.recoEngine;
  const a = (id, w = 1) => ({ id, name: `A${id}`, weight: w });
  const artists = [a("1", 3), a("2", 2), a("3", 1), a("4", 3), a("5", 2), a("6", 1), a("7", 0.5)];
  const related = new Map([
    ["1", ["2", "x1", "x2", "x3"]], ["2", ["1", "3", "x1", "x2"]], ["3", ["x1", "x2", "x3"]],
    ["4", ["5", "y1", "y2"]], ["5", ["6", "y1", "y2", "y3"]], ["6", ["4", "y3"]], ["7", ["z1"]]
  ]);
  const groups = E.clusterArtists(artists, related).map((c) => c.artists.map((x) => x.id).sort().join(""));
  check("clusters: artists split by shared neighbours, loners left out", groups.length === 2 && groups.includes("123") && groups.includes("456"), groups.join(" / "));
  const daily = await BD.recoMix.dailyMixes({ records: log, now: NOW, force: true });
  check("daily mixes: at least 3, each named after its top artists", daily.length >= 3 && daily.every((m) => m.names.length >= 1 && m.artists.length >= 1), daily.map((m) => m.names.join("+")).join(" | "));
  const cm = await BD.recoMix.compute({ kind: "cluster", seed: daily[0], records: log, now: NOW });
  const ids = new Set(daily[0].artists.map((x) => x.id));
  check("daily mix: built around its own artists", cm.tracks.length >= 30 && cm.tracks.every((t) => t.reasons.some((r) => (r.seeds || [r.seed]).some((n) => daily[0].names.includes(n) || daily[0].artists.some((x) => x.name === n))) || ids.has(t.artistId)), String(cm.tracks.length));
}

// ---------- Deezer's own output, logged in (Flow, playlists, co-occurrence) ----------
{
  const t = (id, artistId, name) => ({ id, title: `Song ${id}`, duration: 200, rank: 400000, readable: true, explicit_lyrics: false, artist: { id: artistId, name }, album: { id: 1, title: "A" } });
  const extra = {
    "https://api.deezer.com/user/123/flow?limit=50": { data: [t(990001, 91, "Flow One"), t(990002, 92, "Flow Two"), t(990003, 93, "Flow Three")] },
    "https://api.deezer.com/user/123/playlists?limit=25": { data: [{ id: 555, title: "Soirée", creator: { id: 123 }, time_mod: 2 }, { id: 556, title: "Loved", is_loved_track: true, creator: { id: 123 } }] },
    "https://api.deezer.com/playlist/555/tracks?limit=100": { data: [t(990010, 27, "Daft Punk"), t(990011, 94, "Playlist Mate"), t(990012, 95, "Other Mate")] }
  };
  const seen = [];
  const BD = loadReco({ fetch: fixtureFetch({ ...fixtures, ...extra }, seen), settings: { "reco:discovery": 30 } });
  BD.recoMix.userOf = async () => ({ id: "123" });
  const res = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW });
  const gens = new Set(res.candidates.map((c) => c.generator));
  check("logged in: Flow and own playlists join the candidate pools", gens.has("flow") && gens.has("pl") && seen.some((u) => /user\/123\/flow/.test(u)), [...gens].join(","));
  const mate = res.candidates.find((c) => c.track.artistId === "94");
  check("logged in: an artist sharing a playlist with a loved one gets the co-occurrence feature", mate?.f.cooc === 1 && res.candidates.find((c) => c.track.artistId === "93")?.f.cooc === 0);
  const { BD: out } = kit();
  const r2 = await out.recoMix.compute({ kind: "foryou", records: log, now: NOW });
  check("logged out: no Flow or playlist request", !r2.candidates.some((c) => c.generator === "flow" || c.generator === "pl"));
}

// ---------- moods and weekly discoveries ----------
{
  const { BD } = kit();
  const E = BD.recoEngine;
  const p = E.profile(log, NOW);
  const disliked = [...p.artists.values()].filter((a) => a.aff < 0).map((a) => a.id);
  for (const mood of ["chill", "focus", "energy", "party", "night"]) {
    const r = await BD.recoMix.compute({ kind: "mood", seed: { mood }, records: log, now: NOW });
    const ok = r.tracks.length >= 30 && r.tracks.every((t) => t.reasons.some((x) => x.t === "mood")) && !r.tracks.some((t) => disliked.includes(t.artistId)) && !isDiverse(r.tracks);
    check(`mood ${mood}: Deezer's mood radios, diverse, no disliked artist`, ok, `${r.tracks.length} tracks from ${[...new Set(r.tracks.map((t) => t.reasons[0].radio))].join(", ")}`);
  }
  const w1 = await BD.recoMix.weekly({ records: log, now: NOW });
  const w2 = await BD.recoMix.weekly({ records: log, now: NOW + 2 * 86400000 });
  const w3 = await BD.recoMix.weekly({ records: log, now: NOW + 7 * 86400000 });
  check("weekly: 30 discoveries, the same all week", w1?.tracks.length === 30 && w2.week === w1.week && w2.tracks.map((t) => t.id).join() === w1.tracks.map((t) => t.id).join() && w1.played === false);
  check("weekly: renewed the next Monday", w3.week !== w1.week && BD.recoMix.weekOf(Date.parse("2026-12-07T08:00:00")) === "2026-12-07" && BD.recoMix.weekOf(Date.parse("2026-12-06T22:00:00")) === "2026-11-30");
}

// ---------- filters from settings ----------
{
  const { BD } = kit({ "reco:blocklist": ["daft punk"], "pages:hideExplicit": true });
  const res = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW });
  check("filter: “Don't recommend” list removes the artist", res.tracks.length > 20 && !res.tracks.some((t) => /daft punk/i.test(t.artist)), String(res.tracks.length));
  check("filter: hide explicit tracks", !res.tracks.some((t) => t.explicit));
}

// ---------- other kinds ----------
{
  const { BD } = kit();
  const E = BD.recoEngine;
  const p = E.profile(log, NOW);
  const disc = await BD.recoMix.compute({ kind: "discovery", records: log, now: NOW });
  const share = disc.tracks.filter((t) => !E.isKnown(p, t.artistId)).length / disc.tracks.length;
  check("discovery mix: mostly artists never played", disc.tracks.length >= 40 && share >= 0.6, `${disc.tracks.length} tracks, ${Math.round(share * 100)} % new`);
  const redisc = await BD.recoMix.compute({ kind: "rediscover", records: log, now: NOW });
  check("rediscover mix: only tracks from the log, not heard for weeks", redisc.tracks.length > 0 && redisc.tracks.every((t) => p.tracks.has(t.id) && NOW - p.tracks.get(t.id).last > 21 * 86400000), String(redisc.tracks.length));
  const artist = await BD.recoMix.compute({ kind: "artist", seed: { id: "27", name: "Daft Punk" }, records: log, now: NOW });
  check("artist mix: opens with the artist, then close ones, diverse", artist.tracks.length >= 40 && artist.tracks[0].artistId === "27" && artist.tracks.filter((t) => t.artistId === "27").length >= 2 && !isDiverse(artist.tracks), String(artist.tracks.length));
  const last = log.at(-1);
  const track = await BD.recoMix.compute({ kind: "track", seed: { id: last.trackId, title: last.title, artistId: last.artistId, artist: last.artist }, records: log, now: NOW });
  check("track mix: starts with the seed track", track.tracks[0]?.id === last.trackId && track.tracks.length >= 40);
  const cold = await BD.recoMix.compute({ kind: "foryou", records: [], now: NOW });
  check("cold start: empty log asks for artists", cold.cold === true && !cold.tracks.length);
  const picked = await BD.recoMix.compute({ kind: "foryou", records: [], now: NOW, artists: [{ id: "27", name: "Daft Punk" }] });
  check("cold start: 3 picked artists are enough for a mix", picked.tracks.length >= 20, String(picked.tracks.length));
}

// ---------- learning and bandit ----------
{
  const { BD } = kit();
  const E = BD.recoEngine;
  const m = E.newModel();
  const hand = E.weights(0.3);
  for (let i = 0; i < 200; i++) {
    E.learn(m, { ...Object.fromEntries(E.FEATURES.map((k) => [k, 0])), novelty: 1, artist: 0 }, 0, hand); // discoveries skipped
    E.learn(m, { ...Object.fromEntries(E.FEATURES.map((k) => [k, 0])), novelty: 0, artist: 0.8 }, 1, hand); // favorites finished
  }
  check("learning: skipped discoveries lower the novelty weight", m.w.novelty < -0.3 && m.w.artist > 0, `novelty ${m.w.novelty.toFixed(2)}, artist ${m.w.artist.toFixed(2)}`);
  check("learning: learned weights stay within ±2", Object.values(m.w).every((v) => Math.abs(v) <= 2));
  const fresh = E.newModel();
  fresh.w.novelty = 2;
  fresh.n = 5;
  const f = { ...Object.fromEntries(E.FEATURES.map((k) => [k, 0])), novelty: 1 };
  check("learning: no effect before 20 mix events", E.score(f, hand, fresh) === E.score(f, hand, null));
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const bandit = {};
  for (let i = 0; i < 40; i++) E.reward(bandit, "g1", "evening-wd", 1);
  for (let i = 0; i < 40; i++) E.reward(bandit, "g3", "evening-wd", 0);
  const q = E.quotas(bandit, ["g1", "g3", "g7"], "evening-wd", 50, { rnd });
  check("bandit: a generator that pleases gets the larger share", q.g1 > q.g3 && q.g3 >= 3, JSON.stringify(q));
  check("bandit: an untried generator keeps a share to explore", q.g7 >= 3, JSON.stringify(q));
}

// ---------- ListenBrainz (opt-in) ----------
{
  const { BD, seen } = kit({ "reco:listenbrainz": true });
  Object.assign(BD.recoMix, { LB_BUDGET: 60000, LB_BOOST_WAIT: 60000, LB_GRACE: 60000 });
  const res = await BD.recoMix.compute({ kind: "foryou", records: log, now: NOW });
  const lbReasons = res.tracks.flatMap((t) => t.reasons).filter((r) => r.source === "listenbrainz" || r.source === "both");
  check("ListenBrainz on: MusicBrainz and ListenBrainz are asked", seen.some((u) => /musicbrainz\.org/.test(u)) && seen.some((u) => /listenbrainz\.org/.test(u)));
  check("ListenBrainz on: some tracks come from it (similar artists, radios or tags)", lbReasons.length > 0 && res.tracks.length === 50, `${lbReasons.length} reasons`);
  check("convergence: an artist found by both says “Deezer and ListenBrainz”", res.tracks.some((t) => t.reasons.some((r) => r.source === "both")) && (() => {
    const t = res.tracks.find((x) => x.reasons.some((r) => r.source === "both"));
    BD.recoMix.remember([t]);
    return /Deezer and ListenBrainz/.test(BD.recoMix.explain(t.id));
  })());
  check("ListenBrainz on: mix still diverse", !isDiverse(res.tracks), isDiverse(res.tracks));
  const url = Object.keys(fixtures).find((u) => /metadata\/artist\/\?artist_mbids=/.test(u));
  const mbids = new URL(url).searchParams.get("artist_mbids").split(",");
  const map = await BD.recoLB.artists(mbids);
  const mapped = Object.values(map).filter((a) => /^\d+$/.test(a.deezerId || ""));
  check("MBID -> Deezer artist through ListenBrainz's streaming link", mapped.length >= mbids.length / 2, `${mapped.length}/${mbids.length}`);
}
{
  // A busy MusicBrainz (503) costs two requests, then nothing for 10 minutes.
  const mb = [];
  const BD = loadReco({
    settings: { "reco:listenbrainz": true },
    fetch: async (url) => {
      if (/musicbrainz/.test(url)) {
        mb.push(url);
        return { ok: false, status: 503, headers: { get: () => null }, json: async () => ({}) };
      }
      return fixtureFetch(fixtures)(url);
    }
  });
  for (const [id, name] of [["1", "A"], ["2", "B"], ["3", "C"], ["4", "D"]]) await BD.recoLB.mbid({ id, name }).catch(() => null);
  check("MusicBrainz busy: stops asking after two failures", mb.length <= 2 * 3, `${mb.length} requests (with retries)`);
}

// ---------- privacy ----------
{
  const { BD, seen } = kit();
  let refused = false;
  try {
    await BD.net.json("https://musicbrainz.org/ws/2/isrc/GBDUW0000053?fmt=json");
  } catch {
    refused = true;
  }
  let other = false;
  try {
    await BD.net.json("https://example.com/x");
  } catch {
    other = true;
  }
  check("ListenBrainz off: no request to MetaBrainz hosts", refused && !seen.some((u) => /brainz/.test(u)));
  check("only listed hosts can be called", other && !seen.some((u) => /example/.test(u)));
}

const failed = results.filter((r) => !r).length;
console.log(`\n${results.length - failed}/${results.length} reco checks passed.`);
process.exit(failed ? 1 : 0);
