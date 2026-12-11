// Runs the real app on a simulated sailing session and scores it against the truth.
//   node sim/run.js <upwind|light|downwind|race> [seed] [app folder]      (SIM_NOISE=2 for twice the AI jitter)
const { chromium } = require("playwright");
const fs = require("fs"), { spawn } = require("child_process");
const SIM = __dirname;
const [scenario = "upwind", seedArg = "12345", repo = require("path").join(__dirname, "..")] = process.argv.slice(2);
const WIND = { upwind: "strong", light: "light", downwind: "strong", race: "strong" }[scenario];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const port = 9100 + Math.floor(Math.random() * 400);
  const server = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1"], { cwd: repo, stdio: "ignore" });
  await wait(800);
  const b = await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
  const ctx = await b.newContext({ permissions: ["camera", "accelerometer", "gyroscope"], viewport: { width: 844, height: 390 }, serviceWorkers: "block" });
  await ctx.addInitScript(([scenario, seed, wind, noise]) => {
    window.__SIM_SCENARIO = scenario; window.__SIM_SEED = seed; window.__SIM_NOISE = noise;
    if (!sessionStorage.getItem("simInit")) {
      sessionStorage.setItem("simInit", "1");
      for (const [k, v] of Object.entries({ "coach.mode": "boat", "coach.camera": "environment", "coach.wind": wind, "coach.talk": "normal", "coach.record": "0" })) localStorage.setItem(k, v);
    }
    // speech: "talks" for about 0.4 s a word, like a real phone
    let busyUntil = 0;
    Object.defineProperty(speechSynthesis, "speaking", { get: () => performance.now() < busyUntil, configurable: true });
    speechSynthesis.speak = (u) => { busyUntil = Math.max(performance.now(), busyUntil) + 400 * u.text.split(/\s+/).length; };
    speechSynthesis.cancel = () => { busyUntil = 0; };
  }, [scenario, Number(seedArg), WIND, Number(process.env.SIM_NOISE || 1)]);
  await ctx.addInitScript({ path: `${SIM}/sailor.js` });
  await ctx.route(/cdn\.jsdelivr\.net|storage\.googleapis\.com|open-meteo/, (r) => r.abort());
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[\d.]+\/vision_bundle\.mjs/, (r) =>
    r.fulfill({ status: 200, body: fs.readFileSync(`${SIM}/fake_bundle.mjs`), headers: { "content-type": "text/javascript", "access-control-allow-origin": "*" } }));
  const page = await ctx.newPage();
  const errs = []; page.on("pageerror", (e) => errs.push(String(e)));
  await page.goto(`http://localhost:${port}/`);
  await page.click("#startBtn");
  await page.waitForSelector("#coach:not([hidden])", { timeout: 30000 }).catch(async (e) => { console.log(await page.textContent("#status"), JSON.stringify(await page.evaluate(() => window.coachDebug.errors)), errs); throw e; });
  const end = await page.evaluate(() => window.__sim.truth.end);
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
    return {
      truth: { ...S.truth, tacks: S.truth.tacks.map((x) => ({ ...x, deck: S.crossTime(x.start, x.t) })), gybes: S.truth.gybes.map((x) => ({ ...x, deck: S.crossTime(x.start, x.t) })) }, stats: S.stats, tacks: D.tacks.tacks, rejected: D.rejectedTacks || [],
      events: s.events.filter((e) => e.kind !== "info" || /Gybe|gybe/.test(e.text)), spoken: D.spoken, err, errors: D.errors,
      samples: smp.length, heelSamples: smp.filter((x) => x.heel != null).length,
    };
  });
  await b.close(); server.kill();

  // ---- score ----
  const stat = (xs) => { if (!xs.length) return "no data"; const m = xs.reduce((a, b) => a + b, 0) / xs.length; const mae = xs.reduce((a, b) => a + Math.abs(b), 0) / xs.length; return `average error ${mae.toFixed(1)}°, bias ${m >= 0 ? "+" : ""}${m.toFixed(1)}° (${xs.length} readings)`; };
  console.log(`\n=== ${scenario} (seed ${seedArg}${process.env.SIM_NOISE ? `, noise x${process.env.SIM_NOISE}` : ""}) ${repo.includes("before") ? "BEFORE" : "NEW"} ===`);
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
  }
  const extra = R.tacks.filter((k, i) => !used.has(i));
  for (const k of extra) {
    const trap = R.truth.traps.find((g) => k.t >= g.from - 2 && k.t <= g.to + 2);
    console.log(`FALSE  tack at ${k.t}${trap ? ` (during: ${trap.kind})` : ""}, clues ${k.clues.join("+")}`);
  }
  console.log(`Tacks/gybes: ${found}/${all.length} found, ${extra.length} false. Rejected: ${JSON.stringify(R.rejected)}`);
  console.log("Spoken:");
  for (const e of R.events) console.log(`  ${String(e.t).padStart(6)}  ${e.kind.padEnd(6)} ${e.text}`);
  if (R.errors.length || errs.length) console.log("ERRORS", JSON.stringify(R.errors), JSON.stringify(errs));
})().catch((e) => { console.log("FAIL", e); process.exit(1); });
