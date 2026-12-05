# Privacy policy

*Better Deezer, browser extension, userscript and Windows app. Last updated: 2026-12-04. French version: [Confidentialité](confidentialite.md).*

Better Deezer is an unofficial, open-source skin for the Deezer web player. It has no server, no account, no analytics and no telemetry. The developer receives no data at all.

## Data stored on your device

Your settings, installed themes, the *Don't recommend* list and hidden home sections are stored in deezer.com's `localStorage` (keys starting with `bd:`). They never leave your browser or the Windows app. Uninstalling the extension and clearing deezer.com's site data removes them.

**Better Deezer Mix** (module on by default) keeps, in deezer.com's IndexedDB (database `better-deezer-reco`): a listening log (for each played track: its Deezer id, title, artist, duration, how long you listened, whether you skipped or liked it, the hour and weekday, where it was started from), a cache of the public API answers listed below, and what the engine learned (a few numbers). On the first run, while you are logged in, it imports your Deezer favorite tracks into that log. Nothing of this is sent anywhere. *Settings › Recommendations › Your data* exports it (JSON), imports it, or erases it; turning off the *Listening log* stops recording.

## Network requests

Better Deezer only makes the requests below, and only when you use the matching feature.

| When | To | What is sent |
| --- | --- | --- |
| You open the **Now playing** view (module on, lyrics source *Deezer*, the default) | `auth.deezer.com`, `pipe.deezer.com` (Deezer's own servers) | The same requests as Deezer's own Lyrics button. A short-lived token is obtained from your existing Deezer session (kept in memory for 4 minutes, never stored, never sent anywhere but Deezer), then the current track's ID is sent to get its lyrics. |
| Same, when Deezer has no lyrics for the track, or with the *LRCLIB only* source | `lrclib.net` | The current track's title, artist and duration, to find its lyrics. No cookies (`credentials: "omit"`). Results are kept for the session. |
| You start a **Better Deezer Mix** (home card, track menu, artist page), and in the background while a mix plays to prepare its next tracks | `api.deezer.com` (Deezer's public API) | Deezer artist and album ids, and artist names and track titles for searches: similar artists, radios, top tracks, new releases. No cookies, no token (`credentials: "omit"`). Answers are cached for 1 to 30 days. |
| Same, on the first run, when you are logged in (and again only if you click *Import my favorites*) | `www.deezer.com` (`gw-light.php`, Deezer's own page API, with your session) and `api.deezer.com/user/{id}/tracks` | Your user id, to read your favorite tracks once (the same call as Deezer's Favorites page). |
| You start a *For you* or *Discovery* mix while logged in | `api.deezer.com` (public API) | Your Deezer user id, to read your Flow and your playlists (the public `/user/{id}/flow`, `/user/{id}/playlists` and `/playlist/{id}/tracks`), used as extra candidates and to see which artists share your playlists. No cookie, no token. |
| You start a mix from a track, or a *For you* mix after recent likes | `www.deezer.com` (`gw-light.php`) | The id of a track, for Deezer's own "Mix inspired by this track". |
| You open a **mix page** while logged in | `www.deezer.com` (`gw-light.php`) | Nothing but your session: it reads which tracks are your favorites, to show the hearts. |
| You click a **heart** on a mix page | `www.deezer.com` (`gw-light.php`) | The track's id, to add it to or remove it from your favorites: the same call as Deezer's own heart. This is the only change Better Deezer ever makes to your account, and only on that click. |

gw-light reads are read-only by construction: the code only accepts `deezer.getUserData`, `favorite_song.getList`, `song.getSearchTrackMix` and `song.getFavoriteIds` and refuses any other method before a request is made. The heart's two writes (`song.addFavorites`, `song.removeFavorites`) sit in a separate list that is never used automatically: it refuses any call that does not come from a real click of yours. The page token these calls need (`checkForm`) stays in memory for at most 4 minutes, is never stored or logged, and only goes to Deezer.
| Same, **only if you turn on ListenBrainz** (*Settings › Recommendations › Sources*, off by default) | `musicbrainz.org`, `api.listenbrainz.org`, `labs.api.listenbrainz.org` (MetaBrainz, open data) | Artist names, ISRCs (from tracks you played), MusicBrainz ids and track titles, to find similar artists, radios and tags. Nothing about you, no account, no listening history. Answers are cached. With the option off, not a single request goes to these hosts. |
| You open the **Themes** tab | `raw.githubusercontent.com` | A plain download of `themes/index.json` (the theme Marketplace list), once per session. |
| You install a theme **from a link** | the link you entered | A plain download of that file. |
| You run `better-deezer update` or `status` (Windows app only) | `api.github.com`, `github.com` | A request for the latest release and, for `update`, its files. Nothing about you. |

Cover colors (header tint, accent from the cover) are read from Deezer's image CDN, which the page already loads.

Turn off the *Now playing* and *Better Deezer Mix* modules and never open the Marketplace, and Better Deezer makes no request at all.

Playing a mix goes through Deezer's own player: Better Deezer hands it a list of track ids, and Deezer loads them with your session exactly as when you press play on a track. Better Deezer writes nothing to your Deezer account (no playlist, no follow), except a like when you click the heart on a mix page.

## What Better Deezer does not do

- It does not collect, sell or share any personal data.
- It does not read your Deezer password, cookies or payment details, and never stores your session token.
- It does not track your browsing: it only runs on `https://www.deezer.com/*`.
- It does not load or run remote code. Themes are data (colors, sizes, font names and CSS); CSS that could load anything (`url()`, `@import`) or run code is rejected.

## Contact

Questions or concerns: open an issue at https://github.com/Gabizoc/Better-Deezer/issues. Security issues: see [SECURITY.md](../SECURITY.md).
