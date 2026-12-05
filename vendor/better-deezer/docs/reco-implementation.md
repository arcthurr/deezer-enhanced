# Recommendation engine — implementation plan

Companion to the study [`recommandation.md`](recommandation.md) (French; sources tested 2026-12-04). This file is the build plan: what to write, in which order, and when each step counts as done. It is written for a coding session working autonomously; the maintainer's decisions are already made below.

## Decisions (final)

| Question | Decision |
| --- | --- |
| ListenBrainz + MusicBrainz | **Off by default.** One-time opt-in card in the Mix UI and a toggle in *Settings › Recommendations*. When off, the engine runs on Deezer alone. |
| Last.fm | **Never.** Everything stays free and keyless. Track-level similarity comes from ListenBrainz `similar-recordings` (opt-in) and Deezer's own track mix (`song.getSearchTrackMix`, read-only gw-light). |
| Writing to the Deezer account | **Never automatic.** Writes only on explicit click: the heart on the mix page (`song.addFavorites` / `song.removeFavorites`, Deezer's own heart calls), through a separate write allowlist (`BD.recoLog.GW_WRITE`) that refuses anything but a trusted user click. A "Save as playlist" button may come later. Playback uses the queue only. |
| Storage | IndexedDB (`better-deezer-reco`), page origin. Nothing leaves the browser except the API calls listed in the study. |
| Version | Ship as **1.3.0** (bump `package.json`, CHANGELOG). Do not create or push tags: the maintainer pushes tags. |

## Non-negotiable project rules

Read `CONTRIBUTING.md` first. In short:
- CSS targets only `[data-bd]` / `[data-bd-role]` set by our JS, never Deezer's generated classes. All Deezer anchors live in `src/core/10-anchors.js`. Never move React-owned nodes.
- Every feature is `BD.feature({ id, setup, update, teardown })`, isolated, toggleable, and must not throw into the page. The engine must degrade silently: if an API or a Deezer internal changes, the rest of Better Deezer keeps working and the Mix UI says why.
- Design tokens only (`src/styles/00-tokens.css`): one violet accent, no gradients, no default icon sets. Look at existing modules (`nowplaying.js`, `settings.js`) and reuse their components and copy style.
- Every visible string goes through `BD.t(fr, en)` and gets entries in `src/i18n/{es,de,it,nl,pt}.json`.
- Zero-dependency build (`scripts/build.mjs` concatenates `src/core`, `src/features`, `src/main.js` in sorted order). No npm packages in the shipped code. No remote code.
- `npm run check` must pass (build, syntax check, Playwright smoke test on `test/fixture.html`). Add checks for everything new.
- Never commit cookies, tokens or `arl` values.

## Architecture in the code base

```
src/core/40-idb.js          tiny promise wrapper over IndexedDB (get/put/getAll/delete/clear, versioned stores)
src/core/41-net.js          per-host request queue: rate limit, timeout, retry with backoff, JSON cache with TTL in IDB
src/core/42-player.js       adapter over Deezer's player (dzPlayer): current song, position, state, play a list, add to queue
src/features/reco-log.js    listening journal (feature)
src/features/reco-engine.js sources, profile, generators, ranking, learning (no DOM)
src/features/reco.js        existing blocklist feature + Mix UI (home card, menu entries, "Why this track?", settings tab)
extension/page-bridge.js    extended: player read + play/queue commands (page world)
```

If a file grows past ~600 lines, split it (e.g. `reco-sources.js`, `reco-rank.js`). Keep the sorted-concatenation order in mind: core files must not depend on features.

### Player access (the main technical risk — do it first)

The extension's script runs in an isolated world; `window.dzPlayer` exists only in the page world. `extension/page-bridge.js` already answers `{bd: "song?"}`. Extend it into a small command protocol, still minimal and auditable:

- `state?` → `{ song: {id, title, artistId, artist, duration}, position, playing, context }`
- `play` with `{ ids: [trackId...], index }` → loads and plays a list
- `queue` with `{ ids }` → appends to the queue

The userscript and desktop builds run in the page world: `42-player.js` calls dzPlayer directly there, and goes through the bridge in the extension (same pattern as `currentSong()` in `nowplaying.js`, which should move to the adapter).

How to play a list is **unknown**. Find it in Deezer's web bundle (fetch `https://www.deezer.com/`, follow the JS chunks; search for `dzPlayer`, `playTracks`, `addNextSongs`, `setTrackList`, `trigger(`, `audioPlayer_`). Track objects in the player use Deezer's internal shape (`SNG_ID`, `SNG_TITLE`, `ART_NAME`, `DURATION`, `MD5_ORIGIN`, `TRACK_TOKEN`...): you may need the internal "song" data, which the page gets from `www.deezer.com/ajax/gw-light.php?method=song.getListData` (read-only, uses the session; `api_token` comes from `deezer.getUserData`). Document what you find in `docs/reco-implementation.md` (section "Findings").

Fallback if no reliable programmatic playback exists: the Mix opens a Better Deezer page/overlay listing the tracks with per-track play links (`/track/{id}`) and a clear note. Do not block the rest of the work on this.

Testing: the fixture gets a fake `window.dzPlayer` with the same methods, so smoke tests can assert calls.

## Steps

### V0 — foundations

1. `40-idb.js`, `41-net.js` (hosts: `api.deezer.com` ~ 10 req/s max with burst 20 [conservative, the real limit is unverified], `musicbrainz.org` strictly 1 req/s with `fmt=json` (browsers cannot set `User-Agent`; MusicBrainz accepts browser clients that stay within the rate), `api.listenbrainz.org` / `labs.api.listenbrainz.org` driven by `X-RateLimit-Remaining` / `X-RateLimit-Reset-In`). Cache: similar artists 30 days, top tracks 7 days, ID mappings forever, 404 results 7 days.
2. `42-player.js` + bridge protocol; investigate list playback (above).
3. `reco-log.js`: sample the player every second; on track change write one record `{trackId, artistId, artist, title, duration, listened, endReason: "complete"|"skip"|"stop", startedAt, hour, weekday, source}`. `source` is `"bd-mix:<generator>"` when the track came from our mix. Likes: observe the dock heart (`[data-testid]` anchors via `10-anchors.js`). Cap: 50 000 records, oldest dropped.
4. Seed on first run: the user's favorites. Try, in order: public API `/user/{id}/tracks` (user id from the page: find it in anchors/page data), then `pipe.deezer.com` GraphQL with the short JWT already used for lyrics (read-only), then nothing. Record seed items as `endReason: "seed-like"`.

Done when: smoke test covers the log with the fake player; on real deezer.com, playing 3 tracks writes 3 correct records (`__betterDeezer.reco.log()` in the console prints them).

### V1 — the Mix (Deezer only)

5. Profile (pure functions, unit-testable): artist affinity with two half-lives (60 days, 2 years), signal weights from the study §4.1, per-context offsets (morning/day/evening/night × weekday/weekend), fatigue over 14 days.
6. Generators G1 (related of top 20 artists → their top tracks), G3 (artist radios), G6 (rediscovery from the log), G7 (new releases of top artists, last 60 days). Each candidate carries `{trackId, artistId, generator, reasons[]}`.
7. Ranking: the linear score of the study §4.5 with hand-set weights; Familiar ↔ Discovery slider (already in settings) drives the novelty weight; filters (blocklist, hide explicit, already queued, played in the last 3 days); diversity re-rank (max 2 per artist per 20, no consecutive same artist; early session: no 3 discoveries in a row).
8. UI:
   - Home: a "Better Deezer Mix" card at the top with *For you*, *Discovery*, *Rediscover* (respect the existing home section settings).
   - "Start a mix from this track/artist" in the track and artist context menus.
   - Now playing: "Why this track?" line when the track comes from our mix (reasons from generators, e.g. "Close to Niska and Dadju, which you play often in the evening · found by Deezer").
   - Settings: a *Recommendations* tab (move the existing blocklist there): slider, sources toggles, data controls (export JSON, import, erase all).
   - Mix is played in batches of 20; when 3 tracks remain, compute and append the next batch.
   - Cold start (< 20 log records and no favorites): ask for 3 artists via the existing search component.

Done when: a 50-track mix is produced in < 3 s with a warm cache and < 40 requests cold (log request counts in `__betterDeezer.reco.stats()`); smoke tests cover ranking, diversity and filters with recorded API fixtures (`test/fixtures/reco/*.json`).

### V1.5 — ListenBrainz (opt-in)

9. Opt-in card + toggle. Off: no request to MetaBrainz hosts at all (test it).
10. Mapping Deezer artist → MBID: MusicBrainz `isrc/{isrc}` from one of the artist's tracks, fallback artist search by name with a strict name match; cache forever. Recording MBID → Deezer track: LB `metadata/recording` → ISRC via MusicBrainz → `api.deezer.com/track/isrc:{isrc}`, fallback Deezer search `artist:"…" track:"…"` with duration ± 3 s.
11. Generators G2 (second circle), G4 (LB `lb-radio/artist/{mbid}` on recent likes' artists), G5 (LB `lb-radio/tags` on dominant tags). Source convergence feature: an artist suggested by both Deezer and LB gets a boost.
12. Privacy: update `docs/privacy.md` and `docs/confidentialite.md` (what is sent to musicbrainz.org / listenbrainz.org, only when enabled), `docs/modules.md`, and `store/README.md` (data disclosure: Website content now also cites MetaBrainz). No new manifest permission is needed (CORS is open), verify it.

### V2 — learning and dashboard

13. Online logistic regression on the score features (positive: complete or like; negative: skip < 30 s), L2-regularized, weights clamped, starts after 20 mix-sourced events.
14. Thompson sampling over generators (Beta per generator × context) to set each generator's share of the next batch.
15. Dashboard in the Recommendations tab: skip rate of our mixes vs. other sources (Flow included, from `context`), liked discoveries, top artists now.
16. `npm run reco:eval` (Node, no deps): replays an exported log (hold out the last 14 days), reports recall@50 and NDCG@50 against a popularity baseline. It may stub network with the recorded fixtures.

### V2.5 — pushed further (maintainer request, 2026-12-04)

All free and keyless, in this priority order:

1. **Session reactivity**: two quick skips on an artist drop it from the session's next batches, two on the same seed artist push that cluster down. Now playing gets "Less like this" (skip, artist out of mixes for 30 days) and "More like this" (5 neighbours right after the playing track).
2. **Daily mixes**: 3 to 6 taste clusters of the top 40 artists (related-artist graph, weighted label propagation), named after their top artists, cover mosaics, one-click tiles under the Mix card, cached for the day.
3. **Deezer's own output reranked** (logged in): Flow and own playlists as candidate pools, playlist co-occurrence as a ranking feature (`cooc`). Public-playlist co-occurrence via `/search/playlist` was skipped: too many requests per mix for its value.
4. **Moods**: Chill, Focus, Energy, Party, Night from Deezer's public mood radios (picked by title, not fixed ids), reranked by taste.
5. **Weekly discoveries**: 30 tracks made on the first visit of the week, kept until Sunday, "New" badge until played.

Every home block can be hidden (Settings › Home and › Recommendations).

### Wrap-up

17. Docs: `docs/guide.md` section, README feature list (English README and README.fr.md), CHANGELOG `1.3.0`, bump `package.json`. Update "Findings" here.
18. `npm run check` green. Run `node test/cdp-inject.mjs` (or the Playwright + proxy approach) against real deezer.com logged out, to make sure nothing throws and the Mix degrades gracefully without a session.

## Working agreement for the coding session

- Branch: `claude/reco-engine`, small commits, push often. Do not push to `main`; the coordinating session reviews and merges.
- When blocked on a decision, message the coordinating session (its id is in your first prompt) with `send_message`; keep working on other steps meanwhile.
- When a step's "Done when" passes, say so in the commit message.
- At the end, send a summary: what works, what does not, findings about Deezer internals, how it was tested.

## Findings

Studied on 2026-12-04 in Deezer's web bundle (`app-web.e82afc27`, `legacy.b619e897`) and tested live on www.deezer.com, logged out, through Playwright.

### Playing a list of tracks

`window.dzPlayer` (page world) exposes, among others: `play`, `loadTracks`, `onLoadedTracks`, `setTrackList`, `enqueueTracks`, `addNextTracks`, `playTrackAtIndex`, `getTrackList`, `getIndexSong`, `getNbSongs`, `getContext`, `getCurrentSong`, `getPosition`, `getDuration`, `isPlaying`, `removeTracks`, `replaceTracks`, `control`.

- **Play a list:** `dzPlayer.play({ type: "track", id: ["3135556", "3135553"], context: { ID, TYPE: "track_page" }, index: 0, radio: false, autoplay: true })`. With no `data`, `play()` calls `loadTracks()`, which maps `type: "track"` to `gw-light.php?method=song.getListData` with `sng_ids` (an array is accepted), then `onLoadedTracks()` → `play()` again with the songs. The request uses the page's own session and `api_token`, exactly like any play button: we never touch tokens. `play()` resolves `false` right away (it only started loading); the track list is in place about 0.5 s later.
- **Append to the queue:** same call with `addQueue: true, insertIndex: dzPlayer.getNbSongs(), autoplay: false`. Without `insertIndex`, `addQueue` inserts right after the current track (Deezer's "play next" queue); with it, `setTrackList` passes the index through and the ids land at the end.
- **Context:** `context.TYPE` must be a key of Deezer's `log_contexts` map (`track_page`, `album_page`, `playlist_page`...). We send `track_page` with the first track's id, the same as playing a track from its page: nothing new reaches Deezer's listening logs. Our own mix is recognized locally (`BD.recoMix.sourceOf`).
- Works logged out too (full tracks play in the logged-out web player as of today).
- `getCurrentSong()` returns the internal song object: `SNG_ID, SNG_TITLE, VERSION, ART_ID, ART_NAME, ARTISTS, ALB_ID, ALB_TITLE, ALB_PICTURE, DURATION, EXPLICIT_LYRICS, ISRC, RANK_SNG, GENRE_ID, …` and also `TRACK_TOKEN`, `MEDIA`, `RIGHTS`. The adapter and the bridge copy only the public fields; tokens never leave the page world.
- `getPosition()` is in seconds (float), `getDuration()` a string of seconds, `getContext()` `{ ID, TYPE, CONTEXT_ID }`.

### User data and favorites

- `gw-light.php?method=deezer.getUserData` (same origin, empty `api_token`) returns `USER.USER_ID` (0 when logged out) and `checkForm`, the `api_token` for other gw-light calls.
- Deezer's own Favorites page calls `favorite_song.getList { user_id, start, nb }` and `song.getFavoriteIds`; history is `user.getSongsHistory`.
- "Mix inspired by this track" is `song.getSearchTrackMix { sng_id, start_with_input_track }`: about 80 songs, works logged out too (Daft Punk "Harder, Better…" → Robot Rock, Aerodynamic, Justice "D.A.N.C.E."…). Used as the Deezer side of G4 and in track mixes.
- `gw()` only accepts `deezer.getUserData`, `favorite_song.getList`, `song.getSearchTrackMix` (throws otherwise; smoke-checked). `checkForm` lives in memory for 4 minutes at most.
- ListenBrainz labs `similar-recordings/json` (one recording MBID, CORS `*`) gives track-level neighbours with names; the recording MBID comes from the track's ISRC through MusicBrainz. It replaces Last.fm, dropped by the maintainer (everything keyless). The pipe.deezer.com GraphQL queries for favorite *tracks* are not in the chunks a logged-out page loads (only `LovedMasthead`, `UserFavoriteArtistsRaw`, playlists), so the seed uses the public API first (`/user/{id}/tracks`, public profiles), then `favorite_song.getList` (read-only, same origin) instead of guessing a GraphQL query.
- `api.deezer.com` answers `Access-Control-Allow-Origin: https://www.deezer.com` (checked with curl and from the page).

### Track menus and artist pages

- Every track row has a "⋯" button (`aria-haspopup="dialog"`, `aria-controls="popover-content-…"`). The menu it opens is `section[data-testid="context-menu-content"]` with that id; Deezer keeps one mounted per row, **empty**, and renders the entries (`ul > li > button`) only on click, while the popover is still fading in (`visibility: hidden`). So the anchor tests for entries, not visibility, and the row is found back through `aria-controls`.
- Rows give the title (`[data-testid="title"]`, prefixed "1. " on artist pages) and artist links (`a[href*="/artist/"]`, absent on artist pages), never the track id: "Mix from this track" resolves it with `api.deezer.com/search?q=artist:"…" track:"…"` (same artist id required).
- Artist pages: the masthead's action group is the `ul[role="group"]` around `data-testid="artist-play-button"` (Deezer's own "Mix" = artist smart radio), `artist-favorite-button` and a "⋯". Our button goes at its end.
- Calling `dzPlayer.playTrackAtIndex()` from outside makes Deezer log two "Play without id/type" errors (its `_play` → `loadTracks` path): the adapter never calls it.

### MetaBrainz (tested 2026-12-04)

- `musicbrainz.org/ws/2` answers **403 "has not identified itself"** to clients with a short User-Agent (Node's default). A full browser User-Agent passes, but from this test environment's shared egress it often got **503 "busy"**. So MusicBrainz is optional in practice: no retry with backoff, a breaker (2 failures → 2 minutes off), failed lookups retried after 5 minutes, MBIDs cached forever. The fixture recorder identifies itself (`BetterDeezer-fixture-recorder/1.3 (…)`) and got answers.
- `api.listenbrainz.org/1/metadata/lookup` (name → MBID) now needs a token (401): Deezer → MBID has to go through MusicBrainz (`isrc/{isrc}` with an ISRC from the log, then `artist/?query=artist:"…"` with an exact name and score ≥ 90).
- `api.listenbrainz.org/1/metadata/artist/?artist_mbids=a,b,…&inc=tag` (batched) gives tags and `rels`, where `"free streaming"` is often `https://www.deezer.com/artist/{id}`: MBID → Deezer artist without MusicBrainz. `rels` holds one URL per kind, so for some artists it is Spotify's: then Deezer's artist search with the exact name.
- `labs.api.listenbrainz.org/similar-artists/json` takes **one** MBID per request (a comma list is a 400).
- `lb-radio/artist/{mbid}` and `lb-radio/tags` return recording MBIDs only; `metadata/recording/?recording_mbids=…&inc=artist` (batched) adds names and lengths, then Deezer's search with a ±3 s duration check finds the track. Rate limit headers: `X-RateLimit-Limit: 30`, `X-RateLimit-Remaining`, `X-RateLimit-Reset-In`.
- With ListenBrainz on, a mix never waits for it: what arrives by the end of Deezer's part (+0.8 s) counts, the rest is cached for the next mix. On deezer.com: 2.3 s cold, 20 ms warm.

### Measures

| | Requests (cold) | Time (cold → warm) |
| --- | --- | --- |
| For you, Deezer only (deezer.com, logged out, synthetic log) | 29 | 1.8 s → 14 ms |
| Discovery, Deezer only (fixtures) | about 37 | 2.2 s → 10 ms |
| Mix from a track (real track menu on deezer.com) | 15 | 1.2 s |
| For you + ListenBrainz (fixtures recording, MusicBrainz paced at 1/s) | 55 | 30 s once, then cached |

`npm run reco:eval` on the synthetic log (last 14 days held out, mean of 10 bandit draws): artist recall@50 1.00 vs 0.89 for the popularity baseline, artist NDCG@50 0.77 vs 0.75; track recall@50 0.42 vs 0.55. The synthetic positives are the artists' most popular tracks by construction, and 30 % of the mix goes to new artists, so the track-level baseline is flattered; a real exported log is the meaningful test (`npm run reco:eval -- export.json --live`).

### First logged-in test (desktop app, 2026-12-04)

- **Favorites not imported** → the cold-start picker showed for an account with favorites. The import ran 5 s after load and marked itself done even when it read nothing, and any early click on *For you* showed the picker for good. Now: the import starts 1.2 s after load; a click while it runs shows "Importing your favorites…" and waits; it is marked done only when it read favorites (or Deezer says there are none), otherwise it reports the failing step and retries on the next load; dates are normalized (seconds, milliseconds or text), so a bad one cannot break the profile. Status and last error (no token) in `__betterDeezer.reco.stats().seed` and in *Settings › Recommendations › Your data*. The exact cause in the app could not be reproduced here (no account): the status line will name it if it happens again.
- **Card outside the content column**: Deezer pads inside its sections, so a sibling block started under the rail and ran to the edge. The container now takes the section titles' left edge and the sections' right gutter (measured), like the greeting.
- **ListenBrainz banner**: one dismissible line, after 3 mixes played, details in a tooltip and a link to the privacy page.

### Effortless use (UX brief, 2026-12-05)

Measured on real deezer.com (Playwright, logged out, synthetic history), from the click to Deezer's player `isPlaying()` and to the first sound (`getPosition() > 0`). "Ours" is the click → `dzPlayer.play()` part, the rest is Deezer loading the list (`song.getListData`), its license check and the audio.

| | Clicks to music | Ours | To first sound |
| --- | --- | --- | --- |
| Before (fad7171), cold *For you* | 1 (+ the picker, wrongly, for an account with favorites) | 2.6 s | 3.4 s |
| Before, warm *For you* | 1 | 0.43 s | 0.9 s |
| Before, fully cached Discovery | 1 | 24 ms | 0.54 s |
| After, any prepared mix (computed in idle time after the home loads) | 1 (big Play, or any tile) | 0–1 ms | 0.49–0.92 s, median ≈ 0.7 s (one outlier at 1.36 s) |
| Deezer's own album play button, for reference | 1 | — | 0.69–0.70 s |

The < 300 ms target is out of reach through Deezer's player: its own pipeline (list fetch with the session, license, media URL, buffering) takes 0.4–0.7 s on its own, as its album play shows. What we control is now zero, and the play call happens inside the click's user activation (the 3 s cold path risked missing it). Playing tracks from our own song objects would skip `song.getListData`, but needs track tokens: excluded by design.

What changed for the user: one big Play on the card (For you), Discovery / Rediscover as chips, the Familiar ↔ Discovery dial on the card; one carousel with filter chips instead of three sections; a click anywhere on a tile (or Enter) plays; the playing mix shows an equalizer, pause / resume, "Playing: Daily mix 2 · 14/20", "Stop after this batch", and "Resume your mix" after a reload; Less / More like this in the player bar (Shift + − / Shift + +) and "Why this track?" as the title's tooltip; real album mosaics or generated covers (never empty); chart avatars for the cold start; "Better Deezer Mix from this album / playlist / artist" in card menus.

Not verified live: card menus in the Ctrl K search results (they use the same `context-menu-content` component as home cards, so the same code applies, but the logged-out search popover here had no "⋯"); the home itself on deezer.com (logged out, the home is a marketing page): covered by the smoke test, which runs the userscript build in the page world like the desktop app.

### The mix page (maintainer request, 2026-12-05)

`src/features/reco-page.js`. A click on a tile (or Enter) opens the mix as a Deezer-like playlist page; the tile's round button (or Space) still plays at once.

- **Where:** a section inserted right after Deezer's content node (`BD.anchors.page()`), which is only hidden by an attribute (`data-bd-mixpage-hidden`), never moved; it takes the node's margins, so the rail, the top bar and the player stay. If Deezer re-renders, the page is put back.
- **History:** opening pushes an entry with the **same URL** and Deezer's own `history.state` plus `{ bdMix }`, so neither router (path routing on the website, hash routing in the Windows app) navigates. `popstate` with `bdMix` reopens the page (Forward), without it closes it (Back); Escape closes and steps back; any route change (a native link) closes it. Our own artist / album links set `location.hash` in hash mode and `pushState` + a `popstate` event on the website, the way Deezer's router listens.
- **Playback:** a row plays the whole list (up to 200 ids) from its index (`BD.recoMix.start(..., { tracks, index, all: true })` → `dzPlayer.play({ index })`), so Deezer's own previous / next work across the mix. The playing row is matched by track id every 2 s.
- **Heart:** the state comes from `song.getFavoriteIds` (the read Deezer's Favorites page makes; added to the read allowlist). Toggling uses `song.addFavorites` / `song.removeFavorites` with `{ IDS: [id], CTXT }`, the calls of Deezer's own heart (bundle 2026-12-05), through `BD.recoLog.gwWrite`, which only accepts those two methods and only with a trusted `click` event. Logged out, the heart shows the log's likes and a click explains it needs a Deezer login.
- **Verified** in the smoke test with the userscript build and through the extension bridge: open (Enter), header, table, play from row 3 (double-click) and row 5 (bridge), highlight, filter, row menu, remove, heart (refused without a trusted click, sent on a click), Back / Forward / Escape, a native link, and the same in hash routing. Screenshots: `reco-mixpage-dark.png`, `reco-mixpage-light.png`. Not verified live on deezer.com: the heart's write (needs a logged-in account).

### Deviations from the plan

- **Seed:** public `/user/{id}/tracks`, then gw-light `favorite_song.getList` (what Deezer's Favorites page calls) instead of pipe.deezer.com GraphQL, whose favorite-tracks query is not in the logged-out bundle.
- **Generators:** a "favorites" generator (tracks of the log you finished or liked, not in the last 3 days, zero requests) keeps *For you* near its discovery target; G2 (second circle) uses Deezer's related artists at two levels and works without ListenBrainz.
- **Hide explicit** reuses the existing `pages:hideExplicit` setting (same switch on album pages and in *Recommendations*).
- **Bandit prior:** Beta(4, 4) instead of Beta(1, 1), so a new user's first mixes are not dominated by one source by chance.
- **Artist mixes** open with the artist's own best track (`arrange(…, { first })`).
