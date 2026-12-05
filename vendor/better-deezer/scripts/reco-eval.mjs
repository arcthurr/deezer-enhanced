// Offline evaluation of the recommendation engine (docs/recommandation.md § 7.1).
//   npm run reco:eval                          the synthetic log of test/fixtures/reco, recorded API answers
//   npm run reco:eval -- export.json           a log exported from Settings › Recommendations (recorded answers only)
//   npm run reco:eval -- export.json --live    same, asking api.deezer.com for what is not recorded
//   options: --days 14 (held-out window), --kind foryou|discovery, --listenbrainz
//
// The last `days` of the log are hidden; a mix of 50 is built from the rest, as if
// it were the moment the window starts. Then, against the tracks you really played
// to the end or liked in the hidden window:
//   recall@50   share of those tracks (and of their artists) found in the mix
//   NDCG@50     the same, rewarding hits near the top
// Baseline: the same candidates ranked by Deezer popularity (rank) alone.
import { readFileSync } from "node:fs";
import { loadReco, fixtureFetch, readFixtures, readLog } from "../test/reco-kit.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i < 0 ? fallback : args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true;
};
const file = args.find((a) => !a.startsWith("--") && a.endsWith(".json"));
const days = Number(opt("days", 14));
const kind = opt("kind", "foryou");
const live = Boolean(opt("live", false));

const data = file ? JSON.parse(readFileSync(file, "utf8")) : { log: readLog() };
const log = (Array.isArray(data) ? data : data.log || []).filter((r) => r && r.trackId && Number.isFinite(r.startedAt)).sort((a, b) => a.startedAt - b.startedAt);
if (log.length < 30) {
  console.error(`Not enough history to evaluate (${log.length} records, 30 needed).`);
  process.exit(1);
}
const end = log.at(-1).startedAt;
const cutoff = end - days * 86400000;
const train = log.filter((r) => r.startedAt < cutoff);
const test = log.filter((r) => r.startedAt >= cutoff && r.endReason !== "seed-like" && (r.liked || r.endReason === "complete"));
if (!train.length || !test.length) {
  console.error(`The last ${days} days hold ${test.length} positive plays and the rest ${train.length} records: try another --days.`);
  process.exit(1);
}

const fixtures = readFixtures();
const recorded = fixtureFetch(fixtures);
const fetcher = live ? async (url) => (url in fixtures ? recorded(url) : fetch(url, { headers: { Accept: "application/json" } })) : recorded;
const BD = loadReco({ fetch: fetcher, settings: { "reco:discovery": 30, "reco:listenbrainz": Boolean(opt("listenbrainz", false)) } });
if (live) BD.net.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
Object.assign(BD.recoMix, { LB_BUDGET: 120000, LB_BOOST_WAIT: 120000, LB_GRACE: 120000 });

// The bandit draws at random: average `runs` mixes with seeded draws (same numbers every time).
const runs = Number(opt("runs", 10));
const seeded = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const mixes = [];
for (let i = 0; i < runs; i++) mixes.push(await BD.recoMix.compute({ kind, records: train, now: cutoff, rnd: seeded(i + 1) }));
const res = mixes[0];

const relTracks = new Set(test.map((r) => r.trackId));
const relArtists = new Set(test.map((r) => r.artistId));
const metrics = (list) => {
  const dcg = (hit) => list.reduce((s, t, i) => s + (hit(t) ? 1 / Math.log2(i + 2) : 0), 0);
  const ideal = (n) => Array.from({ length: Math.min(n, 50) }, (_, i) => 1 / Math.log2(i + 2)).reduce((a, b) => a + b, 0);
  const trackHits = list.filter((t) => relTracks.has(t.id)).length;
  const artistsFound = new Set(list.filter((t) => relArtists.has(t.artistId)).map((t) => t.artistId));
  return {
    "recall@50 (tracks)": trackHits / relTracks.size,
    "NDCG@50 (tracks)": dcg((t) => relTracks.has(t.id)) / ideal(relTracks.size),
    "recall@50 (artists)": artistsFound.size / relArtists.size,
    "NDCG@50 (artists)": (() => {
      const seen = new Set(); // each relevant artist counts once, at its first track
      return dcg((t) => relArtists.has(t.artistId) && !seen.has(t.artistId) && seen.add(t.artistId)) / ideal(relArtists.size);
    })()
  };
};
const mean = (list) => Object.fromEntries(Object.keys(list[0]).map((k) => [k, list.reduce((s, m) => s + m[k], 0) / list.length]));
const a = mean(mixes.map((m) => metrics(m.tracks.slice(0, 50))));
const b = metrics(res.candidates.slice().sort((x, y) => (y.track.rank || 0) - (x.track.rank || 0)).slice(0, 50).map((c) => c.track));
const fmt = (x) => x.toFixed(3);
console.log(`Better Deezer reco:eval — ${kind}, ${log.length} records, last ${days} days held out`);
console.log(`train ${train.length} records · held out: ${relTracks.size} tracks played through or liked, by ${relArtists.size} artists`);
console.log(`mix: ${res.tracks.length} tracks from ${res.candidates.length} candidates, mean of ${runs} draws of the bandit (${live ? "live + recorded answers" : "recorded answers only"})\n`);
console.log("metric".padEnd(22) + "Better Deezer".padStart(14) + "popularity".padStart(12));
for (const k of Object.keys(a)) console.log(k.padEnd(22) + fmt(a[k]).padStart(14) + fmt(b[k]).padStart(12));
if (!live && file) console.log("\nNote: without --live, artists that are not in the recorded answers bring no candidates.");
