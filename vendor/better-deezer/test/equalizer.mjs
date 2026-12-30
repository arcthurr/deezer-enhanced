// Equalizer and bass boost test: the menu in the desktop app's top bar, and the real sound
// going through core/43-audio.js, rendered by Chromium.
//   npm run build && node test/equalizer.mjs
// Stands in for the app: a stub of its bridge and of src/view/media_tap.ts.
import { createRequire } from "node:module";
import { readFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const { chromium } = createRequire(import.meta.url)("playwright");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = process.env.BD_SHOTS || join(root, "test/.out");
mkdirSync(out, { recursive: true });
const fixture = readFileSync(join(root, "test/fixture.html"), "utf8");
const payload = readFileSync(join(root, "dist/better-deezer.user.js"), "utf8");

let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail !== "" ? `  (${detail})` : ""}`);
};

const browser = await chromium.launch({ args: ["--autoplay-policy=no-user-gesture-required"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "en-GB" });
await context.route("**/*", (r) => (r.request().url().startsWith("https://www.deezer.com/") ? r.fulfill({ contentType: "text/html; charset=utf-8", body: fixture.replace('lang="fr"', 'lang="en"') }) : r.abort()));
await context.addInitScript(() => {
  localStorage.getItem("bd:welcome") ?? localStorage.setItem("bd:welcome", "true");
  window.view = {
    appAPI: { goBack() {}, goForward() {}, setSetting() {}, getWindowState: async () => ({ transparent: false }) },
    settingsAPI: { getSettings: async () => ({ betterDeezer: true }), onSetProperty() {} }
  };
  const tap = (window.__deezerEnhancedMedia = { elements: new Set(), onMedia: null });
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function () {
    tap.elements.add(this);
    tap.onMedia?.(this);
    return play.call(this);
  };
  // Listen to what leaves for the speakers.
  window.contexts = 0;
  const Native = window.AudioContext;
  window.AudioContext = class extends Native {
    constructor() {
      super();
      window.contexts++;
      window.meter = this.createAnalyser();
      window.meter.fftSize = 16384;
      window.meter.smoothingTimeConstant = 0;
    }
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode) connect.call(this, window.meter);
    return connect.call(this, to, ...rest);
  };
  // Two quiet tones (62 Hz and 4 kHz), in an element that never enters the page, like Deezer's.
  window.playTones = () => {
    const rate = 48000;
    const n = rate * 60;
    const b = new DataView(new ArrayBuffer(44 + n * 2));
    const s = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    s(0, "RIFF"); b.setUint32(4, 36 + n * 2, true); s(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, "data"); b.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) b.setInt16(44 + i * 2, 1000 * (Math.sin((2 * Math.PI * 62 * i) / rate) + Math.sin((2 * Math.PI * 4000 * i) / rate)), true);
    window.song = new Audio(URL.createObjectURL(new Blob([b.buffer], { type: "audio/wav" })));
    return window.song.play();
  };
  window.level = (freq) => {
    const d = new Float32Array(window.meter.frequencyBinCount);
    window.meter.getFloatFrequencyData(d);
    const i = Math.round((freq / window.meter.context.sampleRate) * window.meter.fftSize);
    return Math.max(...d.slice(i - 3, i + 4));
  };
});
const page = await context.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto("https://www.deezer.com/en/");
await page.evaluate(() => window.playTones()); // before the payload, as in the app
await page.evaluate(payload);
const button = page.locator('[data-bd-app="equalizer"]');
await button.waitFor();

check("button sits right before Settings", await button.evaluate((b) => b.nextElementSibling?.dataset.bdApp === "settings"));
check("audio untouched while everything is off", (await page.evaluate(() => window.contexts)) === 0);

await button.click();
const pop = page.locator(".bd-sound");
const eqSwitch = pop.locator(".bd-switch").nth(0);
const bassSwitch = pop.locator(".bd-switch").nth(1);
const chip = (name) => pop.locator(".bd-sound-chip", { hasText: new RegExp(`^${name}$`) });
const settle = () => page.waitForTimeout(800);
const levels = async () => (await settle(), page.evaluate(() => [window.level(62), window.level(4000)]));
const setRange = (label, value) =>
  pop.getByRole("slider", { name: label, exact: true }).evaluate((el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); }, String(value));

check("both start off", !(await eqSwitch.isChecked()) && !(await bassSwitch.isChecked()));
await eqSwitch.check();
const flat = await levels();
check("the song goes through the equalizer", flat[1] > -80, flat.map((v) => v.toFixed(1)).join(" / "));
check("button lights up while active", (await button.getAttribute("data-active")) === "true");

await setRange("4k", -12);
await setRange("62", 6);
let now = await levels();
check("4 kHz band at -12 dB", Math.abs(now[1] - flat[1] + 12) < 1, (now[1] - flat[1]).toFixed(1));
check("62 Hz band at +6 dB", Math.abs(now[0] - flat[0] - 6) < 1, (now[0] - flat[0]).toFixed(1));
await chip("Rock").click();
await page.screenshot({ path: join(out, "eq.png") });
check("preset moves the sliders", (await pop.getByRole("slider", { name: "31", exact: true }).inputValue()) === "5");

await eqSwitch.uncheck();
now = await levels();
check("equalizer off: neutral again", Math.abs(now[0] - flat[0]) < 0.5 && Math.abs(now[1] - flat[1]) < 0.5);

await bassSwitch.check();
await setRange("Output volume", 100);
now = await levels();
check("bass boost Warm: more bass (+8 shelf, +3 drive), +3 dB elsewhere", now[0] - flat[0] > 8 && now[0] - flat[0] < 12 && Math.abs(now[1] - flat[1] - 3) < 1, now.map((v, i) => (v - flat[i]).toFixed(1)).join(" / "));
await page.screenshot({ path: join(out, "eq-bass.png") });
await bassSwitch.uncheck();
now = await levels();
check("bass boost off: neutral again", Math.abs(now[0] - flat[0]) < 0.5 && Math.abs(now[1] - flat[1]) < 0.5);

const box = await pop.boundingBox();
check("menu stays in the window", box.x >= 0 && box.y >= 0 && box.x + box.width <= 1280 && box.y + box.height <= 800);
await page.keyboard.press("Escape");
check("Escape closes the menu", (await pop.count()) === 0);
await button.click();
await page.mouse.click(300, 600);
check("a click elsewhere closes the menu", (await pop.count()) === 0);

await button.click();
await bassSwitch.check();
await page.evaluate(() => window.__betterDeezer.disable("equalizer"));
now = await levels();
check("module off: button, menu and effect gone", (await button.count()) === 0 && (await pop.count()) === 0 && Math.abs(now[0] - flat[0]) < 0.5);
await page.evaluate(() => window.__betterDeezer.enable("equalizer"));
await button.waitFor();
await button.click();
check("module back on: settings kept", await bassSwitch.isChecked());
check("no page errors", errors.length === 0, errors.join(" | "));

await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
