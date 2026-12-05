// Smoke test: load dist/better-deezer.user.js into Chromium on test/fixture.html,
// served at https://www.deezer.com/fr/ so the payload's host guard passes.
//   npm run build && npm test
// Uses the Playwright found on the machine (not a project dependency: the build stays dependency-free).
// Screenshots go to test/.out/ (git-ignored).
import { createRequire } from "node:module";
import { readFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("Playwright not found. Install it globally (npm i -g playwright) to run the smoke test.");
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.env.BD_SHOTS || join(root, "test/.out");
mkdirSync(out, { recursive: true });
const fixture = readFileSync(join(root, "test/fixture.html"), "utf8");
const payload = readFileSync(join(root, "dist/better-deezer.user.js"), "utf8");

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.route("https://www.deezer.com/**", (route) =>
  route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: fixture })
);
// Same path as the desktop launcher: injected at document start, before the DOM exists.
await context.addInitScript({ content: payload });

let googleFontRequests = 0;
await context.route(/fonts\.(googleapis|gstatic)\.com/, (route) => {
  googleFontRequests++;
  route.abort();
});
// Community theme registry (raw.githubusercontent.com): serve the repository's own index.
const registry = readFileSync(join(root, "themes/index.json"), "utf8");
await context.route("https://raw.githubusercontent.com/**", (route) =>
  route.fulfill({ status: 200, contentType: "application/json", body: registry, headers: { "access-control-allow-origin": "*" } })
);
// LRCLIB (lyrics): a fixed synced answer for the fixture's track.
await context.route("https://lrclib.net/**", (route) =>
  route.fulfill({
    status: 200,
    contentType: "application/json",
    headers: { "access-control-allow-origin": "*" },
    body: JSON.stringify({ trackName: "One More Time", artistName: "Daft Punk", duration: 320, instrumental: false, syncedLyrics: "[00:00.50] One more time\n[01:05.00] We're gonna celebrate\n[01:10.00] Oh yeah, all right\n[01:15.00] Don't stop the dancing\n[01:20.00] \n[02:00.00] One more time" })
  })
);
// Deezer's own lyrics (auth.deezer.com token + pipe.deezer.com GraphQL). `deezerLyrics`
// is null until the word-by-word test sets it, so the first runs fall back to LRCLIB.
let deezerLyrics = null;
const cors = { "access-control-allow-origin": "https://www.deezer.com", "access-control-allow-credentials": "true", "access-control-allow-headers": "authorization, content-type, accept", "access-control-allow-methods": "POST, OPTIONS" };
await context.route("https://auth.deezer.com/**", (route) =>
  route.request().method() === "OPTIONS" ? route.fulfill({ status: 204, headers: cors }) : route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify({ jwt: "test-jwt" }) })
);
await context.route("https://pipe.deezer.com/**", (route) => {
  if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  const auth = route.request().headers().authorization;
  return route.fulfill({ status: 200, contentType: "application/json", headers: cors, body: JSON.stringify({ data: { track: { id: "3135556", lyrics: auth === "Bearer test-jwt" ? deezerLyrics : null } } }) });
});
// api.deezer.com (recommendations): recorded answers (test/fixtures/reco/deezer.json);
// unknown URLs get Deezer's "no data" error. MetaBrainz hosts are counted: they must stay at 0.
const recoFixtures = JSON.parse(readFileSync(join(root, "test/fixtures/reco/deezer.json"), "utf8"));
const recoLog = JSON.parse(readFileSync(join(root, "test/fixtures/reco/log.json"), "utf8"));
const deezerApiCalls = [];
await context.route("https://api.deezer.com/**", (route) => {
  const url = route.request().url();
  deezerApiCalls.push(url);
  if (/\/image(\?|$)/.test(url)) return route.fulfill({ status: 200, contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 4 4"><rect width="4" height="4" fill="#5a3a8a"/></svg>' });
  const body = url in recoFixtures ? recoFixtures[url] : { error: { type: "DataException", message: "no data", code: 800 } };
  route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "https://www.deezer.com" }, body: JSON.stringify(body) });
});
// gw-light.php (Deezer's page API): logged-out getUserData and a synthetic track mix. Every method asked is recorded, to check the allowlist.
const gwCalls = [];
// A logged-in user for the favorites import test (0 = logged out); favorite_song.getList can be slowed down.
const gw = { user: 0, favDelay: 0 };
await context.route("https://www.deezer.com/ajax/gw-light.php**", async (route) => {
  const method = new URL(route.request().url()).searchParams.get("method");
  gwCalls.push(method);
  if (method === "favorite_song.getList" && gw.favDelay) await new Promise((r) => setTimeout(r, gw.favDelay));
  const favs = recoLog.filter((r, i, all) => all.findIndex((x) => x.trackId === r.trackId) === i).slice(0, 40);
  const results =
    method === "deezer.getUserData"
      ? { USER: { USER_ID: gw.user }, checkForm: "test-check-form" }
      : method === "favorite_song.getList"
        ? { data: favs.map((r, i) => ({ SNG_ID: r.trackId, SNG_TITLE: r.title, ART_ID: r.artistId, ART_NAME: r.artist, ALB_ID: r.albumId, DURATION: String(r.duration), RANK_SNG: String(r.rank), EXPLICIT_LYRICS: r.explicit ? "1" : "0", DATE_ADD: i % 2 ? Math.floor(r.startedAt / 1000) : new Date(r.startedAt).toISOString().replace("T", " ").slice(0, 19) })), total: favs.length }
      : method === "song.getFavoriteIds"
        ? { data: favs.slice(0, 10).map((r) => ({ SNG_ID: r.trackId })), total: 10 }
      : method === "song.addFavorites" || method === "song.removeFavorites"
        ? true
      : method === "song.getSearchTrackMix"
        ? { data: Array.from({ length: 20 }, (_, i) => ({ SNG_ID: String(880001 + i), SNG_TITLE: `Neighbour song ${i}`, ART_ID: String(77001 + (i % 10)), ART_NAME: `Neighbour ${i % 10}`, DURATION: "200", RANK_SNG: "500000", EXPLICIT_LYRICS: "0" })) }
        : {};
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ error: [], results }) });
});
const metabrainzCalls = [];
await context.route(/(musicbrainz\.org|listenbrainz\.org)/, (route) => {
  metabrainzCalls.push(route.request().url());
  route.abort();
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

const open = async (setup) => {
  await page.goto("https://www.deezer.com/fr/");
  if (setup) {
    await page.evaluate(setup);
    await page.reload();
  }
  await page.waitForFunction(() => window.__betterDeezer && document.documentElement.dataset.bd === "on");
  await page.waitForTimeout(150);
};
const $eval = (fn, arg) => page.evaluate(fn, arg);
const shot = (name) => page.screenshot({ path: join(out, `${name}.png`) });

// ---------- Boot ----------
await open(() => localStorage.clear());
await page.waitForSelector("#bd-welcome", { timeout: 4000 }).catch(() => {});
check("first run shows the welcome card", await $eval(() => !!document.getElementById("bd-welcome")));
await shot("welcome");
const primary = page.locator("#bd-welcome .bd-btn").last();
await primary.hover();
await page.waitForTimeout(200);
check("welcome primary button keeps a light background on hover", (await primary.evaluate((b) => getComputedStyle(b).backgroundColor)) !== "rgb(28, 26, 31)" && !(await $eval(() => document.getElementById("bd-welcome").hasAttribute("data-bd"))), await primary.evaluate((b) => getComputedStyle(b).backgroundColor));
await page.locator("#bd-welcome button", { hasText: "Plus tard" }).click();
await page.waitForTimeout(300);
check("welcome card is shown only once", await (async () => { await page.reload(); await page.waitForTimeout(2200); return $eval(() => !document.getElementById("bd-welcome")); })());
check("boots once (no double injection)", (await $eval(() => document.querySelectorAll("#bd-style").length)) === 1);
const health = await $eval(() => window.__betterDeezer.health());
const visibleAnchors = ["topbar", "page", "searchField", "searchContainer", "volumeButton", "rail", "dock", "playButton", "progressInput", "likeButton"];
const missing = visibleAnchors.filter((k) => !health[k]);
check("anchors resolve on the fixture", missing.length === 0, missing.join(", "));

// ---------- 1. Themes ----------
check("dark theme by default", (await $eval(() => document.documentElement.dataset.bdTheme)) === "dark");
const tempoBg = () => $eval(() => getComputedStyle(document.body).getPropertyValue("--tempo-colors-background-neutral-primary-default").trim());
const bodyBg = () => $eval(() => getComputedStyle(document.body).backgroundColor);
check("Tempo tokens bridged to --bd-* (dark)", (await bodyBg()) === "rgb(11, 10, 12)", await bodyBg());
await shot("1-dark");
await $eval(() => window.__betterDeezer.theme("light"));
check("light theme applies live", (await bodyBg()) === "rgb(245, 243, 240)", await bodyBg());
await shot("1-light");
await page.emulateMedia({ colorScheme: "dark" });
await $eval(() => window.__betterDeezer.theme("system"));
check("system follows prefers-color-scheme: dark", (await $eval(() => document.documentElement.dataset.bdTheme)) === "dark");
await page.emulateMedia({ colorScheme: "light" });
await page.waitForTimeout(50);
check("system follows prefers-color-scheme: light", (await $eval(() => document.documentElement.dataset.bdTheme)) === "light");
await $eval(() => window.__betterDeezer.theme("dark"));
void tempoBg;

// ---- more checks are appended per feature below ----
// ---------- 2. Volume ----------
const vol = () => $eval(() => ({ volume: __fake.volume, mutes: __fake.mutes, open: document.querySelector(".bd-volume")?.dataset.open }));
check("volume slider inserted before Deezer's button", await $eval(() => document.querySelector(".bd-volume")?.nextElementSibling?.dataset.testid?.startsWith("volume_button")));
await page.click('[data-testid^="volume_button"]');
let v = await vol();
check("click on icon opens the slider (no native mute)", v.open === "true" && v.mutes === 0, JSON.stringify(v));
check("accent ring on the icon", (await $eval(() => getComputedStyle(document.querySelector('[data-testid^="volume_button"]')).boxShadow)).includes("inset"));
await page.waitForTimeout(300);
await shot("2-volume-open");
const box = await page.locator('[data-testid^="volume_button"]').boundingBox();
await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
await page.mouse.wheel(0, -100);
await page.waitForTimeout(400);
v = await vol();
check("wheel up on the icon raises Deezer's volume", Math.abs(v.volume - 0.55) < 0.011, JSON.stringify(v));
const sbox = await page.locator(".bd-volume input").boundingBox();
await page.mouse.move(sbox.x + sbox.width / 2, sbox.y + sbox.height / 2);
await page.mouse.wheel(0, 100);
await page.mouse.wheel(0, 100);
await page.waitForTimeout(400);
v = await vol();
check("wheel down on the slider lowers it", Math.abs(v.volume - 0.45) < 0.011, JSON.stringify(v));
await page.mouse.click(sbox.x + sbox.width * 0.9, sbox.y + sbox.height / 2);
await page.waitForTimeout(400);
v = await vol();
check("dragging/clicking the slider sets the volume", v.volume > 0.8, JSON.stringify(v));
check("Deezer's hover popup is hidden", await $eval(() => { const m = document.querySelector('[data-testid="volume_menu"]'); return !m || getComputedStyle(m.closest('[data-bd="volume-native"]') || m).opacity === "0"; }));
check("bubble shows the percentage while adjusting", (await $eval(() => document.querySelector(".bd-volume-bubble").textContent)).endsWith("%"));
await page.click('[data-testid^="volume_button"]');
check("re-click while open = Deezer's mute", (await vol()).mutes === 1 && (await vol()).open === "true");
await page.click('[data-testid^="volume_button"]');
await page.keyboard.press("Escape");
check("Escape folds it back", (await vol()).open === "false");
await page.click('[data-testid^="volume_button"]', { modifiers: ["Alt"] });
check("Alt+click keeps Deezer's mute", (await vol()).mutes === 3);
await page.click('[data-testid^="volume_button"]', { modifiers: ["Alt"] });

// ---------- 3. Rail ----------
const railBox = () => $eval(() => {
  const r = document.querySelector('[data-bd="rail"]');
  const b = r.getBoundingClientRect();
  const links = [...r.querySelectorAll("a, button")].filter((a) => a.getBoundingClientRect().width).map((a) => { const x = a.getBoundingClientRect(); return x.left + x.width / 2; });
  return { collapsed: r.dataset.bdCollapsed, top: b.top, bottom: b.bottom, cx: b.left + b.width / 2, links, height: b.height };
});
await page.waitForTimeout(400);
let rb = await railBox();
const areaMid = (900 - 80 - 12) / 2;
check("collapsed rail is detected", rb.collapsed === "true");
check("collapsed rail is centered vertically", Math.abs((rb.top + rb.bottom) / 2 - areaMid) < 8 && rb.height < 600, `mid ${((rb.top + rb.bottom) / 2).toFixed(0)} vs ${areaMid}, h ${rb.height.toFixed(0)}`);
check("collapsed rail entries are centered horizontally", rb.links.every((x) => Math.abs(x - rb.cx) < 2), rb.links.map((x) => x.toFixed(0)).join(","));
check("active page marked in the rail", (await $eval(() => document.querySelector('[data-bd="rail"] [data-bd-active="true"]')?.getAttribute("href"))) === "/fr/");
// Desktop app: deezer.com/fr/ routed on the hash (#/fr/...), so every link shares the path /fr/.
await $eval(() => {
  history.replaceState(null, "", "/fr/#/fr/");
  document.querySelectorAll('[data-bd="rail"] a[href^="/fr"]').forEach((a) => a.setAttribute("href", "#" + a.getAttribute("href")));
  document.body.append(document.createElement("i")); // wake the observer
});
await page.waitForTimeout(300);
const hashActive = await $eval(() => [...document.querySelectorAll('[data-bd="rail"] [data-bd-active="true"]')].map((a) => a.getAttribute("href")));
check("hash routing (desktop app): only Home is active in the rail", hashActive.length === 1 && hashActive[0] === "#/fr/", JSON.stringify(hashActive));
await $eval(() => {
  document.querySelectorAll('[data-bd="rail"] a[href^="#/"]').forEach((a) => a.setAttribute("href", a.getAttribute("href").slice(1)));
  history.replaceState(null, "", "/fr/");
  document.body.append(document.createElement("i"));
});
await page.waitForTimeout(300);
// Deezer hides its carousels' scrollbars with `scrollbar-width: none` on a generated class: ours must not override it.
check("Deezer's hidden scrollbars stay hidden", await $eval(() => {
  const st = document.createElement("style");
  st.textContent = ".fake-carousel { scrollbar-width: none; overflow-x: scroll; }";
  const el = document.createElement("div");
  el.className = "fake-carousel";
  document.head.append(st);
  document.body.append(el);
  const ok = getComputedStyle(el).scrollbarWidth === "none";
  el.remove();
  st.remove();
  return ok;
}));
check("no css-xxxx class in our stylesheet", !(await $eval(() => /\.css-[a-z0-9]/i.test(document.getElementById("bd-style").textContent))));
const hoverLink = page.locator('[data-bd="rail"] a[href="/fr/channels/explore/explore-tab"]');
await hoverLink.hover();
await page.waitForTimeout(250);
check("rail hover paints surface-2", (await hoverLink.evaluate((a) => getComputedStyle(a).backgroundColor)) === "rgb(28, 26, 31)");
await shot("3-rail-collapsed");
await $eval(() => __expandSidebar(true));
await page.waitForTimeout(500);
rb = await railBox();
check("expanded rail is centered vertically like the collapsed one", rb.collapsed === "false" && Math.abs((rb.top + rb.bottom) / 2 - areaMid) < 8, `mid ${((rb.top + rb.bottom) / 2).toFixed(0)} vs ${areaMid}, top ${rb.top.toFixed(0)}, h ${rb.height.toFixed(0)}`);
// A scrollbar in the rail would push every entry off center.
check("no scrollbar takes room in the expanded rail", await $eval(() => [document.querySelector('[data-bd="rail"]'), ...document.querySelectorAll('[data-bd="rail"] *')]
  .filter((e) => /auto|scroll/.test(getComputedStyle(e).overflowY))
  .every((e) => e.offsetWidth - e.clientWidth - (parseFloat(getComputedStyle(e).borderLeftWidth) || 0) - (parseFloat(getComputedStyle(e).borderRightWidth) || 0) <= 0)));
await shot("3-rail-expanded");
await $eval(() => __expandSidebar(false));
// Visible entries in visual order (CSS order may differ from the DOM order).
const navShown = () => $eval(() => [...document.querySelectorAll('[data-bd="rail"] [data-bd-nav]')].filter((a) => a.getBoundingClientRect().width).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((a) => a.dataset.bdNav).join(","));
check("rail shows only Home and Explore by default (Library entries hidden)", (await navShown()) === "home,channels/explore", await navShown());
check("the pinned Favourite tracks item is not a nav entry", await $eval(() => !document.getElementById("pinned-loved").hasAttribute("data-bd-nav") && document.getElementById("pinned-loved").getBoundingClientRect().width > 0));
check("an all-hidden Library block hides its title too", await $eval(() => document.querySelector(".css-lib").getAttribute("data-bd-nav-hidden") === "true"));

// ---------- 4. Player bar ----------
const css = (sel, prop) => $eval(([s, p]) => { const el = document.querySelector(s); return el ? getComputedStyle(el)[p] : null; }, [sel, prop]);
check("dock floats with rounded corners", (await css('[data-bd="dock"]', "borderRadius")) === "22px" && (await css('[data-bd="dock"]', "bottom")) === "12px");
check("play button is a round accent disc", (await css('[data-bd-role="play"]', "backgroundColor")) === "rgb(162, 56, 255)" && (await css('[data-bd-role="play"]', "borderRadius")) !== "0px", await css('[data-bd-role="play"]', "backgroundColor"));
await page.click('[data-bd-role="like"]');
await page.waitForTimeout(100);
check("liked heart is filled accent", (await css('[data-bd-role="like"] svg', "fill")) === "rgb(162, 56, 255)", await css('[data-bd-role="like"] svg', "fill"));
check("progress fill is accent", (await css('[data-bd-role="progress-fill"]', "backgroundColor")) === "rgb(162, 56, 255)");
const order = await $eval(() => ["time-elapsed", "progress", "time-remaining"].map((r) => document.querySelector(`[data-bd-slot="${r}"]`)?.getBoundingClientRect().left ?? -1));
check("times on each side of the bar", order[0] >= 0 && order[0] < order[1] && order[1] < order[2], order.join(" < "));
const pbox = await page.locator('[data-bd-slot="progress"]').boundingBox();
await page.mouse.move(pbox.x + pbox.width / 2, pbox.y + pbox.height / 2);
const seekBefore = await $eval(() => Number(document.querySelector('[data-testid="progress_bar"]').value));
await page.mouse.wheel(0, -100);
await page.waitForTimeout(100);
const seekAfter = await $eval(() => Number(document.querySelector('[data-testid="progress_bar"]').value));
check("wheel over the seek bar does not seek", seekAfter === seekBefore, `${seekBefore} -> ${seekAfter}`);
const cbox = await page.locator('[data-bd="dock"] [data-testid="item_cover"]').boundingBox();
await page.mouse.move(cbox.x + cbox.width / 2, cbox.y + cbox.height / 2);
await page.mouse.wheel(0, -100);
await page.waitForTimeout(100);
const seekCover = await $eval(() => Number(document.querySelector('[data-testid="progress_bar"]').value));
check("wheel over the dock cover seeks +5 s", seekCover - seekAfter === 5, `${seekAfter} -> ${seekCover}`);
await shot("4-dock");
await $eval(() => window.__betterDeezer.theme("light"));
await shot("4-dock-light");
await $eval(() => window.__betterDeezer.theme("dark"));

// ---------- 5. Overlays ----------
await page.click('[data-testid="search_field"]');
check("search pill gets a 2px accent border on focus", /inset.*0px 0px 0px 2px|0px 0px 0px 2px.*inset/.test(await css('[data-bd="search-field-group"]', "boxShadow")));
await $eval(() => __openRecentSearches());
await page.waitForTimeout(200);
const rs = await $eval(() => {
  const pop = document.querySelector('[data-bd="search-popover"]').getBoundingClientRect();
  const box = document.querySelector('[data-bd="search-popover"] > *').getBoundingClientRect();
  const heart = document.querySelector('[data-bd="search-popover"] .fav').getBoundingClientRect();
  const clear = document.querySelector('[data-testid="recent_search_clear_button"]').getBoundingClientRect();
  const title = getComputedStyle(document.querySelector('[data-testid="artist_title"]')).paddingLeft;
  return { pop: Math.round(pop.width), box: Math.round(box.width), heartGap: Math.round(pop.right - heart.right), clearGap: Math.round(pop.right - clear.right), title };
});
check("recent searches fill the widened popover (no fixed 450px box)", rs.pop > 500 && rs.box >= rs.pop - 2, JSON.stringify(rs));
check("hearts and 'Clear all' sit on the right edge", rs.heartGap < 40 && rs.clearGap < 40, JSON.stringify(rs));
check("result titles get room for the first letter (no clipped B / T)", rs.title === "2px", rs.title);
await page.screenshot({ path: join(out, "search-recent.png"), clip: await page.locator('[data-bd="search-popover"]').boundingBox() });
await $eval(() => document.querySelector(".chakra-popover__popper")?.remove());
check("Ctrl K hint shown while the field is empty", (await css('[data-bd="search-field-group"] .bd-kbd', "display")) !== "none");
await page.fill('[data-testid="search_field"]', "daft");
check("Ctrl K hint hidden once something is typed (clear button's spot)", (await css('[data-bd="search-field-group"] .bd-kbd', "display")) === "none");
await page.fill('[data-testid="search_field"]', "");
// Tooltips: all off by default
const queueBox = await page.locator('[data-bd="dock"] [data-testid="queue_list_button"]').boundingBox();
await page.mouse.move(queueBox.x + queueBox.width / 2, queueBox.y + queueBox.height / 2);
await page.waitForTimeout(100);
await $eval(() => { const t = document.createElement("div"); t.setAttribute("role", "tooltip"); t.id = "native-tip"; t.textContent = "File d'attente"; document.body.append(t); });
await page.waitForTimeout(150);
check("tooltips are all off by default (ours and Deezer's)", await $eval(() => !document.querySelector(".bd-tooltip") && getComputedStyle(document.getElementById("native-tip")).display === "none"));
await $eval(() => document.getElementById("native-tip").remove());
// Previous / next keep their hover card by default (Deezer's track preview, opened through aria-describedby).
await $eval(() => { const t = document.createElement("div"); t.setAttribute("role", "tooltip"); t.id = "prev-preview"; t.textContent = "So Easy - Olivia Dean"; document.body.append(t); document.querySelector('[data-testid="previous_track_button"]').setAttribute("aria-describedby", "prev-preview"); });
await page.waitForTimeout(150);
check("previous / next track preview shown by default (the only tooltip kept)", (await $eval(() => document.getElementById("prev-preview").dataset.bd)) === "track-preview" && (await css("#prev-preview", "display")) !== "none");
await $eval(() => __betterDeezer.disable("track-previews"));
await page.waitForTimeout(150);
check("and can be turned off", (await css("#prev-preview", "display")) === "none");
await $eval(() => { __betterDeezer.enable("track-previews"); document.getElementById("prev-preview").remove(); document.querySelector('[data-testid="previous_track_button"]').removeAttribute("aria-describedby"); });
await page.mouse.move(700, 300);
await $eval(() => { __betterDeezer.enable("tooltips"); __betterDeezer.enable("native-tips"); });
await page.waitForTimeout(100);
// Tooltip: moving from a button onto its icon keeps the same tooltip (no flicker)
const prevBox = await page.locator('[data-bd="dock"] [data-testid="previous_track_button"]').boundingBox();
await page.mouse.move(prevBox.x + prevBox.width / 2, prevBox.y + prevBox.height / 2);
await page.waitForTimeout(100);
check("previous / next get no tooltip of ours (Deezer shows the track there)", await $eval(() => !document.querySelector(".bd-tooltip")));
const prev = page.locator('[data-bd="dock"] [data-testid="queue_list_button"]');
const pb = await prev.boundingBox();
await page.mouse.move(pb.x + pb.width / 2, pb.y + 3);
await page.waitForTimeout(100);
const tip1 = await $eval(() => { const t = document.querySelector(".bd-tooltip"); if (t) t.dataset.n = "1"; return !!t; });
await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
await page.waitForTimeout(100);
const tip2 = await $eval(() => [...document.querySelectorAll(".bd-tooltip")].map((t) => t.dataset.n || "new").join(","));
check("dock tooltip stays put when moving onto the icon", tip1 && tip2 === "1", `${tip1} ${tip2}`);
await $eval(() => { const t = document.createElement("div"); t.setAttribute("role", "tooltip"); t.id = "native-tip"; t.textContent = "File d'attente"; document.body.append(t); });
await page.waitForTimeout(150);
check("Deezer's own tooltip is hidden while ours is shown (no double tooltip)", (await css("#native-tip", "display")) === "none");
await page.mouse.move(700, 300);
await page.waitForTimeout(100);
check("dock tooltip hides when the pointer leaves", await $eval(() => !document.querySelector(".bd-tooltip")));
check("Deezer's tooltip shows normally otherwise, styled like ours", (await css("#native-tip", "display")) !== "none" && (await css("#native-tip", "borderRadius")) !== "0px");
await $eval(() => document.getElementById("native-tip").remove());
await $eval(() => { __betterDeezer.disable("tooltips"); __betterDeezer.disable("native-tips"); });
await page.click('[data-testid="topbar-profile"]');
await page.waitForTimeout(150);
check("profile menu tagged and rounded 22", (await css('[data-bd="account-menu"]', "borderRadius")) === "22px");
check("theme switch + settings entry injected in the profile menu", await $eval(() => !!document.querySelector('.bd-account .bd-seg[data-value="light"]') && !!document.querySelector(".bd-account-link")));
await page.click('.bd-account .bd-seg[data-value="light"]');
check("theme switch in the profile menu works", (await $eval(() => document.documentElement.dataset.bdTheme)) === "light");
await shot("5-account-light");
await page.click('.bd-account .bd-seg[data-value="dark"]');
await shot("5-account-dark");
await $eval(() => document.querySelector(".chakra-popover__popper")?.remove());
await $eval(() => __openModal());
await page.waitForTimeout(400);
check("modal: r=22 surface-1", (await css('[data-bd="modal"]', "borderRadius")) === "22px" && (await css('[data-bd="modal"]', "backgroundColor")) === "rgb(20, 19, 22)");
check("modal scrim: #050405 at 80%", (await css('[data-bd="scrim"]', "backgroundColor")) === "rgba(5, 4, 5, 0.8)");
check("modal primary button is solid text color", (await css('[data-bd="modal"] [data-bd-role="primary"]', "backgroundColor")) === "rgb(244, 242, 246)", JSON.stringify(await $eval(() => [...document.querySelectorAll("[data-bd=modal] button")].map((b) => b.dataset.testid + ":" + b.dataset.bdRole + ":" + getComputedStyle(b).backgroundColor))));
await shot("5-modal");
await $eval(() => document.querySelector(".chakra-portal")?.remove());
await $eval(() => __toast());
await page.waitForTimeout(150);
check("toast is a light pill", (await css('[data-bd="toast"] > *', "backgroundColor")) === "rgb(244, 242, 246)");
await $eval(() => __openNotifications());
await page.waitForTimeout(150);
check("notifications panel tagged", (await css('[data-bd="notifications"]', "borderRadius")) === "22px");
await page.click('.bd-notif-filters [data-value="social"]');
check("notification filter hides releases", (await css('[data-bd="notifications"] li[data-bd-kind="release"]', "display")) === "none");
await page.click('.bd-notif-filters [data-value="all"]');
const chip = page.locator('.bd-notif-filters [data-value="release"]');
await chip.hover();
await page.waitForTimeout(200);
check("notification chips keep readable text on hover", (await chip.evaluate((b) => getComputedStyle(b).color)) === "rgb(244, 242, 246)", await chip.evaluate((b) => getComputedStyle(b).color));
await page.locator('[data-bd="notifications"] li').first().hover();
await page.waitForTimeout(250);
const nplay = await $eval(() => { const b = document.querySelector('[data-bd="notifications"] .action-item-tempo-btn'); const r = b.getBoundingClientRect(); const f = b.closest("figure").getBoundingClientRect(); return { w: r.width, op: getComputedStyle(b).opacity, dx: Math.abs(r.left + r.width / 2 - (f.left + f.width / 2)), dy: Math.abs(r.top + r.height / 2 - (f.top + f.height / 2)) }; });
check("notification play button: 36px, centered on the cover, shown on hover", nplay.w === 36 && nplay.op === "1" && nplay.dx < 1 && nplay.dy < 1, JSON.stringify(nplay));
await shot("5-notifications");
await $eval(() => document.querySelectorAll(".chakra-popover__popper, #chakra-toast-manager-bottom li").forEach((e) => e.remove()));

// ---------- 6. Settings panel ----------
await page.keyboard.press("Control+Comma");
await page.waitForTimeout(300);
check("Ctrl+, opens the settings panel", await $eval(() => !!document.querySelector("#bd-settings [role=dialog]")));
await shot("6-settings-appearance");
const tabStyle = await $eval(() => { const s = getComputedStyle(document.querySelector('#bd-settings [aria-selected="true"]')); return s.backgroundColor + " | " + s.boxShadow; });
check("selected settings tab: soft accent, no side bar", tabStyle.startsWith("rgba(162, 56, 255, 0.16)") && tabStyle.endsWith("none"), tabStyle);
check("settings panel is not restyled as a Deezer modal", await $eval(() => !document.querySelector("#bd-settings [data-bd]")));
const recoTab = () => $eval(() => document.querySelector('#bd-settings [data-tab="reco"]').textContent);
const frenchReco = await recoTab();
await page.click('#bd-settings [data-tab="appearance"]');
await page.selectOption("#bd-settings .bd-select", "de");
check("language picker translates the panel live", (await recoTab()) === "Empfehlungen" && (await $eval(() => document.getElementById("bd-settings-title").textContent)) === "Better-Deezer-Einstellungen", await recoTab());
await page.selectOption("#bd-settings .bd-select", "auto");
check("Auto follows Deezer's language again", (await recoTab()) === frenchReco && frenchReco === "Recommandations", await recoTab());
const fontVar = () => $eval(() => document.documentElement.style.getPropertyValue("--bd-font-ui"));
check("typeface picker lists 6 pairs, default selected", (await $eval(() => [...document.querySelectorAll("#bd-settings .bd-font-card")].map((c) => c.dataset.font + (c.getAttribute("aria-checked") === "true" ? "*" : "")).join())) === "grotesk*,classic,manrope,sora,outfit,jakarta");
await page.click('#bd-settings .bd-font-card[data-font="sora"]');
await page.waitForTimeout(900);
check("picking Sora + DM Sans applies it live", (await fontVar()).startsWith('"DM Sans"') && (await $eval(() => getComputedStyle(document.body).fontFamily)).startsWith('"DM Sans"'), await fontVar());
await page.click('#bd-settings .bd-font-card[data-font="grotesk"]');
await page.waitForTimeout(900);
check("back to the default typeface leaves the theme's fonts", (await fontVar()) === "", await fontVar());
await page.click('#bd-settings [data-tab="themes"]');
check("built-in theme descriptions are translated, also after a language change", (await $eval(() => document.querySelector("#bd-settings .bd-theme-card p")?.textContent || "")).startsWith("Par défaut"));
await page.click('#bd-settings .bd-seg[data-value="light"]');
check("theme from the settings panel", (await $eval(() => document.documentElement.dataset.bdTheme)) === "light");
await shot("6-settings-light");
await page.click('#bd-settings .bd-seg[data-value="dark"]');
await page.click('#bd-settings [data-tab="reco"]');
await page.fill("#bd-settings .bd-input", "Aérodynamic");
await page.keyboard.press("Enter");
await page.waitForTimeout(200);
check("'Don't recommend' hides matching rows (accent-insensitive)", (await css('[data-bd-role="track-row"]:nth-of-type(2)', "display")) === "none");
await shot("6-settings-reco");
await page.click('#bd-settings .bd-taglist .bd-icon-btn');
await page.waitForTimeout(200);
check("removing the entry shows it again", (await css('[data-bd-role="track-row"]:nth-of-type(2)', "display")) !== "none");
await page.click('#bd-settings [data-tab="shortcuts"]');
await shot("6-settings-shortcuts");
await page.click('#bd-settings [data-tab="playback"]');
await page.click('#bd-settings [data-tab="about"]');
await shot("6-settings-about");
await page.click('#bd-settings [data-tab="sidebar"]');
await page.waitForTimeout(300);
const navRows = await $eval(() => [...document.querySelectorAll("#bd-settings .bd-nav-row")].map((r) => r.querySelector(".bd-nav-label").textContent + (r.querySelector(".bd-nav-icon svg") ? "+icon" : "")));
check("sidebar tab lists the rail's real entries with their icons, in two groups", navRows.length === 7 && navRows.every((r) => r.endsWith("+icon")) && (await $eval(() => document.querySelectorAll("#bd-settings .bd-nav-group").length)) === 2, navRows.join(" | "));
check("the Library group is titled from Deezer's own heading", (await $eval(() => document.querySelectorAll("#bd-settings .bd-nav-group h4")[1].textContent)) === "Bibliothèque");
await shot("6-settings-sidebar");
await page.locator("#bd-settings .bd-nav-row", { hasText: "Albums" }).locator("input").click();
await page.waitForTimeout(150);
check("sidebar switch shows the Albums entry live", (await navShown()) === "home,channels/explore,library/albums", await navShown());
check("the Library block shows again", await $eval(() => document.querySelector(".css-lib").getAttribute("data-bd-nav-hidden") === "false"));
await page.locator('#bd-settings .bd-nav-row[data-key="channels/explore"]').focus();
await page.keyboard.press("Alt+ArrowUp");
await page.waitForTimeout(150);
check("Alt+↑ moves Explore above Home, live in the rail", (await navShown()) === "channels/explore,home,library/albums", await navShown());
const hbox = await page.locator('#bd-settings .bd-nav-row[data-key=""] .bd-nav-handle').boundingBox();
const ebox = await page.locator('#bd-settings .bd-nav-row[data-key="channels/explore"]').boundingBox();
await page.mouse.move(hbox.x + hbox.width / 2, hbox.y + hbox.height / 2);
await page.mouse.down();
await page.mouse.move(ebox.x + 40, ebox.y + 4, { steps: 6 });
await page.mouse.up();
await page.waitForTimeout(200);
check("dragging Home back on top restores the order", (await navShown()) === "home,channels/explore,library/albums", await navShown());
await page.locator("#bd-settings button", { hasText: "Rétablir par défaut" }).click();
await page.waitForTimeout(200);
check("reset: Library entries hidden again, Deezer's order", (await navShown()) === "home,channels/explore", await navShown());
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
check("Escape closes the panel", await $eval(() => !document.getElementById("bd-settings")));
await page.click('[data-testid="topbar-profile"]');
await page.waitForTimeout(100);
await page.click(".bd-account-link");
await page.waitForTimeout(300);
check("profile menu entry opens the panel", await $eval(() => !!document.getElementById("bd-settings")));
await page.keyboard.press("Escape");
await $eval(() => document.querySelector(".chakra-popover__popper")?.remove());

// ---------- 8. Fonts (vendored, no network) ----------
const fonts = await $eval(async () => {
  await document.fonts.ready;
  await Promise.all([...document.fonts].map((f) => f.load().catch(() => null)));
  return [...document.fonts].filter((f) => f.status === "loaded").map((f) => f.family.replace(/"/g, ""));
});
check("Space Grotesk + Inter loaded from the payload", fonts.includes("Space Grotesk") && fonts.includes("Inter"), [...new Set(fonts)].join(", "));
check("no request to Google Fonts", !googleFontRequests, String(googleFontRequests));

// ---------- Top bar: search centered on the window, Home on its left ----------
for (const width of [1440, 1100]) {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(500);
  const t = await $eval(() => {
    const s = document.querySelector('[data-bd="search-slot"]').getBoundingClientRect();
    const h = document.querySelector(".bd-home").getBoundingClientRect();
    return { mid: s.left + s.width / 2, w: s.width, gap: s.left - h.right, homeTop: h.top + h.height / 2, searchTop: s.top + s.height / 2 };
  });
  check(`search centered on the window at ${width}px`, Math.abs(t.mid - width / 2) < 2, JSON.stringify(t));
  check(`Home button sits left of the search at ${width}px`, t.gap >= 4 && t.gap <= 12 && Math.abs(t.homeTop - t.searchTop) < 2);
}
await page.setViewportSize({ width: 1440, height: 900 });
await shot("topbar");

// ---------- Themes ----------
await page.keyboard.press("Control+Comma");
await page.waitForTimeout(300);
await page.click('#bd-settings [data-tab="themes"]');
await page.waitForTimeout(500);
check("themes tab lists the built-in themes", (await $eval(() => document.querySelectorAll("#bd-settings .bd-theme-card").length)) >= 8);
check("Marketplace loaded the registry online", (await $eval(() => document.querySelector("#bd-settings").textContent)).includes("à jour"));
await shot("themes-tab");
await page.locator("#bd-settings .bd-theme-card", { hasText: "Nocturne" }).first().locator("button", { hasText: "Appliquer" }).click();
await page.waitForTimeout(200);
check("applying Nocturne changes the ground", (await bodyBg()) === "rgb(10, 13, 20)", await bodyBg());
await page.locator("#bd-settings .bd-theme-card", { hasText: "Aurora" }).first().locator("button", { hasText: "Installer" }).click();
await page.waitForTimeout(200);
check("installing Aurora (dark only) applies it and forces dark", (await bodyBg()) === "rgb(7, 16, 18)" && (await $eval(() => document.documentElement.dataset.bdTheme)) === "dark");
await shot("themes-aurora");
const bad = await $eval(() => window.__betterDeezer.themes.install({ id: "evil", name: "Evil", css: "body{background:url(https://evil.example/t.gif)}" }));
check("a theme with url() in its CSS is rejected", bad.ok === false && bad.errors.join(" ").includes("url()"), bad.errors?.join(" "));
await page.locator("#bd-settings button", { hasText: "Créer un thème" }).click();
await page.waitForTimeout(300);
check("theme editor opens with 13 color pickers", (await $eval(() => document.querySelectorAll("#bd-settings .bd-color input[type=color]").length)) === 13);
await page.locator("#bd-settings .bd-color", { hasText: "Fond" }).locator("input").evaluate((el) => { el.value = "#202040"; el.dispatchEvent(new Event("input", { bubbles: true })); });
check("editor previews live", (await bodyBg()) === "rgb(32, 32, 64)", await bodyBg());
await shot("themes-editor");
await page.locator("#bd-settings button", { hasText: "Enregistrer et appliquer" }).click();
await page.waitForTimeout(200);
check("saved theme is active after reload", await (async () => { await page.reload(); await page.waitForFunction(() => window.__betterDeezer); return (await bodyBg()) === "rgb(32, 32, 64)"; })());
await $eval(() => localStorage.setItem("bd:themes:active", '"graphite"'));
await page.reload();
await page.waitForFunction(() => window.__betterDeezer);

// ---------- Now playing view + synced lyrics ----------
check("now playing button added to the player bar", await $eval(() => !!document.querySelector('[data-bd="dock"] .bd-np-btn')));
await page.keyboard.press("f");
await page.waitForTimeout(800);
check("F opens the now playing view", await $eval(() => !!document.getElementById("bd-np")));
const np = await $eval(() => ({ title: document.querySelector(".bd-np-title")?.textContent, lines: document.querySelectorAll(".bd-np-lines li").length, current: document.querySelector('.bd-np-lines li[data-state="current"]')?.textContent }));
check("synced lyrics loaded and the current line follows the seek bar (1:12)", np.lines === 6 && np.current === "Oh yeah, all right", JSON.stringify(np));
await shot("nowplaying");
const rhythm = await $eval(() => ({ p: Number(document.querySelector('.bd-np-lines li[data-state="current"]').style.getPropertyValue("--p")), dots: document.querySelectorAll('.bd-np-lines li[data-break="true"] .bd-np-dots i').length }));
check("current line fills with the rhythm (--p) and breaks show three dots", rhythm.p > 0 && rhythm.p <= 1 && rhythm.dots === 3, JSON.stringify(rhythm));
const nbar = await page.locator(".bd-np-bar").boundingBox();
await page.mouse.move(nbar.x + nbar.width * 0.25, nbar.y + nbar.height / 2);
await page.mouse.down();
await page.mouse.move(nbar.x + nbar.width * 0.5, nbar.y + nbar.height / 2, { steps: 4 });
const midDrag = await $eval(() => Number(document.querySelector('[data-testid="progress_bar"]').value));
await page.mouse.up();
await page.waitForTimeout(100);
const afterDrag = await $eval(() => Number(document.querySelector('[data-testid="progress_bar"]').value));
check("dragging the Now playing bar previews, then seeks Deezer on release", midDrag !== 160 && Math.abs(afterDrag - 160) <= 2, `${midDrag} -> ${afterDrag}`);
await page.locator(".bd-np-lines li", { hasText: "One more time" }).last().click();
await page.waitForTimeout(150);
check("clicking a lyric line seeks there", Math.abs((await $eval(() => Number(document.querySelector('[data-testid="progress_bar"]').value))) - 120) <= 1);
const npLayout = () => $eval(() => {
  const l = document.querySelector(".bd-np-left").getBoundingClientRect();
  return { state: document.getElementById("bd-np").dataset.lyrics, offCenter: Math.round(Math.abs(l.left + l.width / 2 - document.documentElement.clientWidth / 2)), right: getComputedStyle(document.querySelector(".bd-np-right")).display };
});
const withLyrics = await npLayout();
check("with lyrics, cover on the left and lyrics on the right", withLyrics.state === "shown" && withLyrics.right !== "none" && withLyrics.offCenter > 100, JSON.stringify(withLyrics));
await $eval(() => (document.getElementById("bd-np").dataset.lyrics = "none"));
await page.waitForTimeout(600);
const noLyrics = await npLayout();
check("without lyrics, cover and controls are centered", noLyrics.right === "none" && noLyrics.offCenter <= 2, JSON.stringify(noLyrics));
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
check("Escape closes the view", await $eval(() => !document.getElementById("bd-np")));
// Deezer word-by-word lyrics: words light up on their own timing.
deezerLyrics = {
  id: "1",
  synchronizedWordByWordLines: [
    { start: 60000, end: 63000, words: [{ start: 60000, end: 60800, word: "One " }, { start: 60800, end: 61500, word: "more " }, { start: 61500, end: 63000, word: "time" }] },
    { start: 70000, end: 74000, words: [{ start: 70000, end: 71000, word: "We're" }, { start: 71000, end: 72500, word: "gonna" }, { start: 72500, end: 74000, word: "celebrate" }] },
    { start: 90000, end: 92000, words: [{ start: 90000, end: 92000, word: "Yeah" }] }
  ],
  synchronizedLines: []
};
// Switching the lyrics source in the settings clears the cached LRCLIB answer.
await page.keyboard.press("Control+Comma");
await page.waitForTimeout(300);
await page.click('#bd-settings [data-tab="playback"]');
await page.click('#bd-settings .bd-seg[data-value="lrclib"]');
await page.click('#bd-settings .bd-seg[data-value="deezer"]');
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
await page.keyboard.press("f");
await page.waitForTimeout(800);
await $eval(() => { const i = document.querySelector('[data-testid="progress_bar"]'); i.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); i.value = "72"; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new MouseEvent("mouseup", { bubbles: true })); });
await page.waitForTimeout(400);
const wbw = await $eval(() => {
  const cur = document.querySelector('.bd-np-lines li[data-state="current"]');
  return {
    source: document.querySelector(".bd-np-source").textContent,
    text: cur?.textContent,
    w: [...(cur?.querySelectorAll(".bd-np-w") || [])].map((w) => Number(w.style.getPropertyValue("--w")).toFixed(2)),
    breaks: document.querySelectorAll('.bd-np-lines li[data-break="true"]').length
  };
});
check("Deezer word-by-word lyrics: source shown, words keep their spaces", /Deezer, mot à mot/.test(wbw.source) && wbw.text === "We're gonna celebrate", JSON.stringify(wbw));
check("each word fills on its own timing (sung / singing / not yet)", wbw.w[0] === "1.00" && Number(wbw.w[1]) > 0.5 && Number(wbw.w[1]) < 1 && wbw.w[2] === "0.00", wbw.w.join(" "));
check("intro and long pauses between Deezer lines become breaks", wbw.breaks === 3, String(wbw.breaks));
await shot("nowplaying-words");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

// ---------- Modules ----------
check("hide promos: upgrade banner hidden", (await css('[data-testid="conversionBanner"]', "display")) === "none");
await $eval(() => window.__betterDeezer.settings());
await page.waitForTimeout(300);
await page.locator("#bd-settings [data-tab=modules]").click();
check("Modules tab lists the modules", (await $eval(() => document.querySelectorAll("#bd-settings .bd-module").length)) >= 6);
await shot("modules");
await page.locator("#bd-settings .bd-chip-btn", { hasText: "15 min" }).click();
await page.waitForTimeout(1100);
const badge = await $eval(() => document.querySelector('[data-bd="dock"] .bd-sleep-badge')?.textContent || "");
check("sleep timer shows a countdown badge in the player bar", /^1[45]:\d\d$/.test(badge), badge);
const promoSwitch = page.locator("#bd-settings .bd-module", { hasText: "bannières" }).locator("input");
await promoSwitch.click();
await page.waitForTimeout(150);
check("turning hide promos off shows the banner again (live)", (await css('[data-testid="conversionBanner"]', "display")) !== "none");
await promoSwitch.click();
await page.waitForTimeout(150);
check("turning it back on hides it again", (await css('[data-testid="conversionBanner"]', "display")) === "none");
await page.locator("#bd-settings .bd-module", { hasText: "compact" }).locator("input").click();
await page.waitForTimeout(150);
check("compact mode applies live", (await $eval(() => document.documentElement.dataset.bdCompact)) === "true");
await page.locator("#bd-settings .bd-module", { hasText: "compact" }).locator("input").click();
await page.keyboard.press("Escape");
await page.waitForTimeout(250);
await page.locator(".bd-sleep-badge").click();
check("clicking the badge cancels the sleep timer", await $eval(() => !document.querySelector(".bd-sleep-badge")));

// Home order: Discovery puts "Nouveautés" first, Deezer's order otherwise.
const homeOrder = () => $eval(() => [...document.querySelectorAll('[data-testid="section-renderer"]')].sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top).map((el) => el.textContent));
check("home keeps Deezer's order by default", (await homeOrder())[0] === "Vos mix");
await $eval(() => localStorage.setItem("bd:home:order", '"discovery"'));
await page.reload();
await page.waitForFunction(() => window.__betterDeezer);
await page.waitForTimeout(300);
check("Discovery priority moves new releases first", (await homeOrder())[0] === "Nouveautés pour vous", (await homeOrder()).join(" / "));
await $eval(() => localStorage.removeItem("bd:home:order"));

// ---------- Recommendations: player adapter and listening log ----------
{
  const P = (fn, arg) => page.evaluate(fn, arg);
  const wait = (ms) => page.waitForTimeout(ms);
  await P(() => {
    for (const id of ["801", "802", "803", "804"]) __fakeCatalog[id] = { SNG_ID: id, SNG_TITLE: "Song " + id, ART_ID: "5" + id, ART_NAME: "Band " + id, ALB_ID: "7", DURATION: "10", EXPLICIT_LYRICS: "0", RANK_SNG: "1000" };
  });
  const state = await P(() => __betterDeezer.reco.player());
  check("player adapter reads the playing track (public fields only)", state?.song?.id === "3135556" && state.song.artist === "Daft Punk" && !JSON.stringify(state).includes("secret"), JSON.stringify(state?.song));
  await P(() => __player.set(["801", "802", "803"]));
  await wait(1300);
  await P(() => __player.seek(2));
  await wait(1200);
  await P(() => __player.next()); // skipped at 2 s
  await wait(1200);
  for (const pos of [3, 6, 9]) {
    await P((p) => __player.seek(p), pos);
    await wait(1100);
    if (pos === 6) await page.click('[data-testid^="add_to_favorite_button"]');
  }
  await P(() => __player.next()); // heard to the end, liked
  await wait(1300);
  await P(() => __player.set(["804"], { ID: "9", TYPE: "album_page" })); // something else started
  await wait(1300);
  const recs = await P(() => __betterDeezer.reco.log(0));
  const by = (id) => recs.filter((r) => r.trackId === id).pop();
  const [a, b, c] = ["801", "802", "803"].map(by);
  check("log: skipped track recorded as skip", a?.endReason === "skip" && a.listened >= 1 && a.listened <= 4 && a.artist === "Band 801" && a.source === "playlist_page", JSON.stringify(a));
  check("log: track heard to the end recorded as complete, with the like", b?.endReason === "complete" && b.liked === true && b.fav === false, JSON.stringify(b));
  check("log: interrupted by a new album recorded as stop", c?.endReason === "stop", JSON.stringify(c));
  check("log: context of the play (hour, weekday, timestamp)", Number.isInteger(a?.hour) && Number.isInteger(a?.weekday) && a.startedAt > Date.now() - 120000);
  await page.click('[data-testid^="add_to_favorite_button"]'); // unlike, back to the fixture's state

  // play() and queue() through the adapter: the calls Deezer's player gets.
  const played = await P(async () => {
    __player.calls.length = 0;
    const ok = await __betterDeezer.reco.play(["801", "802", "803"], 1);
    const queued = await __betterDeezer.reco.queue(["804"]);
    return { ok, queued, calls: __player.calls, cur: dzPlayer.getCurrentSong().SNG_ID, ids: dzPlayer.getTrackList().map((t) => t.SNG_ID) };
  });
  const [pc, qc] = played.calls;
  check("adapter play(): dzPlayer.play with type track, ids, index and a track context", played.ok && pc?.type === "track" && pc.id.join() === "801,802,803" && pc.index === 1 && pc.context?.TYPE === "track_page" && played.cur === "802", JSON.stringify(pc));
  check("adapter queue(): appended at the end (addQueue + insertIndex)", played.queued && qc?.addQueue === true && qc.insertIndex === 3 && played.ids.join() === "801,802,803,804", JSON.stringify(played.ids));
  check("adapter refuses non-numeric ids", (await P(() => __betterDeezer.reco.play(["12a"]))) === false);

  // Extension path: the same commands through extension/page-bridge.js.
  await P(() => localStorage.setItem("bd:dz:bridge", "1"));
  await page.addScriptTag({ path: join(root, "extension/page-bridge.js") });
  const viaBridge = await P(() => __betterDeezer.reco.player());
  check("bridge answers the state command", viaBridge?.song?.id === "802" && viaBridge.count === 4 && viaBridge.upcoming.join() === "803,804" && !JSON.stringify(viaBridge).includes("secret"), JSON.stringify(viaBridge)?.slice(0, 160));
  const bridged = await P(async () => {
    __player.calls.length = 0;
    return { ok: await __betterDeezer.reco.queue(["801"]), call: __player.calls[0] };
  });
  check("bridge forwards queue()", bridged.ok && bridged.call?.addQueue === true && bridged.call.id.join() === "801");
  const nexted = await P(async () => {
    __player.calls.length = 0;
    return { ok: await __betterDeezer.reco.next(["803"]), call: __player.calls[0] };
  });
  check("bridge forwards next() (right after the playing track)", nexted.ok && nexted.call?.addQueue === true && nexted.call.insertIndex === undefined && nexted.call.id.join() === "803", JSON.stringify(nexted.call));
  await P(() => localStorage.removeItem("bd:dz:bridge"));
}

// ---------- Better Deezer Mix ----------
{
  const P = (fn, arg) => page.evaluate(fn, arg);
  const wait = (ms) => page.waitForTimeout(ms);
  await P(() => __betterDeezer.reco.erase());
  await page.goto("https://www.deezer.com/fr/");
  await page.waitForFunction(() => window.__betterDeezer && document.querySelector(".bd-mix-card"), null, { timeout: 5000 }).catch(() => {});
  const order = await P(() => {
    const home = document.querySelector(".bd-mix-home");
    const card = document.querySelector(".bd-mix-card");
    return { prev: home?.previousElementSibling?.className, next: home?.nextElementSibling?.dataset.testid, inHome: card?.parentElement === home, play: card?.querySelector(".bd-mix-play")?.dataset.kind, chips: [...(card?.querySelectorAll(".bd-mix-chip") || [])].map((b) => b.textContent), tune: !!card?.querySelector(".bd-mix-tune"), rows: home?.querySelectorAll(".bd-mix-row").length };
  });
  check("home: Mix card between the greeting and the first section", order.prev === "bd-greeting" && order.next === "section-renderer" && order.inHome, JSON.stringify(order));
  check("home: one big Play (For you), Discovery / Rediscover as chips, the dial on the card", order.play === "foryou" && order.chips.join("|") === "Découverte|Redécouverte" && order.tune, JSON.stringify(order));
  check("home: one carousel row, not a section per kind", order.rows === 1, String(order.rows));
  check("Mix mark on the card's title", await P(() => !!document.querySelector(".bd-mix-title svg[data-bd-mixmark]")));
  const align = await P(() => {
    const card = document.querySelector(".bd-mix-card").getBoundingClientRect();
    const title = document.querySelector('[data-testid="section-renderer"] [data-testid="section_title"]').getBoundingClientRect();
    return { cardLeft: Math.round(card.left), titleLeft: Math.round(title.left), cardRight: Math.round(card.right), rowRight: Math.round(title.right) };
  });
  check("home: the card sits in the content column (left edge and right gutter of the sections)", Math.abs(align.cardLeft - align.titleLeft) <= 1 && Math.abs(align.cardRight - align.rowRight) <= 1, JSON.stringify(align));
  check("home: no ListenBrainz question on a first visit", await P(() => !document.querySelector(".bd-mix-optin")));
  const greeting = await P(() => (window.__g = document.querySelector(".bd-greeting"), true));
  await wait(600);
  check("home: greeting and card stay put (no re-render loop)", greeting && (await P(() => document.querySelector(".bd-greeting") === window.__g)));
  await shot("reco-card");

  // Cold start: nothing in the log -> tap 3 artists (Deezer's chart) or search.
  await page.click(".bd-mix-play");
  await page.waitForSelector(".bd-mix-picker:not([hidden]) .bd-avatar", { timeout: 6000 }).catch(() => {});
  const avatars = await P(() => ({ names: [...document.querySelectorAll(".bd-mix-picker .bd-avatar")].map((a) => a.textContent), bigInput: !!document.querySelector(".bd-mix-picker input.bd-input") }));
  check("cold start: tappable avatars of Deezer's chart artists", avatars.names.length >= 6 && !avatars.bigInput, avatars.names.slice(0, 4).join(", "));
  await page.locator(".bd-mix-picker .bd-avatar").first().click();
  const pick1 = await P(() => ({ count: document.querySelector(".bd-picker-count").textContent, disabled: document.querySelector(".bd-picker-go").disabled, pressed: document.querySelector(".bd-avatar[aria-pressed=true]") !== null }));
  check("cold start: a tap picks (1/3), Start waits for 3", pick1.count === "1/3 choisis" && pick1.disabled && pick1.pressed, JSON.stringify(pick1));
  await page.fill(".bd-picker-search", "daft");
  await page.waitForFunction(() => [...document.querySelectorAll(".bd-avatar")].some((a) => /Daft Punk/.test(a.textContent)), null, { timeout: 4000 }).catch(() => {});
  check("cold start: search shows artists as avatars too", await P(() => [...document.querySelectorAll(".bd-avatar")].some((a) => /Daft Punk/.test(a.textContent))));
  await page.locator(".bd-mix-picker").scrollIntoViewIfNeeded();
  await shot("reco-cold");

  // A real history (fixture log), then For you.
  await P((log) => __betterDeezer.reco.import({ app: "better-deezer", kind: "recommendations", version: 1, log }), recoLog);
  await P(() => (__player.calls.length = 0, __betterDeezer.reco.resetStats()));
  await page.click(".bd-mix-play");
  await page.waitForFunction(() => __player.calls.length > 0 && __player.list.length >= 20 && /En lecture/.test(document.querySelector(".bd-mix-status-text")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
  const mix = await P(() => ({ call: __player.calls[0], list: __player.list.map((t) => t.SNG_ID), stats: __betterDeezer.reco.stats(), status: document.querySelector(".bd-mix-status-text")?.textContent || "", toast: document.querySelector(".bd-reco-toast")?.textContent || "" }));
  check("For you: plays a batch of 20 through dzPlayer.play", mix.call?.type === "track" && mix.call.id.length === 20 && mix.list.length === 20, `${mix.call?.id?.length} ids`);
  check("For you: built from Deezer's API with fewer than 40 requests", mix.stats.lastMix?.requests > 0 && mix.stats.lastMix.requests < 40 && mix.stats.lastMix.tracks === 50, JSON.stringify(mix.stats.lastMix));
  check("For you: the card says it inline (no toast): “Playing: For you · 1/20”", mix.status === "En lecture : Pour toi · 1/20" && !mix.toast, JSON.stringify({ status: mix.status, toast: mix.toast }));
  check("For you: the Play button turns into Pause while it plays", await P(() => document.querySelector(".bd-mix-play").dataset.playing === "true" && document.querySelector(".bd-mix-card").dataset.playing === "true"));
  const artists = await P(() => __player.list.map((t) => t.ART_ID));
  check("For you: never the same artist twice in a row", artists.every((a, i) => i === 0 || a !== artists[i - 1]));

  // Feedback from the player bar: Less / More next to the heart, "Why this track?" on the title, shortcuts.
  await page.waitForSelector(".bd-dock-reco", { timeout: 5000 }).catch(() => {});
  const dock = await P(() => ({ afterHeart: document.querySelector(".bd-dock-reco")?.previousElementSibling?.dataset.testid?.startsWith("add_to_favorite_button"), buttons: [...document.querySelectorAll(".bd-dock-reco-btn")].map((b) => b.getAttribute("aria-label")), title: document.querySelector('[data-testid="item_title"]')?.getAttribute("title") || "" }));
  check("player bar: Less / More like this next to the heart for a mix track", dock.afterHeart && dock.buttons.join("|") === "Moins comme ça|Plus comme ça", JSON.stringify(dock));
  check("player bar: “Why this track?” as the title's tooltip", /^Pourquoi ce titre \? .{10,}/.test(dock.title), dock.title.slice(0, 100));
  await shot("reco-dock");
  await P(() => (__player.calls.length = 0));
  await page.keyboard.press("Shift+Equal");
  await page.waitForFunction(() => __player.calls.some((c) => c.addQueue && c.insertIndex === undefined), null, { timeout: 6000 }).catch(() => {});
  check("Shift + + : more like this (5 tracks right after)", await P(() => __player.calls.find((c) => c.addQueue && c.insertIndex === undefined)?.id.length === 5));
  const before = await P(() => __betterDeezer.reco.player());
  await page.keyboard.press("Shift+Minus");
  await page.waitForTimeout(300);
  check("Shift + − : less like this (the artist leaves the mixes)", await P((a) => (JSON.parse(localStorage.getItem("bd:reco:less") || "{}")[a] || 0) > Date.now(), before.song.artistId));
  await P(() => localStorage.removeItem("bd:reco:less"));
  await P(() => (__player.list.splice(1, 5), true)); // drop the 5 neighbours: the next checks count the queue

  // The log tags our tracks, and the next batch comes when 3 are left.
  await wait(1200);
  await P(() => __player.next());
  await wait(1300);
  const tagged = await P(async () => (await __betterDeezer.reco.log(1))[0]);
  check("log: a track of the mix is tagged bd-mix:<generator> with its features", /^bd-mix:(g1|g3|g6|g7|fav)$/.test(tagged?.source || "") && tagged.f && "novelty" in tagged.f, tagged?.source);
  await wait(300);
  const learning = await P(() => __betterDeezer.reco.learning());
  const gen = tagged?.source?.slice(7);
  const counts = Object.values(learning?.bandit?.[gen] || {})[0];
  check("learning: the skip updates the generator's bandit counts and one regression step", counts?.[1] >= 1 && learning.model?.n >= 1, JSON.stringify({ gen, counts, n: learning.model?.n }));
  await P(() => (__player.calls.length = 0, (__player.index = 17)));
  await page.waitForFunction(() => __player.calls.some((c) => c.addQueue) && __player.list.length > 20, null, { timeout: 6000 }).catch(() => {});
  const ext = await P(() => ({ call: __player.calls.find((c) => c.addQueue), n: __player.list.length, ids: __player.list.map((t) => t.SNG_ID) }));
  check("next batch: 20 more tracks appended when 3 are left", ext.call?.id.length === 20 && ext.call.insertIndex === 20 && ext.n === 40 && new Set(ext.ids).size === 40, `${ext.call?.id?.length} ids, ${ext.n} in queue`);

  // Now playing view: "Why this track?"
  await page.keyboard.press("f");
  await page.waitForSelector("#bd-np .bd-np-why", { timeout: 5000 }).catch(() => {});
  const why = await P(() => document.querySelector("#bd-np .bd-np-why")?.textContent || "");
  check("Now playing: “Why this track?” for a mix track", /Pourquoi ce titre \?/.test(why) && why.length > 30, why.slice(0, 120));
  check("Mix mark on the Now playing “Why this track?” line", await P(() => !!document.querySelector("#bd-np .bd-np-why-label svg[data-bd-mixmark]")));
  await shot("reco-why");
  // "More like this": 5 neighbours right after the playing track (play next, not at the end).
  await P(() => (__player.calls.length = 0));
  const curIndex = await P(() => __player.index);
  await page.click("#bd-np .bd-np-more");
  await page.waitForFunction(() => __player.calls.some((c) => c.addQueue && c.insertIndex === undefined) && /titres proches/.test(document.querySelector(".bd-reco-toast")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
  const more = await P((i) => ({ call: __player.calls.find((c) => c.addQueue), next: __player.list.slice(i + 1, i + 6).map((t) => t.SNG_ID), toast: document.querySelector(".bd-reco-toast")?.textContent || "" }), curIndex);
  check("More like this: 5 neighbours inserted right after the playing track", more.call?.id.length === 5 && more.call.insertIndex === undefined && more.next.join() === more.call.id.join() && /5 titres proches/.test(more.toast), JSON.stringify({ ids: more.call?.id, next: more.next, toast: more.toast }));
  const playing = await P(() => __betterDeezer.reco.player());
  await page.click("#bd-np .bd-np-less");
  await wait(300);
  const less = await P(() => JSON.parse(localStorage.getItem("bd:reco:less") || "{}"));
  check("Less like this: the artist leaves the mixes for 30 days", less[playing.song.artistId] > Date.now() + 29 * 86400000, JSON.stringify(less));
  await P(() => localStorage.removeItem("bd:reco:less"));
  await page.keyboard.press("Escape");

  // Track menu: "Better Deezer Mix from this artist".
  await page.click('[aria-controls="popover-content-_r_9_"]');
  await page.waitForSelector("#popover-content-_r_9_ .bd-mix-menu", { timeout: 3000 }).catch(() => {});
  const entries = await P(() => [...document.querySelectorAll("#popover-content-_r_9_ .bd-mix-menu:not(.bd-mix-menu-sep)")].map((e) => e.textContent));
  check("track menu: two short Mix entries on top, then a separator", entries.join("|") === "Mix depuis ce titre|Mix depuis l'artiste" && (await P(() => document.querySelector("#popover-content-_r_9_ .bd-mix-menu-sep")?.previousElementSibling?.classList.contains("bd-mix-menu"))), entries.join(" | "));
  await shot("reco-menu");
  await P(() => (__player.calls.length = 0));
  await page.locator("#popover-content-_r_9_ .bd-mix-menu button").nth(1).click();
  await page.waitForFunction(() => __player.calls.some((c) => !c.addQueue), null, { timeout: 8000 }).catch(() => {});
  const artistOf = new Map(Object.values(recoFixtures).flatMap((r) => (Array.isArray(r?.data) ? r.data : [])).filter((t) => t?.artist?.id && t.type === "track").map((t) => [String(t.id), String(t.artist.id)]));
  const artistMix = await P(() => ({ call: __player.calls.find((c) => !c.addQueue), menu: document.getElementById("popover-content-_r_9_").style.visibility }));
  artistMix.opener = artistOf.get(artistMix.call?.id?.[0]);
  artistMix.why = await P((ids) => ids.map((id) => __betterDeezer.reco.why(id)), artistMix.call?.id || []);
  check("track menu: artist mix plays, opens with Daft Punk, every track tied to Daft Punk, menu closed", artistMix.call?.id.length === 20 && artistMix.opener === "27" && artistMix.why.filter((w) => /Daft Punk/.test(w)).length >= 18 && artistMix.menu === "hidden", JSON.stringify({ n: artistMix.call?.id.length, opener: artistMix.opener, why: artistMix.why[0], menu: artistMix.menu }));

  // An album card's "⋯" menu (home carousels, search results): "Better Deezer Mix from this album".
  await page.click('[aria-controls="popover-content-_r_c_"]');
  await page.waitForSelector("#popover-content-_r_c_ .bd-mix-menu", { timeout: 3000 }).catch(() => {});
  const cardEntry = await P(() => [...document.querySelectorAll("#popover-content-_r_c_ .bd-mix-menu:not(.bd-mix-menu-sep)")].map((e) => e.textContent));
  check("album card menu: one Mix entry", cardEntry.join("|") === "Mix depuis l'album", cardEntry.join(" | "));
  check("Mix mark on the menu entries", await P(() => [...document.querySelectorAll(".bd-mix-menu-btn")].every((b) => b.querySelector("svg[data-bd-mixmark] mask[id^='bd-mixmark-']"))));
  // Every label of our menu entries fits on one line in every language, at Deezer's menu width.
  const labels = [["Mix depuis ce titre", "Mix from this track"], ["Mix depuis l'artiste", "Mix from the artist"], ["Mix depuis l'album", "Mix from the album"], ["Mix depuis la playlist", "Mix from the playlist"]];
  const tables = Object.fromEntries(["de", "es", "it", "nl", "pt"].map((l) => [l, JSON.parse(readFileSync(join(root, `src/i18n/${l}.json`), "utf8"))]));
  const all = labels.flatMap(([fr, en]) => [fr, en, ...Object.values(tables).map((t) => t[en] || en)]);
  const wrapped = await P((all) => {
    const menu = document.createElement("section");
    menu.setAttribute("data-testid", "context-menu-content");
    menu.className = "css-pop";
    menu.style.cssText = "position: fixed; top: 0; left: 0; width: 300px; visibility: hidden; padding: 0";
    const ul = document.createElement("ul");
    menu.append(ul);
    document.body.append(menu);
    const bad = [];
    for (const text of all) {
      ul.innerHTML = `<li class="bd-mix-menu"><button class="bd-mix-menu-btn"><svg width="20" height="20"></svg><span class="bd-mix-menu-label">${text}</span></button></li>`;
      const btn = ul.querySelector("button");
      const label = ul.querySelector("span");
      if (btn.scrollWidth > btn.clientWidth + 1 || label.getClientRects().length !== 1 || btn.getBoundingClientRect().height > 41) bad.push(text);
    }
    menu.remove();
    return bad;
  }, all);
  check("menu labels: one line in all 7 languages (no wrap, no overflow)", wrapped.length === 0, wrapped.join(" | "));
  await P(() => (__player.calls.length = 0));
  await page.locator("#popover-content-_r_c_ .bd-mix-menu button").click();
  await page.waitForFunction(() => __player.calls.some((c) => !c.addQueue) && /En lecture : Discovery/.test(document.querySelector(".bd-mix-status-text")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
  const albumMix = await P(() => ({ n: __player.calls.find((c) => !c.addQueue)?.id.length, status: document.querySelector(".bd-mix-status-text")?.textContent }));
  check("album card menu: plays a mix named after the album", albumMix.n === 20 && /En lecture : Discovery · 1\/20/.test(albumMix.status), JSON.stringify(albumMix));

  // Artist page: a Better Deezer Mix button next to Deezer's own actions.
  await page.goto("https://www.deezer.com/fr/artist/27");
  await page.waitForSelector(".bd-mix-artist button", { timeout: 5000 }).catch(() => {});
  check("Mix mark on the artist page button", await P(() => !!document.querySelector(".bd-mix-artist svg[data-bd-mixmark]")));
  check("artist page: Mix button added to Deezer's action group", await P(() => document.querySelector('[data-testid="artist-play-button"]')?.closest("ul").querySelector(".bd-mix-artist[data-artist='27']") !== null));
  check("artist page: no Mix card outside the home", await P(() => !document.querySelector(".bd-mix-card")));

  // The ListenBrainz question: only after 3 mixes, one compact line.
  await P(() => localStorage.setItem("bd:reco:mixesStarted", "3"));
  await page.goto("https://www.deezer.com/fr/");
  await page.waitForSelector(".bd-mix-optin", { timeout: 5000 }).catch(() => {});
  const optin = await P(() => { const el = document.querySelector(".bd-mix-optin"); return el ? { h: Math.round(el.getBoundingClientRect().height), text: el.textContent } : null; });
  check("ListenBrainz question after 3 mixes: one compact line with Turn on / No thanks / Learn more", optin && optin.h <= 48 && /Activer/.test(optin.text) && /Non merci/.test(optin.text) && /En savoir plus/.test(optin.text), JSON.stringify(optin));
  await page.locator(".bd-mix-home").scrollIntoViewIfNeeded();
  await shot("reco-optin");
  await page.click(".bd-mix-optin-close");
  check("ListenBrainz question: dismissed for good, ListenBrainz stays off", await P(() => !document.querySelector(".bd-mix-optin") && localStorage.getItem("bd:reco:lbAsked") === "true" && localStorage.getItem("bd:reco:listenbrainz") !== "true"));

  // The carousel: every mix prepared in idle time, one row with filter chips.
  await page.goto("https://www.deezer.com/fr/");
  await page.evaluate(() => (window.__plays = 0, document.addEventListener("click", (e) => e.target.closest?.('[data-testid^="play_button_"]') && window.__plays++, true)));
  await page.waitForFunction(() => document.querySelectorAll('.bd-carousel .bd-tile[data-ready="true"]').length >= 12, null, { timeout: 25000 }).catch(() => {});
  const tiles = await P(() => [...document.querySelectorAll(".bd-carousel .bd-tile")].map((t) => ({ cat: t.dataset.cat, ready: t.dataset.ready, title: t.querySelector(".bd-tile-title").textContent, imgs: t.querySelectorAll(".bd-tile-cover img").length, gen: !!t.querySelector(".bd-gen-cover") })));
  const cats = tiles.reduce((m, t) => ((m[t.cat] = (m[t.cat] || 0) + 1), m), {});
  check("carousel: For you ×3, 3+ daily mixes, the week, 5 moods, all prepared ahead", cats.foryou === 3 && cats.daily >= 3 && cats.weekly === 1 && cats.mood === 5 && tiles.every((t) => t.ready === "true"), JSON.stringify({ cats, notReady: tiles.filter((t) => t.ready !== "true").map((t) => t.title) }));
  const covers = await P(() =>
    [...document.querySelectorAll(".bd-carousel .bd-tile")].map((t) => {
      const c = t.querySelector(".bd-cover");
      const svg = c?.querySelector("svg.bd-cover-art");
      return {
        cat: t.dataset.cat,
        title: c?.querySelector(".bd-cover-title")?.textContent || "",
        svgImages: svg ? svg.querySelectorAll("image").length : -1,
        otherImgs: c ? [...c.querySelectorAll("img")].filter((i) => !i.classList.contains("bd-cover-avatar")).length : -1,
        avatars: c ? c.querySelectorAll(".bd-cover-avatar, .bd-cover-initial").length : 0,
        mark: !!c?.querySelector("[data-bd-mixmark]"),
        accents: svg ? svg.querySelectorAll(".bd-cover-accent").length : 0,
        inlineColors: svg ? [...svg.querySelectorAll("*")].some((n) => /#|rgb/i.test(n.getAttribute("fill") || "") || /#|rgb/i.test(n.getAttribute("stroke") || "")) : true,
        // At most 2 line boxes, every one inside the cover: never cut, never overflowing.
        clipped: (() => {
          const tt = c?.querySelector(".bd-cover-title");
          if (!tt?.firstChild) return true;
          const range = document.createRange();
          range.selectNodeContents(tt);
          const rects = [...range.getClientRects()].filter((r) => r.width > 0);
          const box = c.getBoundingClientRect();
          const tops = new Set(rects.map((r) => Math.round(r.top)));
          return tops.size > 2 || rects.some((r) => r.right > box.right - 2 || r.left < box.left || r.bottom > box.bottom);
        })()
      };
    })
  );
  check("covers: every tile has a generated cover with the Mix mark and its name", covers.length === tiles.length && covers.every((c) => c.svgImages === 0 && c.mark && c.title.length > 1 && !c.clipped), JSON.stringify(covers.filter((c) => !(c.svgImages === 0 && c.mark && !c.clipped)).map((c) => [c.title, c.svgImages, c.mark, c.clipped])));
  check("covers: no image but the daily mixes' 3 artist avatars, one accent, colors from tokens only", covers.every((c) => c.otherImgs === 0 && c.accents === 1 && !c.inlineColors) && covers.filter((c) => c.cat === "daily").every((c) => c.avatars >= 1 && c.avatars <= 3) && covers.filter((c) => c.cat !== "daily").every((c) => c.avatars === 0), JSON.stringify(covers.map((c) => [c.title, c.otherImgs, c.accents, c.avatars, c.inlineColors])));
  check("covers: titles in the cover (Mix du jour 1, Découvertes, Chill…)", covers.some((c) => c.title === "Mix du jour 1") && covers.some((c) => c.title === "Découvertes") && covers.some((c) => c.title === "Chill"), covers.map((c) => c.title).join(", "));
  const crossing = await P(() =>
    [...document.querySelectorAll('.bd-carousel .bd-tile:not([data-cat="mood"]) .bd-cover')].flatMap((c) =>
      [...c.querySelectorAll("circle.bd-cover-arc")]
        .map((k) => [+k.getAttribute("cx"), +k.getAttribute("cy"), +k.getAttribute("r")])
        .filter(([x, y, r]) => Math.hypot(Math.max(6 - x, 0, x - 86), Math.max(44 - y, 0, y - 96)) < r)
        .map(() => c.querySelector(".bd-cover-title").textContent)
    )
  );
  check("covers: no arc runs through the text area (eyebrow, title, avatars)", crossing.length === 0, crossing.join(", "));
  const fill = () => P(() => getComputedStyle(document.querySelector(".bd-cover-bg")).fill);
  const darkFill = await fill();
  await page.locator(".bd-mix-row").scrollIntoViewIfNeeded();
  await shot("reco-covers-dark");
  await P(() => __betterDeezer.theme("light"));
  await page.waitForTimeout(150);
  const lightFill = await fill();
  await shot("reco-covers-light");
  check("covers follow the theme live (dark → light)", darkFill !== lightFill && darkFill === (await P(() => "rgb(28, 26, 31)")) && lightFill === "rgb(236, 233, 229)", `${darkFill} → ${lightFill}`);
  await P(() => __betterDeezer.theme("dark"));
  await P(async () => { const r = await fetch("https://raw.githubusercontent.com/Gabizoc/Better-Deezer/main/themes/index.json").then((x) => x.json()); __betterDeezer.themes.install(r.themes.find((t) => t.id === "aurora") || r.themes[0]); __betterDeezer.themes.activate((r.themes.find((t) => t.id === "aurora") || r.themes[0]).id); });
  await page.waitForTimeout(200);
  const auroraFill = await fill();
  await shot("reco-covers-community");
  check("covers follow a community theme too", auroraFill !== darkFill, `${darkFill} → ${auroraFill}`);
  await P(() => __betterDeezer.themes.activate("graphite"));
  await page.waitForTimeout(100);
  const resumeLine = await P(() => ({ text: document.querySelector(".bd-mix-status-text").textContent, link: document.querySelector(".bd-mix-card .bd-mix-link:not([hidden])")?.textContent || "" }));
  check("after a reload: “Resume your mix” on the card", /Mix en pause : Discovery/.test(resumeLine.text) && resumeLine.link === "Reprendre votre mix", JSON.stringify(resumeLine));
  await page.locator(".bd-mix-home").scrollIntoViewIfNeeded();
  await shot("reco-home");
  await P(() => (__player.calls.length = 0));
  await page.click(".bd-mix-card .bd-mix-link");
  await page.waitForFunction(() => __player.calls.some((c) => !c.addQueue) && /En lecture/.test(document.querySelector(".bd-mix-status-text").textContent), null, { timeout: 6000 }).catch(() => {});
  const resumed = await P(() => ({ ids: __player.calls.find((c) => !c.addQueue)?.id || [], status: document.querySelector(".bd-mix-status-text").textContent }));
  check("Resume your mix: plays on from the track it was on", resumed.ids.length >= 10 && /En lecture : Discovery/.test(resumed.status), JSON.stringify({ n: resumed.ids.length, status: resumed.status }));
  // Filters.
  await page.click('.bd-mix-filter[data-filter="mood"]');
  check("filter chips: Ambiance shows only the moods", await P(() => [...document.querySelectorAll(".bd-carousel .bd-tile:not([hidden])")].every((t) => t.dataset.cat === "mood") && document.querySelectorAll(".bd-carousel .bd-tile:not([hidden])").length === 5));
  // The round button on a ready tile plays at once (no computing).
  await page.locator('.bd-carousel .bd-tile:not([hidden])').first().hover();
  await P(() => (__player.calls.length = 0, (window.__t0 = performance.now())));
  await page.locator('.bd-carousel .bd-tile:not([hidden]) .bd-tile-play').first().click();
  await page.waitForFunction(() => __player.calls.some((c) => !c.addQueue), null, { timeout: 6000 }).catch(() => {});
  const instant = await P(() => ({ ms: Math.round(performance.now() - window.__t0), n: __player.calls.find((c) => !c.addQueue)?.id.length, kind: __betterDeezer.reco.stats().lastMix?.kind, page: !!document.getElementById("bd-mixpage") }));
  check("a ready tile's play button plays in one click, without computing or opening the page", instant.n === 20 && instant.ms < 300 && !instant.page, JSON.stringify(instant));
  await page.waitForFunction(() => document.querySelector('.bd-carousel .bd-tile[data-now="playing"]'), null, { timeout: 4000 }).catch(() => {});
  const nowTile = await P(() => { const t = document.querySelector('.bd-carousel .bd-tile[data-now="playing"]'); return t ? { title: t.querySelector(".bd-tile-title").textContent, eq: getComputedStyle(t.querySelector(".bd-eq")).display } : null; });
  check("the playing tile shows an equalizer", nowTile && nowTile.eq === "flex" && nowTile.title === "Chill", JSON.stringify(nowTile));
  await page.locator('.bd-carousel .bd-tile[data-now]').hover();
  await page.locator('.bd-carousel .bd-tile[data-now] .bd-tile-play').click();
  await page.waitForTimeout(200);
  check("the playing tile's play button toggles pause / resume (Deezer's play button)", (await P(() => window.__plays)) === 1);
  await page.click('.bd-mix-filter[data-filter="all"]');
  // Keyboard: Space plays the focused tile (Enter opens it).
  await P(() => (__player.calls.length = 0));
  await page.locator('.bd-carousel .bd-tile[data-cat="weekly"] .bd-tile-btn').focus();
  check("weekly discoveries: “New” until played", await P(() => document.querySelector('.bd-carousel .bd-tile[data-cat="weekly"] .bd-tile-badge')?.textContent === "Nouveau"));
  await page.keyboard.press("Space");
  await page.waitForFunction(() => __player.calls.some((c) => !c.addQueue) && /semaine · 1/.test(document.querySelector(".bd-mix-status-text").textContent), null, { timeout: 6000 }).catch(() => {});
  const wk = await P(() => ({ n: __player.calls.find((c) => !c.addQueue)?.id.length, badge: !!document.querySelector('.bd-carousel .bd-tile[data-cat="weekly"] .bd-tile-badge'), status: document.querySelector(".bd-mix-status-text").textContent, page: !!document.getElementById("bd-mixpage") }));
  check("Space on a focused tile plays it; the weekly badge goes", wk.n === 20 && !wk.badge && !wk.page && /Découvertes de la semaine · 1\/20/.test(wk.status), JSON.stringify(wk));

  // The mix page: Enter (or a click) on a tile opens it inside Deezer's shell.
  const histBefore = await P(() => history.length);
  await page.locator('.bd-carousel .bd-tile[data-key="foryou"] .bd-tile-btn').focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector("#bd-mixpage .bd-mp-row[data-index]", { timeout: 6000 }).catch(() => {});
  const mp = await P(() => {
    const el = document.getElementById("bd-mixpage");
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return {
      title: el.querySelector(".bd-mp-title").textContent,
      cover: !!el.querySelector(".bd-mp-cover .bd-cover svg"),
      withLine: el.querySelector(".bd-mp-with").textContent,
      count: el.querySelector(".bd-mp-count").textContent,
      rows: el.querySelectorAll(".bd-mp-rows .bd-mp-row").length,
      heads: [...el.querySelectorAll(".bd-mp-headrow [role=columnheader]")].map((h) => h.textContent || h.getAttribute("aria-label")),
      deezerHidden: getComputedStyle(document.getElementById("page_content")).display === "none",
      rail: getComputedStyle(document.querySelector(".css-side")).display !== "none",
      left: Math.round(el.querySelector(".bd-mp-head").getBoundingClientRect().left),
      railRight: Math.round(document.querySelector(".css-side").getBoundingClientRect().right),
      card: (() => {
        const h = el.querySelector(".bd-mp-head").getBoundingClientRect();
        const t = el.querySelector(".bd-mp-table").getBoundingClientRect();
        const c = el.querySelector(".bd-mp-close").getBoundingClientRect();
        const probe = document.createElement("div");
        probe.style.borderRadius = "var(--bd-r-dock)";
        el.append(probe);
        const want = getComputedStyle(probe).borderTopLeftRadius;
        probe.remove();
        return { edges: Math.abs(h.left - t.left) < 1 && Math.abs(h.right - t.right) < 1, radius: getComputedStyle(el.querySelector(".bd-mp-head")).borderTopLeftRadius === want && want !== "0px", closeInside: c.top >= h.top && c.right <= h.right && c.left >= h.left };
      })(),
      actions: [...el.querySelectorAll(".bd-mp-toolbar button")].map((b) => b.getAttribute("aria-label") || b.textContent),
      search: el.querySelector(".bd-mp-search")?.placeholder,
      why: el.querySelector(".bd-mp-foot h2")?.textContent,
      artistLink: el.querySelector(".bd-mp-c-artist a")?.getAttribute("href"),
      state: history.state?.bdMix?.kind,
      hist: history.length,
      url: location.href
    };
  });
  check("mix page: opens on Enter, in Deezer's content area (rail kept, Deezer's content hidden)", mp && mp.deezerHidden && mp.rail && mp.left >= mp.railRight, JSON.stringify(mp && { left: mp.left, rail: mp.railRight, hidden: mp.deezerHidden }));
  check("mix page: header with the cover, the title, “Avec …” and “N titres • duration”", mp && mp.cover && mp.title === "Pour toi" && /^Avec .+/.test(mp.withLine) && /^\d+ titres • (\d+ h )?\d+ minutes$/.test(mp.count), JSON.stringify(mp && [mp.title, mp.withLine, mp.count]));
  check("mix page: the header is a card like our album header (table's edges, album radius, close button inside)", mp && mp.card.edges && mp.card.radius && mp.card.closeInside, JSON.stringify(mp?.card));
  check("mix page: Play, Shuffle, Refresh, the explicit chip and the search field", mp && ["Lecture", "Lecture aléatoire", "Renouveler le mix", "Masquer les titres explicites"].every((a) => mp.actions.includes(a)) && mp.search === "Rechercher parmi les titres", JSON.stringify(mp?.actions));
  check("mix page: the track table (Titre, heart, Artiste, Album, duration, Pop.) and “Pourquoi ce mix ?”", mp && mp.rows >= 20 && mp.heads.join("|") === "Titre|Coup de cœur|Artiste|Album|Durée|Pop." && mp.why === "Pourquoi ce mix ?", JSON.stringify(mp && [mp.rows, mp.heads, mp.why]));
  check("mix page: a history entry with the same URL (Deezer's router untouched)", mp && mp.state === "foryou" && mp.hist === histBefore + 1 && mp.url === "https://www.deezer.com/fr/", JSON.stringify(mp && [mp.state, mp.hist, histBefore, mp.url]));
  check("mix page: artist names link to Deezer's own pages", mp && /^\/fr\/artist\/\d+$/.test(mp.artistLink || ""), mp?.artistLink);
  await page.waitForFunction(() => [...document.querySelectorAll("#bd-mixpage .bd-mp-thumb img")].slice(0, 8).every((i) => i.complete), null, { timeout: 4000 }).catch(() => {});
  await shot("reco-mixpage-dark");
  await P(() => __betterDeezer.theme("light"));
  await page.waitForTimeout(150);
  await shot("reco-mixpage-light");
  await P(() => __betterDeezer.theme("dark"));
  // Play from row 3 (double-click): the whole list, from that index.
  await P(() => (__player.calls.length = 0));
  const row3 = await P(() => document.querySelectorAll("#bd-mixpage .bd-mp-rows .bd-mp-row")[2].dataset.id);
  await page.locator("#bd-mixpage .bd-mp-rows .bd-mp-row").nth(2).locator(".bd-mp-c-dur").dblclick();
  await page.waitForFunction((id) => __player.calls.some((c) => !c.addQueue) && document.querySelector(`#bd-mixpage .bd-mp-row[data-id="${id}"][data-playing]`), row3, { timeout: 6000 }).catch(() => {});
  const fromRow = await P((id) => ({ call: __player.calls.find((c) => !c.addQueue), cur: dzPlayer.getCurrentSong()?.SNG_ID, rows: document.querySelectorAll("#bd-mixpage .bd-mp-rows .bd-mp-row").length, lit: [...document.querySelectorAll("#bd-mixpage .bd-mp-row[data-playing]")].map((r) => r.dataset.id), id }), row3);
  check("mix page: double-click on row 3 plays the mix from that row (dzPlayer.play index 2)", fromRow.call?.index === 2 && fromRow.call.id.length === fromRow.rows && fromRow.cur === row3, JSON.stringify({ index: fromRow.call?.index, n: fromRow.call?.id.length, rows: fromRow.rows, cur: fromRow.cur, row3 }));
  check("mix page: the playing row is highlighted", fromRow.lit.length === 1 && fromRow.lit[0] === row3, JSON.stringify(fromRow.lit));
  // The same through the extension's page bridge: the row play button, row 5.
  await P(() => localStorage.setItem("bd:dz:bridge", "1"));
  await page.addScriptTag({ path: join(root, "extension/page-bridge.js") });
  await P(() => (__player.calls.length = 0));
  await page.locator("#bd-mixpage .bd-mp-rows .bd-mp-row").nth(4).hover();
  await page.locator("#bd-mixpage .bd-mp-rows .bd-mp-row").nth(4).locator(".bd-mp-rowplay").click();
  await page.waitForFunction(() => __player.calls.some((c) => !c.addQueue), null, { timeout: 6000 }).catch(() => {});
  check("mix page (extension bridge): the row's play button plays from row 5", (await P(() => __player.calls.find((c) => !c.addQueue)?.index)) === 4);
  await P(() => localStorage.removeItem("bd:dz:bridge"));
  // Filter.
  const firstArtist = await P(() => document.querySelector("#bd-mixpage .bd-mp-rows .bd-mp-c-artist").textContent);
  await page.fill("#bd-mixpage .bd-mp-search", firstArtist);
  const filtered = await P((a) => [...document.querySelectorAll("#bd-mixpage .bd-mp-rows .bd-mp-row")].map((r) => r.querySelector(".bd-mp-c-artist").textContent + " " + r.querySelector(".bd-mp-name").textContent + " " + r.querySelector(".bd-mp-c-album").textContent), firstArtist);
  check("mix page: the search field filters the rows", filtered.length >= 1 && filtered.length < mp.rows && filtered.every((t) => t.toLowerCase().includes(firstArtist.toLowerCase())), `${filtered.length}/${mp.rows}`);
  await page.fill("#bd-mixpage .bd-mp-search", "");
  // Row menu.
  await page.locator("#bd-mixpage .bd-mp-rows .bd-mp-row").first().hover();
  await page.locator("#bd-mixpage .bd-mp-rows .bd-mp-row").first().locator(".bd-mp-more").click();
  const menu = await P(() => [...document.querySelectorAll("#bd-mp-menu .bd-mix-menu-label")].map((l) => l.textContent));
  check("mix page: the row menu (Plus / Moins comme ça, Retirer du mix, Pourquoi ce titre ?, album, artiste)", ["Plus comme ça", "Moins comme ça", "Retirer du mix", "Pourquoi ce titre ?", "Aller à l'artiste"].every((l) => menu.includes(l)), menu.join(" | "));
  const removedId = await P(() => document.querySelector("#bd-mixpage .bd-mp-rows .bd-mp-row").dataset.id);
  await page.locator("#bd-mp-menu .bd-mix-menu-btn", { hasText: "Retirer du mix" }).click();
  check("mix page: “Retirer du mix” removes the row", await P((id) => !document.querySelector(`#bd-mixpage .bd-mp-rows .bd-mp-row[data-id="${id}"]`) && !document.getElementById("bd-mp-menu"), removedId));
  // Heart: the real state (read-only list), a write only from a real click, logged in.
  const writesBefore = gwCalls.filter((m) => m === "song.addFavorites" || m === "song.removeFavorites").length;
  const synthetic = await P(() => __betterDeezer.reco.gwWrite("song.addFavorites", { IDS: ["3135556"] }, new MouseEvent("click")).then(() => "sent", (e) => e.message));
  check("heart: a write without a trusted click is refused before any request", /user click/.test(synthetic) && gwCalls.filter((m) => m === "song.addFavorites").length === writesBefore, synthetic);
  gw.user = 4242;
  await page.locator("#bd-mixpage .bd-mp-rows .bd-mp-row").nth(1).locator(".bd-mp-heart").click();
  await page.waitForFunction(() => document.querySelectorAll("#bd-mixpage .bd-mp-heart[aria-pressed=true]").length >= 1, null, { timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(300);
  const heart = await P(() => document.querySelectorAll("#bd-mixpage .bd-mp-rows .bd-mp-row")[1].querySelector(".bd-mp-heart").getAttribute("aria-pressed"));
  check("heart: a user click adds the favorite with Deezer's own call (song.addFavorites)", heart === "true" && gwCalls.filter((m) => m === "song.addFavorites").length === writesBefore + 1, `${heart} ${gwCalls.slice(-3).join(",")}`);
  gw.user = 0;
  // Back closes, Forward reopens, Escape closes.
  await page.goBack();
  await page.waitForTimeout(200);
  const afterBack = await P(() => ({ page: !!document.getElementById("bd-mixpage"), shown: getComputedStyle(document.getElementById("page_content")).display !== "none", url: location.href }));
  check("mix page: Back closes it and shows Deezer's page again", !afterBack.page && afterBack.shown && afterBack.url === "https://www.deezer.com/fr/", JSON.stringify(afterBack));
  await page.goForward();
  await page.waitForSelector("#bd-mixpage .bd-mp-row[data-index]", { timeout: 4000 }).catch(() => {});
  check("mix page: Forward reopens it", await P(() => !!document.getElementById("bd-mixpage") && document.querySelector(".bd-mp-title").textContent === "Pour toi"));
  await page.locator("#bd-mixpage .bd-mp-play").focus();
  await page.keyboard.press("Escape");
  await page.waitForTimeout(200);
  check("mix page: Escape closes it (and leaves its history entry)", await P((n) => !document.getElementById("bd-mixpage") && !history.state?.bdMix && history.length === n + 1, histBefore));
  // A native link leaves the page cleanly.
  await page.locator('.bd-carousel .bd-tile[data-key="foryou"] .bd-tile-btn').click();
  await page.waitForSelector("#bd-mixpage .bd-mp-c-artist a", { timeout: 4000 }).catch(() => {});
  const artistHref = await P(() => document.querySelector("#bd-mixpage .bd-mp-c-artist a").getAttribute("href"));
  await page.locator("#bd-mixpage .bd-mp-c-artist a").first().click();
  await page.waitForTimeout(200);
  check("mix page: an artist link closes it and goes to Deezer's artist page", await P((h) => !document.getElementById("bd-mixpage") && location.pathname === h && getComputedStyle(document.getElementById("page_content")).display !== "none", artistHref));
  // Hash routing (the Windows app): same page, same history behaviour.
  await page.goto("https://www.deezer.com/#/fr/");
  await page.waitForSelector('.bd-carousel .bd-tile[data-key="foryou"]', { timeout: 8000 }).catch(() => {});
  await page.locator('.bd-carousel .bd-tile[data-key="foryou"] .bd-tile-btn').click();
  await page.waitForSelector("#bd-mixpage .bd-mp-row[data-index]", { timeout: 8000 }).catch(() => {});
  const hashOpen = await P(() => ({ page: !!document.getElementById("bd-mixpage"), hash: location.hash, link: document.querySelector("#bd-mixpage .bd-mp-c-artist a")?.getAttribute("href") }));
  check("hash routing: the page opens, the URL keeps its hash, links are #/fr/artist/…", hashOpen.page && hashOpen.hash === "#/fr/" && /^#\/fr\/artist\/\d+$/.test(hashOpen.link || ""), JSON.stringify(hashOpen));
  await page.goBack();
  await page.waitForTimeout(200);
  check("hash routing: Back closes it, still on #/fr/", await P(() => !document.getElementById("bd-mixpage") && location.hash === "#/fr/"));
  await page.goForward();
  await page.waitForSelector("#bd-mixpage", { timeout: 4000 }).catch(() => {});
  await page.locator("#bd-mixpage .bd-mp-c-album a").first().click();
  await page.waitForTimeout(200);
  check("hash routing: an album link goes to #/fr/album/… and closes the page", await P(() => !document.getElementById("bd-mixpage") && /^#\/fr\/album\/\d+$/.test(location.hash)));
  await page.goto("https://www.deezer.com/fr/");
  await page.waitForSelector(".bd-mix-card", { timeout: 8000 }).catch(() => {});
  await P(() => (__player.calls.length = 0));
  await page.locator('.bd-carousel .bd-tile[data-cat="weekly"] .bd-tile-btn').focus();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => /semaine · 1/.test(document.querySelector(".bd-mix-status-text").textContent), null, { timeout: 6000 }).catch(() => {});
  await page.waitForFunction(() => document.querySelector(".bd-mix-card .bd-mix-link:not([hidden])")?.textContent === "Arrêter après ce lot", null, { timeout: 6000 }).catch(() => {});
  await page.click(".bd-mix-card .bd-mix-link");
  await page.waitForFunction(() => document.querySelector(".bd-mix-card .bd-mix-link").textContent === "Continuer sans fin", null, { timeout: 3000 }).catch(() => {});
  check("“Stop after this batch” on the card while a mix plays", await P(() => document.querySelector(".bd-mix-card .bd-mix-link").textContent === "Continuer sans fin"));
  // Hiding a kind of tile (home settings).
  await P(() => localStorage.setItem("bd:home:dailymixes", "false"));
  await page.reload();
  await page.waitForSelector(".bd-carousel .bd-tile", { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(500);
  check("home settings: daily mixes can be hidden", await P(() => !document.querySelector('.bd-carousel .bd-tile[data-cat="daily"]') && !!document.querySelector(".bd-mix-card")));
  await P(() => localStorage.removeItem("bd:home:dailymixes"));
  await page.goto("https://www.deezer.com/fr/artist/27");
  await page.waitForFunction(() => window.__betterDeezer, null, { timeout: 5000 });

  // Settings › Recommendations.
  await P(() => __betterDeezer.settings());
  await page.click('#bd-settings [data-tab="reco"]');
  await wait(200);
  const set = await P(() => {
    const body = document.querySelector("#bd-settings .bd-settings-body");
    const row = (label) => [...body.querySelectorAll(".bd-set-row")].find((r) => r.querySelector(".bd-set-label")?.textContent === label);
    return { labels: [...body.querySelectorAll(".bd-set-label")].map((l) => l.textContent), slider: body.querySelector(".bd-range")?.value, lb: row("ListenBrainz")?.querySelector("input").checked, deezer: row("Deezer")?.querySelector("input").disabled, sections: [...body.querySelectorAll("h3")].map((h) => h.textContent) };
  });
  check("settings: Recommendations tab with the Mix, sources, data and blocklist", set.sections.includes("Better Deezer Mix") && set.sections.includes("Sources") && set.sections.includes("Vos données") && set.sections.includes("Ne plus me recommander"), set.sections.join(" / "));
  check("settings: each home block can be hidden", ["Carte Better Deezer Mix", "Pour toi, Découverte, Redécouverte", "Mix du jour sur l'accueil", "Découvertes de la semaine", "Selon l'ambiance"].every((l) => set.labels.includes(l)), set.labels.join(" | "));
  check("settings: slider at 30 %, ListenBrainz off by default, Deezer always on", set.slider === "30" && set.lb === false && set.deezer === true, JSON.stringify(set));
  await page.waitForSelector("#bd-settings .bd-reco-dash", { timeout: 3000 }).catch(() => {});
  const dash = await P(() => [...document.querySelectorAll("#bd-settings .bd-reco-tile")].map((t) => t.textContent));
  check("dashboard: skip rate of the mixes vs Flow, discoveries, likes", dash.length === 4 && /mix/.test(dash[0]) && /Flow/.test(dash[1]), dash.join(" | "));
  const numbers = await P(() => __betterDeezer.reco.dashboard());
  check("dashboard: our mixes are counted apart from the other sources", numbers.families.some((f) => f.family === "bd-mix" && f.skips >= 1) && numbers.families.some((f) => f.family === "album"), JSON.stringify(numbers.families.map((f) => [f.family, f.plays, f.skips])));
  await page.locator("#bd-settings .bd-reco-dash").scrollIntoViewIfNeeded().catch(() => {});
  await shot("reco-dashboard");
  await shot("reco-settings");
  const marks = await P(async () => {
    const out = { reco: !!document.querySelector("#bd-settings .bd-set-mixtitle svg[data-bd-mixmark]") };
    document.querySelector('#bd-settings [data-tab="shortcuts"]').click();
    await new Promise((r) => setTimeout(r, 100));
    out.shortcuts = document.querySelectorAll("#bd-settings .bd-shortcuts svg[data-bd-mixmark]").length === 2;
    document.querySelector('#bd-settings [data-tab="modules"]').click();
    await new Promise((r) => setTimeout(r, 100));
    out.modules = !!document.querySelector("#bd-settings .bd-module-icon svg[data-bd-mixmark]");
    document.querySelector('#bd-settings [data-tab="reco"]').click();
    await new Promise((r) => setTimeout(r, 100));
    const ids = [...document.querySelectorAll("mask[id^='bd-mixmark-']")].map((m) => m.id);
    out.uniqueMasks = ids.length >= 2 && new Set(ids).size === ids.length;
    return out;
  });
  check("Mix mark in Settings › Recommendations, Shortcuts and Modules; mask ids unique", marks.reco && marks.shortcuts && marks.modules && marks.uniqueMasks, JSON.stringify(marks));
  await page.keyboard.press("Escape");

  // gw-light is read-only by construction.
  const refused = await P(() => __betterDeezer.reco.gw("song.addFavorites").then(() => "sent", (e) => e.message));
  check("gw-light: a write method is refused before any request", /not allowed/.test(refused) && gwCalls.filter((m) => m === "song.addFavorites").length === 1 /* the heart click only */, refused);
  check("gw-light: only allowlisted reads were ever called, plus the one heart write from a click", gwCalls.every((m) => ["deezer.getUserData", "favorite_song.getList", "song.getSearchTrackMix", "song.getFavoriteIds"].includes(m) || m === "song.addFavorites") && gwCalls.filter((m) => m === "song.addFavorites").length === 1, [...new Set(gwCalls)].join(","));
  const tm = await P(async () => {
    const r = await __betterDeezer.reco.mix("track", { id: "3135556", title: "One More Time", artistId: "27", artist: "Daft Punk" });
    const t = r.tracks.find((x) => x.generator === "g4");
    return { n: r.tracks.filter((x) => x.generator === "g4").length, why: t ? (await __betterDeezer.reco.remember([t]), __betterDeezer.reco.why(t.id)) : "" };
  });
  check("track mix: Deezer's own “Mix inspired by this track” feeds it (G4)", tm.n > 0 && gwCalls.includes("song.getSearchTrackMix") && /inspiré par « One More Time »/.test(tm.why), JSON.stringify(tm));

  const exported = await P(() => __betterDeezer.reco.export());
  check("data: export holds the log, the learning and the settings", exported.app === "better-deezer" && exported.log.length >= recoLog.length && "reco:discovery" in exported.settings);
  await P(() => __betterDeezer.reco.erase());
  check("data: erase empties the log", (await P(() => __betterDeezer.reco.log(0))).length === 0);
  check("privacy: no request to MetaBrainz while ListenBrainz is off", metabrainzCalls.length === 0, metabrainzCalls.join(" "));
}

// ---------- Favorites import, logged in (desktop app bug report) ----------
{
  const P = (fn, arg) => page.evaluate(fn, arg);
  gw.user = 4242;
  gw.favDelay = 2500;
  await page.goto("https://www.deezer.com/fr/");
  await page.waitForFunction(() => window.__betterDeezer, null, { timeout: 5000 });
  // A fresh device: no database at all, then the first load.
  await P(() => new Promise((r) => { const q = indexedDB.deleteDatabase("better-deezer-reco"); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  await page.reload();
  await page.waitForSelector(".bd-mix-card .bd-mix-kind", { timeout: 6000 }).catch(() => {});
  await page.waitForTimeout(1500); // the import has started, favorite_song.getList is still pending
  await P(() => (__player.calls.length = 0));
  await page.click('.bd-mix-kind[data-kind="foryou"]');
  await page.waitForTimeout(300);
  const during = await P(() => ({ toast: document.querySelector(".bd-reco-toast")?.textContent || "", picker: !!document.querySelector(".bd-mix-picker:not([hidden])"), seed: __betterDeezer.reco.stats().seed }));
  check("logged in: clicking during the import says so, no artist picker", /Importation de vos coups de cœur/.test(during.toast) && !during.picker && during.seed.state === "running", JSON.stringify(during));
  await page.waitForFunction(() => __player.calls.some((c) => !c.addQueue), null, { timeout: 10000 }).catch(() => {});
  const after = await P(async () => ({ seed: __betterDeezer.reco.stats().seed, played: __player.calls.find((c) => !c.addQueue)?.id.length, picker: !!document.querySelector(".bd-mix-picker:not([hidden])"), bad: (await __betterDeezer.reco.log(0)).filter((r) => r.endReason === "seed-like" && !(r.startedAt > 1e12 && Number.isInteger(r.hour))).length }));
  check("logged in: favorites imported (numeric and text dates), then the mix plays", after.seed.state === "done" && after.seed.count === 40 && after.played === 20 && !after.picker && after.bad === 0, JSON.stringify(after));
  // A failed import is not marked done: retried on the next load, and the picker offers a retry.
  await P(() => new Promise((r) => { const q = indexedDB.deleteDatabase("better-deezer-reco"); q.onsuccess = q.onerror = q.onblocked = () => r(); }));
  gw.favDelay = 0;
  const failing = (route) => route.fulfill({ status: 500, body: "oops" });
  await context.route("https://www.deezer.com/ajax/gw-light.php?method=favorite_song.getList**", failing);
  await page.reload();
  await page.waitForFunction(() => ["failed", "done"].includes(__betterDeezer.reco.stats().seed.state), null, { timeout: 8000 }).catch(() => {});
  const failed = await P(() => __betterDeezer.reco.stats().seed);
  check("logged in: a failed import reports its error and is not marked done", failed.state === "failed" && /HTTP 500/.test(failed.error || ""), JSON.stringify(failed));
  await context.unroute("https://www.deezer.com/ajax/gw-light.php?method=favorite_song.getList**", failing);
  for (let i = errors.length - 1; i >= 0; i--) if (/status of 500/.test(errors[i])) errors.splice(i, 1); // the failure we caused
  await page.reload();
  await page.waitForFunction(() => __betterDeezer.reco.stats().seed.state === "done", null, { timeout: 8000 }).catch(() => {});
  check("logged in: the next load retries the import", (await P(() => __betterDeezer.reco.stats().seed)).count === 40);
  gw.user = 0;
}

//@@CHECKS@@

// Marketing pages on www.deezer.com (download, offers...): Better Deezer stays asleep, no warning.
const warnings = [];
page.on("console", (m) => m.type() === "warning" && /Better Deezer/.test(m.text()) && warnings.push(m.text()));
await page.goto("https://www.deezer.com/explore/fr/download/");
await page.waitForTimeout(600);
check("not started on /explore/ pages", await $eval(() => !window.__betterDeezer && !document.documentElement.hasAttribute("data-bd")));
await context.route("https://www.deezer.com/fr/marketing-test", (route) =>
  route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: "<!doctype html><title>Deezer</title><h1>Offres</h1><p>Pas de lecteur ici.</p>" })
);
await page.goto("https://www.deezer.com/fr/marketing-test");
await page.waitForTimeout(4600);
check("asleep on a page without the player, and no 'anchors not found' warning", await $eval(() => !window.__betterDeezer && !document.documentElement.hasAttribute("data-bd")) && warnings.length === 0, warnings.join(" | "));
await page.evaluate(() => {
  const root = document.createElement("div");
  root.className = "naboo";
  root.innerHTML = '<main id="page_content"></main>';
  document.body.append(root);
});
await page.waitForTimeout(400);
check("wakes up when the player appears later (single-page navigation)", await $eval(() => !!window.__betterDeezer && document.documentElement.dataset.bd === "on"));

check("no page errors", errors.length === 0, errors.join(" | "));
await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed. Screenshots: ${out}`);
process.exit(failed.length ? 1 : 0);
