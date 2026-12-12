// Runs the real app on a simulated sailing session and scores it against the truth.
//   node sim/run.js <upwind|light|downwind|race|trapezoid> [seed] [app folder]
// Options (environment): SIM_NOISE=2 twice the AI jitter; SIM_PITCH=25 phone tilted 25° down;
//   SIM_CAMERA=user selfie camera facing the sailor; SIM_GPS=off|nospeed no GPS, or GPS without its own speed;
//   SIM_WIND=off no forecast, or SIM_WIND=60 a forecast wind direction 60° wrong (the app must learn it from tacks);
//   SIM_WEAK=port|starboard the sailor hikes 10° less on that tack (the results should say so)
const { chromium } = require("playwright");
const fs = require("fs"), { spawn } = require("child_process");
const SIM = __dirname;
const [scenario = "upwind", seedArg = "12345", repo = require("path").join(__dirname, "..")] = process.argv.slice(2);
const WIND = { upwind: "strong", light: "light", downwind: "strong", race: "strong", trapezoid: "strong" }[scenario];
const WIND_FROM = { upwind: 315, light: 315, race: 315, downwind: 210, trapezoid: 315 }[scenario];          // as in sailor.js
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const port = 9100 + Math.floor(Math.random() * 400);
  const server = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1"], { cwd: repo, stdio: "ignore" });
  await wait(800);
  const b = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
  const ctx = await b.newContext({ permissions: ["camera", "accelerometer", "gyroscope"], viewport: { width: 844, height: 390 }, serviceWorkers: "block" });
  const E = process.env;
  await ctx.addInitScript(([scenario, seed, wind, noise, pitch, camera, gps, weak]) => {
    window.__SIM_SCENARIO = scenario; window.__SIM_SEED = seed; window.__SIM_NOISE = noise;
    window.__SIM_PITCH = pitch; window.__SIM_CAMERA = camera; window.__SIM_GPS = gps; window.__SIM_WEAK = weak;
    if (!sessionStorage.getItem("simInit")) {
      sessionStorage.setItem("simInit", "1");
      for (const [k, v] of Object.entries({ "coach.mode": "boat", "coach.camera": camera, "coach.wind": wind, "coach.talk": "normal", "coach.record": "0" })) localStorage.setItem(k, v);
    }
    // speech: "talks" for about 0.4 s a word, like a real phone
    let busyUntil = 0;
    Object.defineProperty(speechSynthesis, "speaking", { get: () => performance.now() < busyUntil, configurable: true });
    speechSynthesis.speak = (u) => { busyUntil = Math.max(performance.now(), busyUntil) + 400 * u.text.split(/\s+/).length; };
    speechSynthesis.cancel = () => { busyUntil = 0; };
  }, [scenario, Number(seedArg), WIND, Number(E.SIM_NOISE || 1), Number(E.SIM_PITCH || 0), E.SIM_CAMERA || "environment", E.SIM_GPS || "on", E.SIM_WEAK || ""]);
  await ctx.addInitScript({ path: `${SIM}/sailor.js` });
  await ctx.route(/cdn\.jsdelivr\.net|storage\.googleapis\.com/, (r) => r.abort());
  // the forecast: the true wind direction (or off, or wrong by SIM_WIND degrees)
  await ctx.route(/open-meteo/, (r) => (E.SIM_WIND === "off" ? r.abort() : r.fulfill({ status: 200, headers: { "content-type": "application/json", "access-control-allow-origin": "*" },
    body: JSON.stringify({ current: { wind_speed_10m: 14, wind_gusts_10m: 18, wind_direction_10m: (WIND_FROM + Number(E.SIM_WIND || 0) + 360) % 360 } }) })));
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[\d.]+\/vision_bundle\.mjs/, (r) =>
    r.fulfill({ status: 200, body: fs.readFileSync(`${SIM}/fake_bundle.mjs`), headers: { "content-type": "text/javascript", "access-control-allow-origin": "*" } }));
  const page = await ctx.newPage();
  const errs = []; page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(`http://localhost:${port}/`);
  await page.click("#startBtn");
  await page.waitForSelector("#coach:not([hidden])", { timeout: 30000 }).catch(async (e) => { console.log(await page.textContent("#status"), JSON.stringify(await page.evaluate(() => window.coachDebug.errors)), errs); throw e; });
  const end = await page.evaluate(() => window.__sim.truth.end);
  // upwind / reaching / downwind as the app sees it, twice a second
  await page.evaluate(() => { window.__legs = []; setInterval(() => { const D = window.coachDebug; if (D.tacks) window.__legs.push([(performance.now() - D.startTime) / 1000, D.tacks.leg]); }, 500); });
  process.stderr.write(`${scenario}: ${end.toFixed(0)} s of sailing...\n`);
  await page.waitForFunction((end) => (performance.now() - window.coachDebug.startTime) / 1000 > end + 2, end, { timeout: (end + 60) * 1000, polling: 1000 });

  const R = await page.evaluate(() => {
    const D = window.coachDebug, S = window.__sim, s = D.buildSession();
    const smp = s.samples.map((r) => ({ t: +r[0], hike: +r[3], heel: r[5] === "" ? null : +r[5], tip: r[7] }));
    const inSteady = (t) => S.truth.steady.find((g) => t >= g.from && t <= g.to);
    const err = { hike: [], heel: [] };
    for (const x of smp) {
      if (!inSteady(x.t)) continue;
      err.hike.push(x.hike - S.hike(x.t));
      if (x.heel != null) err.heel.push(x.heel - S.heel(x.t));
    }
    // speed truth for each tack: speed before, lowest, and the true speed every 0.05 s (to time "back to speed"
    // from the same moment the app does)
    const spd = (x) => {
      const vB = S.speed(x.t0 - 3); let vMin = vB;
      for (let t = x.t0; t <= x.t + 8; t += 0.05) vMin = Math.min(vMin, S.speed(t));
      const trace = []; for (let t = x.t0; t <= x.t + 30; t += 0.05) trace.push([t, S.speed(t)]);
      return { vB, loss: vB - vMin, trace };
    };
    const upSpeeds = [];
    const afterTurn = (t) => [...S.truth.tacks, ...S.truth.gybes].some((x) => t >= x.t0 && t <= x.t + 12);   // the app leaves these out too
    for (let t = 0; t < S.truth.end; t += 0.5) if (!afterTurn(t) && S.truth.steady.some((g) => t >= g.from && t <= g.to && !/running|reaching/.test(g.note || ""))) upSpeeds.push(S.speed(t));
    // true hiking on each tack, upwind (the same stretches as the speed)
    const sideTruth = {};
    for (const k of ["starboard", "port"]) {
      const hs = []; for (let t = 0; t < S.truth.end; t += 0.5) if (!afterTurn(t) && S.tack(t) === k && S.truth.steady.some((g) => t >= g.from && t <= g.to && !/running|reaching|bearing|heading up|rounding/.test(g.note || ""))) hs.push(S.hike(t));
      sideTruth[k] = hs.length ? hs.reduce((a, b) => a + b, 0) / hs.length : null;
    }
    return {
      sideLines: s.lines.filter((l) => /starboard tack|less on/.test(l)), sideTruth, weakSide: s.summary.weakSide,
      speedLine: s.lines.find((l) => /^Speed/.test(l)) || "", tackSpeedLine: s.lines.find((l) => /Speed in tacks/.test(l)) || "",
      upTruth: upSpeeds.length ? upSpeeds.reduce((a, b) => a + b, 0) / upSpeeds.length : null,
      truth: { ...S.truth, tacks: S.truth.tacks.map((x) => ({ ...x, deck: S.crossTime(x.start, x.t), spd: spd(x) })), gybes: S.truth.gybes.map((x) => ({ ...x, deck: S.crossTime(x.start, x.t), spd: spd(x) })) }, stats: S.stats, tacks: D.tacks.tacks, rejected: D.rejectedTacks || [],
      events: s.events.filter((e) => e.kind !== "info" || /Gybe|gybe|^(Upwind|Downwind|Reaching)\./.test(e.text)), spoken: D.spoken, err, errors: D.errors,
      samples: smp.length, heelSamples: smp.filter((x) => x.heel != null).length,
      legs: window.__legs, windDir: { ...D.windDir }, windFrom: S.windFrom,
    };
  });
  await b.close(); server.kill();

  // ---- score ----
  const stat = (xs) => { if (!xs.length) return "no data"; const m = xs.reduce((a, b) => a + b, 0) / xs.length; const mae = xs.reduce((a, b) => a + Math.abs(b), 0) / xs.length; return `average error ${mae.toFixed(1)}°, bias ${m >= 0 ? "+" : ""}${m.toFixed(1)}° (${xs.length} readings)`; };
  const opts = ["NOISE", "PITCH", "CAMERA", "GPS", "WIND", "WEAK"].filter((k) => E["SIM_" + k]).map((k) => `${k.toLowerCase()} ${E["SIM_" + k]}`);
  console.log(`\n=== ${scenario} (seed ${seedArg}${opts.length ? ", " + opts.join(", ") : ""}) ${repo.includes("before") ? "BEFORE" : "NEW"} ===`);
  console.log(`AI calls ${R.stats.calls}, missed ${R.stats.missed}, out of view ${R.stats.outOfView}`);
  console.log(`Hiking angle: ${stat(R.err.hike)}`);
  console.log(`Boat heel:    ${stat(R.err.heel)}`);
  const all = [...R.truth.tacks.map((x) => ({ ...x, kind: "tack" })), ...R.truth.gybes.map((x) => ({ ...x, kind: "gybe" }))].sort((a, b) => a.t - b.t);
  const used = new Set();
  let found = 0;
  for (const x of all) {
    const k = R.tacks.find((k, i) => !used.has(i) && Math.abs(k.t - x.t) < 3);
    const truthRoll = x.kind === "tack" && (x.boost >= 8 || x.roll >= 10), truthFlat = x.flatten <= 1.5;
    if (!k) { console.log(`MISSED ${x.kind} at ${x.t.toFixed(1)} (cross ${x.cross}s)`); continue; }
    const kindOk = (k.gybe ? "gybe" : "tack") === x.kind;
    used.add(R.tacks.indexOf(k)); found++;
    console.log(`found  ${x.kind} at ${x.t.toFixed(1)} -> ${kindOk ? "" : "WRONG: "}called a ${k.gybe ? "gybe" : "tack"} at ${k.t}: cross ${k.cross.toFixed(1)}s (true ${x.deck.toFixed(1)}s deck to deck), ` +
      `roll ${k.goodRoll ? "good" : "weak"} (true ${x.kind === "gybe" ? "n/a" : truthRoll ? "good" : "weak"}${k.rollHeel != null ? `, measured ${Math.round(k.rollHeel)}° vs ${x.roll}°` : ""}), ` +
      `flatten ${k.goodFlatten ? "good" : "slow"} (true ${truthFlat ? "good" : "slow"}${k.flatTime != null ? `, ${k.flatTime.toFixed(1)}s` : ""}), clues ${k.clues.join("+")}`);
    const f = (v, d = 1) => (v == null ? "–" : v.toFixed(d));
    const hit = x.spd.trace.find(([tt, v]) => tt >= k.t && v >= 0.9 * x.spd.vB); x.spd.back = hit ? hit[0] - k.t : null;
    if (k.speedBefore != null || x.spd) console.log(`         speed ${f(k.speedBefore)} kn (true ${f(x.spd.vB)}), lost ${f(k.speedLoss)} kn (true ${f(x.spd.loss)}), ` +
      `back to speed in ${f(k.backIn)} s (true ${f(x.spd.back)})`);
  }
  const extra = R.tacks.filter((k, i) => !used.has(i));
  for (const k of extra) {
    const trap = R.truth.traps.find((g) => k.t >= g.from - 2 && k.t <= g.to + 2);
    console.log(`FALSE  tack at ${k.t}${trap ? ` (during: ${trap.kind})` : ""}, clues ${k.clues.join("+")}`);
  }
  // upwind or downwind: right on the steady stretches (from 12 s in: the app needs a few seconds of course)
  const legTruth = (t) => { const g = R.truth.steady.find((g) => t >= g.from && t <= g.to); return !g || /rounding|bearing|heading up/.test(g.note || "") ? null : /running/.test(g.note || "") ? "down" : /reaching/.test(g.note || "") ? "reach" : "up"; };
  const changes = R.truth.steady.filter((g, i, a) => i && legTruth(g.from + 0.1) !== legTruth(a[i - 1].from + 0.1)).map((g) => g.from);
  const judged = R.legs.filter(([t]) => t > 12 && legTruth(t) && !changes.some((c) => t >= c && t < c + 12));
  const wrongLeg = judged.filter(([t, leg]) => leg !== legTruth(t));
  const spans = []; for (const [t, leg] of wrongLeg) { const l = spans[spans.length - 1]; if (l && t - l.to < 1.5 && l.leg === leg) l.to = t; else spans.push({ from: t, to: t, leg, truth: legTruth(t) }); }
  console.log(`Upwind/downwind: right ${judged.length ? Math.round((100 * (judged.length - wrongLeg.length)) / judged.length) : "–"}% of the time` +
    (spans.length ? `; wrong: ${spans.map((x) => `${x.from.toFixed(0)}-${x.to.toFixed(0)}s said ${x.leg} (was ${x.truth})`).join(", ")}` : "") +
    `. Wind: ${R.windDir.from == null ? "unknown" : `${Math.round(R.windDir.from)}° (${R.windDir.src})`}, true ${R.windFrom}°`);
  if (R.speedLine) console.log(R.speedLine + (R.upTruth != null ? `   (true upwind ${R.upTruth.toFixed(1)} kn)` : ""));
  if (R.tackSpeedLine) console.log(R.tackSpeedLine.trim());
  const f0 = (v) => (v == null ? "–" : Math.round(v) + "°");
  console.log(`Each tack: ${R.sideLines.length ? R.sideLines.map((l) => l.trim()).join(" / ") : "not compared"}   (true hiking: starboard ${f0(R.sideTruth.starboard)}, port ${f0(R.sideTruth.port)})`);
  console.log(`Tacks/gybes: ${found}/${all.length} found, ${extra.length} false. Rejected: ${JSON.stringify(R.rejected)}`);
  console.log("Spoken:");
  for (const e of R.events) console.log(`  ${String(e.t).padStart(6)}  ${e.kind.padEnd(6)} ${e.text}`);
  if (R.errors.length || errs.length) console.log("ERRORS", JSON.stringify(R.errors), JSON.stringify(errs));
})().catch((e) => { console.log("FAIL", e); process.exit(1); });
