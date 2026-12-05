// Record the API fixtures of the recommendation tests (test/fixtures/reco/).
//   NODE_USE_ENV_PROXY=1 node test/record-reco-fixtures.mjs
// 1. Builds log.json: a synthetic 6-month listening history (no personal data)
//    from the real top tracks of a few artists: some loved, one often skipped.
// 2. Runs every mix kind with the real engine against api.deezer.com and saves
//    every answer it got to deezer.json ({ url: json }), so the smoke test and
//    reco:eval replay exactly the same requests offline.
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { loadReco } from "./reco-kit.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "test/fixtures/reco");
mkdirSync(dir, { recursive: true });

const recorded = {};
// MusicBrainz asks clients to identify themselves; browsers send their own User-Agent.
const UA = "BetterDeezer-fixture-recorder/1.3 ( https://github.com/Gabizoc/Better-Deezer )";
const liveFetch = async (url) => {
  const res = await fetch(url, { headers: { Accept: "application/json", ...(/musicbrainz/.test(url) ? { "User-Agent": UA } : {}) } });
  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {}
  if (res.ok && body !== null) recorded[url] = body;
  return { ok: res.ok, status: res.status, headers: res.headers, json: async () => body };
};

const NOW = Date.parse("2026-12-04T19:30:00Z");
const DAY = 86400000;
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);

const BD = loadReco({ fetch: liveFetch, settings: { "reco:discovery": 30 } });
BD.net.sleep = (ms) => new Promise((r) => setTimeout(r, ms)); // real pacing: MusicBrainz is 1 request/s
Object.assign(BD.recoMix, { LB_BUDGET: 120000, LB_BOOST_WAIT: 120000, LB_GRACE: 120000 });
const d = BD.recoSources.deezer;

// Who the synthetic listener plays: weight = how much, skip = share of skips.
const people = [
  ["Daft Punk", 1, 0.05],
  ["GIMS", 0.9, 0.1],
  ["Stromae", 0.8, 0.05],
  ["Angèle", 0.6, 0.15],
  ["Orelsan", 0.5, 0.2],
  ["Justice", 0.4, 0.1],
  ["Christine and the Queens", 0.2, 0.7] // mostly skipped: a negative signal
];
const log = [];
for (const [name, weight, skip] of people) {
  const artist = (await d.searchArtist(name, 1))[0];
  const tracks = await d.top(artist.id, 10);
  const plays = Math.round(60 * weight);
  for (let i = 0; i < plays; i++) {
    const t = tracks[Math.floor(rnd() * tracks.length)];
    const startedAt = NOW - Math.floor(rnd() ** 1.6 * 180 * DAY);
    const date = new Date(startedAt);
    // Evening listener on weekdays, daytime on weekends.
    date.setHours(date.getDay() % 6 === 0 ? 11 + Math.floor(rnd() * 6) : 18 + Math.floor(rnd() * 5));
    const skipped = rnd() < skip;
    log.push({
      trackId: t.id,
      artistId: t.artistId,
      artist: t.artist,
      title: t.title,
      albumId: t.albumId,
      duration: t.duration,
      listened: skipped ? 5 + Math.floor(rnd() * 20) : t.duration,
      endReason: skipped ? "skip" : "complete",
      startedAt: date.getTime(),
      hour: date.getHours(),
      weekday: date.getDay(),
      source: "album_page",
      ctx: "album_page",
      liked: !skipped && rnd() < 0.08,
      fav: false,
      explicit: t.explicit,
      rank: t.rank,
      isrc: ""
    });
  }
}
log.sort((a, b) => a.startedAt - b.startedAt);
writeFileSync(join(dir, "log.json"), JSON.stringify(log, null, 0) + "\n");
console.log(`log.json: ${log.length} records`);

for (const url of Object.keys(recorded)) delete recorded[url]; // the log's own lookups are not needed
const records = log;
const daft = { id: "27", name: "Daft Punk" };
for (const [kind, seedArg] of [["foryou"], ["discovery"], ["rediscover"], ["artist", daft], ["track", { id: log.at(-1).trackId, title: log.at(-1).title, artistId: log.at(-1).artistId, artist: log.at(-1).artist }]]) {
  BD.net.resetStats();
  const res = await BD.recoMix.compute({ kind, seed: seedArg, records, now: NOW });
  // The next batch of a long session: same mix, excluding what was used.
  if (kind === "foryou") await BD.recoMix.compute({ kind, records, now: NOW, exclude: new Set(res.tracks.map((t) => t.id)) });
  console.log(kind, res.tracks.length, "tracks", JSON.stringify(BD.recoMix.lastMix));
}
// Mood mixes: Deezer's radio list and the mood radios' tracks.
for (const mood of ["chill", "focus", "energy", "party", "night"]) {
  const res = await BD.recoMix.compute({ kind: "mood", seed: { mood }, records, now: NOW });
  console.log("mood", mood, res.tracks.length, "tracks", JSON.stringify(BD.recoMix.lastMix?.requests));
}
// Cold start: the artist search of the "pick 3 artists" card.
await d.searchArtist("daft", 6);
await d.searchArtist("stromae", 6);

// The same mixes with ListenBrainz on.
const deezerOnly = { ...recorded };
localStorage_set(BD, "reco:listenbrainz", true);
for (const kind of ["foryou", "discovery"]) {
  BD.net.resetStats();
  const res = await BD.recoMix.compute({ kind, records, now: NOW });
  console.log(kind, "+ ListenBrainz", res.tracks.length, "tracks", JSON.stringify(BD.recoMix.lastMix), JSON.stringify(BD.net.stats.requests), [...new Set(res.tracks.map((t) => t.generator))].join(","));
}
const isMeta = (u) => /brainz\.org/.test(u);
const split = (pred) => Object.fromEntries(Object.entries(recorded).filter(([u]) => pred(u)));
// Merge into the existing files: a host that refused this time (MusicBrainz is often
// busy) keeps its earlier answers instead of being emptied.
const previous = (f) => (existsSync(join(dir, f)) ? JSON.parse(readFileSync(join(dir, f), "utf8")) : {});
writeFileSync(join(dir, "deezer.json"), JSON.stringify({ ...previous("deezer.json"), ...deezerOnly, ...split((u) => !isMeta(u)) }) + "\n");
writeFileSync(join(dir, "metabrainz.json"), JSON.stringify({ ...previous("metabrainz.json"), ...split(isMeta) }) + "\n");
console.log(`${Object.keys(recorded).length} answers, recorded ${new Date().toISOString().slice(0, 10)}, now = ${new Date(NOW).toISOString()}`);

function localStorage_set(BD, key, value) {
  BD.settings.set(key, value);
}
