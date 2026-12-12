// Plays a real session, saved on the phone with "Save data", back through the app: the same body points
// the AI found and the same motion sensor readings, at the same times, with the same settings.
// Use it to see what a changed version of the AI would have said on real sailing.
//   node sim/replay.js <ilca-data-....json.gz> [--from SECONDS] [--to SECONDS] [app folder]
// It runs in real time (a 10-minute piece takes 10 minutes): use --from/--to to play part of a session.
const { chromium } = require("playwright");
const fs = require("fs"), os = require("os"), path = require("path"), zlib = require("zlib"), { spawn } = require("child_process");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const args = process.argv.slice(2), opt = {}, rest = [];
for (let i = 0; i < args.length; i++) if (args[i].startsWith("--")) opt[args[i].slice(2)] = Number(args[++i]); else rest.push(args[i]);
const [file, repo = path.join(__dirname, "..")] = rest;
if (!file) { console.log("usage: node sim/replay.js <ilca-data file> [--from s] [--to s] [app folder]"); process.exit(1); }

let raw = fs.readFileSync(file);
if (raw[0] === 0x1f && raw[1] === 0x8b) raw = zlib.gunzipSync(raw);
const data = JSON.parse(raw.toString("utf8"));
if (data.format !== "ilca-coach-data") { console.log("This isn't an ILCA Coach data file."); process.exit(1); }
const lastT = Math.max(0, ...data.frames.map((f) => f[0]), ...data.motion.map((m) => m[0])) / 1000;
const from = opt.from || 0, to = Math.min(opt.to || Infinity, lastT);
const start = Math.max(0, from - 30);           // 30 s of warm-up before --from, so the app has the same history as on the phone
const inside = (t) => t >= start * 1000 && t <= to * 1000;
const play = { from: start, frames: data.frames.filter((f) => inside(f[0])), motion: data.motion.filter((m) => inside(m[0])),
  gps: (data.gps || []).filter((g) => inside(g[0]) && g[1] != null) };
const S = data.settings || {};

// a plain camera picture of the same size as the phone's (the body points are kept as fractions of it)
const W = (data.video && data.video.width) || 1280, H = (data.video && data.video.height) || 720;
const y4m = path.join(os.tmpdir(), `ilca-replay-${W}x${H}.y4m`);
if (!fs.existsSync(y4m)) {
  const frame = Buffer.alloc((W * H * 3) / 2, 128);
  fs.writeFileSync(y4m, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg\n`), Buffer.from("FRAME\n"), frame, Buffer.from("FRAME\n"), frame]));
}

(async () => {
  const port = 9500 + Math.floor(Math.random() * 400);
  const server = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1"], { cwd: repo, stdio: "ignore" });
  await wait(800);
  const b = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-video-capture=${y4m}`] });
  const portrait = H > W;
  const ctx = await b.newContext({ permissions: ["camera", "accelerometer", "gyroscope"], viewport: portrait ? { width: 390, height: 844 } : { width: 844, height: 390 }, serviceWorkers: "block" });
  await ctx.addInitScript((S) => {
    if (sessionStorage.getItem("replayInit")) return;
    sessionStorage.setItem("replayInit", "1");
    const set = { "coach.mode": S.filming, "coach.camera": S.camera, "coach.wind": S.wind, "coach.talk": S.talk, "coach.strict": S.strict,
      "coach.detect": S.detect, "coach.checks": S.checks && JSON.stringify(S.checks), "coach.record": "0" };
    for (const [k, v] of Object.entries(set)) if (v != null) localStorage.setItem(k, v);
  }, S);
  await ctx.addInitScript(() => {
    // speech: "talks" for about 0.4 s a word, like a real phone
    let busyUntil = 0;
    Object.defineProperty(speechSynthesis, "speaking", { get: () => performance.now() < busyUntil, configurable: true });
    speechSynthesis.speak = (u) => { busyUntil = Math.max(performance.now(), busyUntil) + 400 * u.text.split(/\s+/).length; };
    speechSynthesis.cancel = () => { busyUntil = 0; };
    // the recording, fetched before Start is pressed
    const P = (window.__replay = { ready: false, angle: 0, calls: 0, found: 0 });
    if (location.protocol.startsWith("http")) fetch("/__replay.json").then((r) => r.json()).then((d) => Object.assign(P, d, { ready: true }));
    const D = () => window.coachDebug;
    const nowMs = (ts) => (D() && D().startTime ? (ts ?? performance.now()) - D().startTime + P.from * 1000 : -1);
    try { Object.defineProperty(screen.orientation, "angle", { get: () => P.angle, configurable: true }); } catch {}
    // the AI: the last thing the phone's AI found, if it is recent
    let fi = 0;
    window.__simDetect = (ts) => {
      const t = nowMs(ts); P.calls++;
      if (!P.ready || t < 0) return null;
      const F = P.frames;
      while (fi + 1 < F.length && F[fi + 1][0] <= t) fi++;
      const f = F[fi];
      if (!f || f[0] > t || t - f[0] > 250 || f.length < 199) return null;
      const v = document.querySelector("#video"), W = v.videoWidth, H = v.videoHeight;
      const view = (D() && D().aiView) || { x0: 0, y0: 0, w: W, h: H };
      const lm = [], w3 = [];
      for (let i = 0; i < 33; i++) {
        lm.push({ x: (f[1 + 3 * i] / 1e4 * W - view.x0) / view.w, y: (f[2 + 3 * i] / 1e4 * H - view.y0) / view.h, z: 0, visibility: f[3 + 3 * i] / 100 });
        w3.push({ x: f[100 + 3 * i] / 1000, y: f[101 + 3 * i] / 1000, z: f[102 + 3 * i] / 1000, visibility: f[3 + 3 * i] / 100 });
      }
      P.found++;
      return { lm, w3 };
    };
    // the motion sensors, at their recorded times (before Start: the first reading, so the app sees the sensors)
    let mi = 0;
    const fire = (m) => {
      P.angle = m[7];
      window.dispatchEvent(new DeviceMotionEvent("devicemotion", {
        accelerationIncludingGravity: { x: m[1] / 100, y: m[2] / 100, z: m[3] / 100 },
        rotationRate: { alpha: m[4] / 10, beta: m[5] / 10, gamma: m[6] / 10 }, interval: 16,
      }));
    };
    // the GPS: the recorded speed and course at their times (no positions were saved)
    const watchers = new Map(); let wid = 0, gi = 0;
    if (navigator.geolocation) {
      navigator.geolocation.watchPosition = (ok) => { watchers.set(++wid, ok); return wid; };
      navigator.geolocation.clearWatch = (id) => watchers.delete(id);
    }
    const fix = (g) => ({ timestamp: Date.now(), coords: { latitude: 0, longitude: 0, accuracy: g[3], altitude: null, altitudeAccuracy: null, speed: g[1] / 100, heading: g[2] == null ? null : g[2] / 10 } });
    setInterval(() => {
      if (!P.ready) return;
      const t = nowMs();
      if (t >= 0) while (P.gps && gi < P.gps.length && P.gps[gi][0] <= t) { const g = P.gps[gi++]; for (const ok of watchers.values()) ok(fix(g)); }
      if (!P.motion.length) return;
      if (t < 0) { fire(P.motion[0]); return; }
      while (mi < P.motion.length && P.motion[mi][0] <= t) fire(P.motion[mi++]);
    }, 8);
  });
  await ctx.route(/cdn\.jsdelivr\.net|storage\.googleapis\.com/, (r) => r.abort());
  // the forecast the phone had (its wind direction is where the app starts from)
  const F = data.forecast;
  await ctx.route(/open-meteo/, (r) => (!F ? r.abort() : r.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    body: JSON.stringify({ current: { wind_speed_10m: F.knots, wind_gusts_10m: F.gusts, wind_direction_10m: F.deg } }) })));
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[\d.]+\/vision_bundle\.mjs/, (r) =>
    r.fulfill({ status: 200, body: fs.readFileSync(path.join(__dirname, "fake_bundle.mjs")), headers: { "content-type": "text/javascript", "access-control-allow-origin": "*" } }));
  await ctx.route(/\/__replay\.json$/, (r) => r.fulfill({ status: 200, body: JSON.stringify(play), headers: { "content-type": "application/json" } }));
  const page = await ctx.newPage();
  const errs = []; page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(`http://localhost:${port}/`);
  await page.waitForFunction(() => window.__replay && window.__replay.ready, null, { timeout: 60000 });
  await page.click("#startBtn");
  await page.waitForSelector("#coach:not([hidden])", { timeout: 30000 });
  process.stderr.write(`Replaying ${(to - start).toFixed(0)} s of sailing (${start.toFixed(0)}-${to.toFixed(0)} s)...\n`);
  await page.waitForFunction((len) => (performance.now() - window.coachDebug.startTime) / 1000 > len + 1, to - start, { timeout: (to - start + 60) * 1000, polling: 1000 });
  const R = await page.evaluate(() => {
    const D = window.coachDebug, s = D.buildSession();
    return { events: s.events.filter((e) => e.kind !== "info"), tacks: D.tacks.tacks, errors: D.errors, calls: window.__replay.calls, found: window.__replay.found };
  });
  await b.close(); server.kill();

  // times below are from the start of the session on the phone
  const before = ((data.results && data.results.events) || []).filter((e) => e.kind !== "info" && e.t >= from && e.t <= to);
  const after = R.events.map((e) => ({ ...e, t: +(e.t + start).toFixed(1) })).filter((e) => e.t >= from && e.t <= to);
  const tacksNow = R.tacks.filter((k) => k.t + start >= from && k.t + start <= to).length;
  console.log(`\n=== replay of ${path.basename(file)} (${data.date || ""}), ${from}-${to.toFixed(0)} s ===`);
  console.log(`settings: ${JSON.stringify(S)}`);
  console.log(`AI checks ${R.calls}, sailor found ${R.found}. Tacks/gybes: on the phone ${((data.results && data.results.tacks) || []).filter((k) => k.t >= from && k.t <= to).length}, now ${tacksNow}`);
  console.log("\n  time   on the phone                                    now");
  const rows = [...before.map((e) => ({ t: e.t, a: e })), ...after.map((e) => ({ t: e.t, b: e }))].sort((x, y) => x.t - y.t);
  for (const r of rows) {
    const txt = (e) => (e ? `${e.kind}: ${e.text}` : "").slice(0, 46).padEnd(46);
    console.log(`${String(r.t.toFixed(1)).padStart(7)}  ${txt(r.a)}  ${r.b ? txt(r.b) : ""}`);
  }
  if (R.errors.length || errs.length) console.log("ERRORS", JSON.stringify(R.errors), JSON.stringify(errs));
})().catch((e) => { console.log("FAIL", e); process.exit(1); });
