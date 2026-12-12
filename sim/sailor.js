// Simulated ILCA sailor + boat, injected into the page before the app loads.
// The phone is on the boat (on the mast, looking back at the sailor). It gives the app:
//  - "AI" results (window.__simDetect, used by fake_bundle.mjs): 33 body points in the picture and in 3D,
//    with jitter, missed frames, and nothing found when the AI looks at the wrong part of the picture
//  - motion sensor events: the boat's tilt (heel) and turning (tacks), with noise and waves
// The truth is kept in window.__sim, to score what the app said.
(() => {
  const SCEN = window.__SIM_SCENARIO || "upwind";
  const NOISE = window.__SIM_NOISE || 1;           // x the AI's jitter and missed frames
  const PITCH = (window.__SIM_PITCH || 0) * Math.PI / 180;   // phone tilted down to look at the sailor (degrees)
  const FRONT = window.__SIM_CAMERA === "user";              // the screen side (selfie camera) faces the sailor
  const GPSMODE = window.__SIM_GPS || "on";                  // on; off; nospeed (the GPS gives only positions)
  const WEAK = window.__SIM_WEAK || "";                      // "port" or "starboard": hikes 10° less on that tack
  let seed = window.__SIM_SEED || 12345;
  const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = () => { let u = 0; while (!u) u = rnd(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd()); };
  const R = Math.PI / 180;
  const ss = (a) => (a <= 0 ? 0 : a >= 1 ? 1 : a * a * (3 - 2 * a));
  // ---- keyframes: s = where the hips are across the boat (+1 right deck edge in the picture, -1 left),
  //      h = true hiking angle (from vertical, + = leaning out), phi = boat tilt (+ = picture-right side down),
  //      head = boat heading (degrees), crouch = ducking under the boom, miss = share of frames the AI misses
  const KF = { s: [], h: [], phi: [], head: [], crouch: [], miss: [], v: [] };
  const key = (v, t, x) => { const k = KF[v]; if (k.length && t < k[k.length - 1][0]) k.splice(k.findIndex((e) => e[0] > t), 0, [t, x]); else k.push([t, x]); };
  function at(v, t) {
    const k = KF[v]; if (!k.length) return 0;
    if (t <= k[0][0]) return k[0][1];
    for (let i = 1; i < k.length; i++) if (t <= k[i][0]) { const [t0, a] = k[i - 1], [t1, b] = k[i]; return a + (b - a) * ss((t - t0) / ((t1 - t0) || 1)); }
    return k[k.length - 1][1];
  }
  function speed(t) {
    let v = at("v", t);
    for (const d of truth.drops) {
      if (t <= d.t0) continue;
      v *= t <= d.ta ? 1 - d.drop * ss((t - d.t0) / (d.ta - d.t0)) : 1 - d.drop * Math.exp(-(t - d.ta) / d.tau);
    }
    return v;
  }
  const waves = (t) => 1.2 * Math.sin((2 * Math.PI * t) / 3.3) + 0.6 * Math.sin((2 * Math.PI * t) / 1.7 + 1);
  const phiAt = (t) => at("phi", t) + waves(t);

  // ---- scenario builder ----
  let T = 0, side = 1, heading = 0, seat = 1;
  // where the wind blows from (degrees), to match the courses below: the tacks sail 0 and 270, so the wind is
  // from 315; downwind the gybes sail about 0 to 70, so it's from about 210. (run.js gives it to the app as the forecast.)
  const SIM_WIND_FROM = { upwind: 315, light: 315, race: 315, downwind: 210, trapezoid: 315 };
  const truth = { tacks: [], gybes: [], steady: [], traps: [], drops: [] };
  // which tack the boat is on at a heading: the wind from the right (clockwise from the bow) = starboard
  const tackOf = (hd) => ((((SIM_WIND_FROM[SCEN] - hd) % 360) + 540) % 360 - 180 > 0 ? "starboard" : "port");
  // boat speed (knots): the steady speed for each stretch, times what the tacks cost (drop, then speeding up again)
  const baseSpeed = (note = "") => (/running/.test(note) ? 6.5 : /reaching/.test(note) ? 6.2 : SCEN === "light" ? 3.0 : /rounding/.test(note) ? 5.5 : /not hiking/.test(note) ? 4.4 : 5.0);
  function hold(dur, { h, L, wob = 4, Lwob = 2.5, turn = 0, note } = {}) {
    const t0 = T;
    const weak = WEAK && h > 15 && tackOf(heading) === WEAK ? 10 : 0;          // SIM_WEAK: hikes less on one tack
    for (let t = T; t <= T + dur + 1e-9; t += 1.5) {
      const f = (t - t0) / dur;
      key("h", t, h - weak + wob * Math.sin(t * 0.9)); key("phi", t, -side * (L + Lwob * Math.sin(t * 0.5)));
      key("s", t, side * seat); key("crouch", t, 0); key("head", t, heading + turn * ss(f)); key("miss", t, 0.03);
      key("v", t, baseSpeed(note) + 0.15 * Math.sin(t * 0.37));
    }
    truth.steady.push({ from: t0 + 1.5, to: T + dur - 0.5, side, note });
    if (turn) truth.traps.push({ kind: "bear away", from: t0, to: T + dur });
    heading += turn; T += dur;
  }
  // a roll tack (or a gybe: no roll, sitting in, the sailor still crosses)
  function tack({ boost = 15, roll = 14, cross = 2, flatten = 1, h1 = 40, L1 = 4, turn = 90, miss = 0.3, gybe = false } = {}) {
    const h0 = at("h", T), tr = T, tc = T + (gybe ? 0.3 : 1.2), ta = tc + cross;
    if (!gybe) { key("h", tc, h0 + boost); key("phi", tc, side * roll); }     // roll: lean out, boat rolls towards you
    else key("phi", tc, at("phi", tr));
    // the phone looks back from the mast: the sailor on the picture's right is on the boat's port side.
    // In a tack the bow turns towards the sailor's side (here: heading goes down for s = +1); in a gybe, away.
    key("head", tr + (gybe ? 0 : 0.6), heading); key("head", ta - 0.2, heading + (gybe ? 1 : -1) * side * turn);
    key("s", tc, side * seat); key("s", ta, -side * seat);
    key("h", tc + 0.35, 5); key("crouch", tc, 0); key("crouch", (tc + ta) / 2, 1); key("crouch", ta, 0);
    key("miss", tc - 0.1, 0.03); key("miss", tc + 0.1, miss); key("miss", ta - 0.1, miss); key("miss", ta + 0.1, 0.03);
    key("h", ta, gybe ? 0 : 10);
    if (!gybe) key("phi", ta, side * roll * 0.7);                                // still tipped: the new leeward side is down
    side = -side;
    key("phi", ta + flatten, -side * L1); key("h", ta + flatten, h1);
    // speed: a good roll tack (rolled, quick across, flat straight away) loses less and gets going faster
    const good = !gybe && roll >= 10 && boost >= 8 && cross <= 2.5 && flatten <= 1.5;
    const drop = gybe ? 0.15 : good ? 0.35 : 0.5, tau = gybe ? 2.5 : flatten <= 1.5 && cross <= 3 ? 3.5 : 6.5;
    truth.drops.push({ t0: tr, ta, drop, tau });
    (gybe ? truth.gybes : truth.tacks).push({ t: ta, start: tc, t0: tr, cross, roll, boost, flatten, turn, drop, tau });
    heading = at("head", ta); T = ta + flatten;
  }
  // light wind: move across the boat and back without tacking (must NOT count as a tack)
  function shuffle(dur = 6) {
    const t0 = T;
    key("s", T, side * seat); key("s", T + 1.5, -side * 0.8); key("s", T + dur - 1.5, -side * 0.8); key("s", T + dur, side * seat);
    key("h", T, at("h", T)); key("h", T + dur, at("h", T));
    truth.traps.push({ kind: "moved across, no tack", from: t0, to: T + dur + 2 });
    T += dur;
  }

  if (SCEN === "upwind") {
    // strong wind upwind: hiking, 6 tacks of different quality, a bear-away and a move across the boat
    key("h", 0, 3); key("phi", 0, 0); key("s", 0, 1); key("head", 0, 0); key("crouch", 0, 0); key("miss", 0, 0.03);
    T = 5; key("h", 5, 5); key("phi", 5, 0);
    hold(22, { h: 42, L: 4, note: "hiking" });
    tack({ boost: 16, roll: 14, cross: 2.0, flatten: 1.0 });                  // great roll tack
    hold(20, { h: 40, L: 4, note: "hiking" });
    tack({ boost: 0, roll: 2, cross: 3.0, flatten: 3.0 });                    // no roll, slow to flatten
    hold(10, { h: 41, L: 4, note: "hiking" });
    hold(12, { h: 24, L: 12, note: "not hiking enough, boat heeling" });       // should hear "hike harder"
    hold(6, { h: 42, L: 4, note: "hiking" });
    tack({ boost: 8, roll: 9, cross: 5.5, flatten: 1.5 });                    // slow crossing
    hold(18, { h: 44, L: 3, note: "hiking" });
    tack({ boost: 16, roll: 15, cross: 2.2, flatten: 1.2, miss: 0.8 });       // AI loses you while you duck under the boom
    hold(8, { h: 40, L: 4, note: "hiking" });
    hold(10, { h: 40, L: 4, turn: 60, note: "bearing away" });                // slow turn: not a tack
    hold(8, { h: 40, L: 4, turn: -60, note: "heading up" });                  // ...and back up to close-hauled
    tack({ boost: 14, roll: 13, cross: 2.4, flatten: 1.1 });
    hold(18, { h: 41, L: 4, note: "hiking" });
    tack({ boost: 15, roll: 12, cross: 1.8, flatten: 0.9 });
    hold(14, { h: 42, L: 4, note: "hiking" });
  } else if (SCEN === "light") {
    // light wind: sitting in, small heel to leeward, a move across the boat, two slow tacks
    seat = 0.75;
    key("h", 0, 0); key("phi", 0, 0); key("s", 0, seat); key("head", 0, 0); key("crouch", 0, 0); key("miss", 0, 0.03);
    T = 5;
    hold(20, { h: -5, L: 6, wob: 2, Lwob: 1.5, note: "sitting in" });
    shuffle(7);
    hold(15, { h: -5, L: 6, wob: 2, Lwob: 1.5, note: "sitting in" });
    tack({ boost: 4, roll: 5, cross: 3, flatten: 2, h1: -5, L1: 6, miss: 0.3 });
    hold(20, { h: -5, L: 6, wob: 2, Lwob: 1.5, note: "sitting in" });
    shuffle(8);
    hold(15, { h: -5, L: 6, wob: 2, Lwob: 1.5, note: "sitting in" });
    tack({ boost: 4, roll: 5, cross: 3, flatten: 2, h1: -5, L1: 6, miss: 0.3 });
    hold(15, { h: -5, L: 6, wob: 2, Lwob: 1.5, note: "sitting in" });
  } else if (SCEN === "race") {
    // upwind with 2 tacks, round the mark (a fast bear-away), downwind with 2 gybes, round again, 1 tack
    key("h", 0, 3); key("phi", 0, 0); key("s", 0, 1); key("head", 0, 0); key("crouch", 0, 0); key("miss", 0, 0.03);
    T = 5; key("h", 5, 5); key("phi", 5, 0);
    hold(18, { h: 42, L: 4, note: "hiking" });
    tack({ boost: 15, roll: 13, cross: 2.2, flatten: 1.0 });
    hold(16, { h: 41, L: 4, note: "hiking" });
    tack({ boost: 15, roll: 14, cross: 2.0, flatten: 1.1 });
    hold(10, { h: 42, L: 4, note: "hiking" });
    hold(7, { h: 10, L: 0, wob: 2, turn: 110 * side, note: "rounding the top mark" });   // bear away: no crossing
    seat = 0.7;
    hold(16, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
    tack({ gybe: true, cross: 2.0, flatten: 1, h1: 2, L1: 0, turn: 75 });
    hold(16, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
    tack({ gybe: true, cross: 1.8, flatten: 1, h1: 2, L1: 0, turn: 80 });
    hold(10, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
    seat = 1;
    hold(7, { h: 30, L: 6, wob: 2, turn: -110 * side, note: "rounding the bottom mark" });  // head up
    hold(14, { h: 42, L: 4, note: "hiking" });
    tack({ boost: 15, roll: 13, cross: 2.3, flatten: 1.0 });
    hold(14, { h: 42, L: 4, note: "hiking" });
  } else if (SCEN === "trapezoid") {
    // upwind with 2 tacks, bear away onto a reach (hiking), bear away again at the wing mark, run with a gybe
    key("h", 0, 3); key("phi", 0, 0); key("s", 0, 1); key("head", 0, 0); key("crouch", 0, 0); key("miss", 0, 0.03);
    T = 5; key("h", 5, 5); key("phi", 5, 0);
    hold(18, { h: 42, L: 4, note: "hiking" });
    tack({ boost: 15, roll: 13, cross: 2.2, flatten: 1.0 });
    hold(16, { h: 41, L: 4, note: "hiking" });
    tack({ boost: 15, roll: 14, cross: 2.0, flatten: 1.1 });
    hold(10, { h: 42, L: 4, note: "hiking" });
    hold(6, { h: 30, L: 4, wob: 2, turn: 60 * side, note: "rounding the top mark" });   // onto a reach, about 105° off the wind
    hold(24, { h: 38, L: 5, note: "reaching" });
    hold(6, { h: 10, L: 0, wob: 2, turn: 50 * side, note: "rounding the wing mark" });
    seat = 0.7;
    hold(16, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
    tack({ gybe: true, cross: 2.0, flatten: 1, h1: 2, L1: 0, turn: 75 });
    hold(16, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
  } else if (SCEN === "downwind") {
    // downwind in a breeze: sitting in, the boat rolling, three gybes
    seat = 0.7;
    key("h", 0, 0); key("phi", 0, 0); key("s", 0, seat); key("head", 0, 0); key("crouch", 0, 0); key("miss", 0, 0.03);
    T = 5;
    hold(20, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
    tack({ gybe: true, cross: 1.8, flatten: 1, h1: 2, L1: 0, turn: 70 });
    hold(20, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
    tack({ gybe: true, cross: 2.2, flatten: 1, h1: 2, L1: 0, turn: 80 });
    hold(20, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
    tack({ gybe: true, cross: 2.0, flatten: 1, h1: 2, L1: 0, turn: 75 });
    hold(15, { h: 2, L: 0, wob: 3, Lwob: 5, note: "running" });
  }
  truth.end = T;

  // ---- the body: 33 points in the phone's 3D frame (x right, y down, z away from the phone; metres) ----
  const add = (...v) => v.reduce((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]);
  const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const nrm = (a) => mul(a, 1 / (Math.hypot(...a) || 1));
  const crs = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  function body(t) {
    const s = at("s", t), h = at("h", t), phi = phiAt(t), cr = at("crouch", t);
    const sg = s >= 0 ? 1 : -1, inb = Math.min(1, Math.abs(s) / 0.6);
    const up = [-Math.sin(phi * R), -Math.cos(phi * R), 0];                   // true up, seen by the phone
    const thigh = nrm(add(mul([sg, 0, 0], -0.85 * inb), [0, 0, -(0.35 + 0.6 * (1 - inb))], [0, -0.1, 0]));   // on the deck, under the strap
    // you lean back in line with your legs: "out" = level, the opposite way to your thighs
    const back = mul(thigh, -1), out = nrm(add(back, mul(up, -dot(back, up))));
    let Tv = nrm(add(mul(up, Math.cos(h * R)), mul(out, Math.sin(h * R)), [0, 0, -0.7 * cr]));
    let F = add(mul([sg, 0, 0], -0.85 * inb), [0, 0, -0.6]);
    F = nrm(add(F, mul(Tv, -dot(F, Tv))));
    const Lf = nrm(crs(Tv, F));                                              // your left
    const H = [0.62 * s, 0.45 + 2.0 * Math.tan(PITCH) + 0.05 * cr, 2.0];
    const S = add(H, mul(Tv, 0.5)), C = add(S, mul(Tv, 0.2));
    const P = new Array(33);
    P[11] = add(S, mul(Lf, 0.19)); P[12] = add(S, mul(Lf, -0.19));
    P[0] = add(C, mul(F, 0.1));
    P[2] = add(C, mul(F, 0.08), mul(Lf, 0.035), mul(Tv, 0.03)); P[1] = add(P[2], mul(Lf, -0.01)); P[3] = add(P[2], mul(Lf, 0.01));
    P[5] = add(C, mul(F, 0.08), mul(Lf, -0.035), mul(Tv, 0.03)); P[4] = add(P[5], mul(Lf, 0.01)); P[6] = add(P[5], mul(Lf, -0.01));
    P[7] = add(C, mul(Lf, 0.075), mul(F, -0.01)); P[8] = add(C, mul(Lf, -0.075), mul(F, -0.01));
    P[9] = add(C, mul(F, 0.09), mul(Lf, 0.025), mul(Tv, -0.05)); P[10] = add(C, mul(F, 0.09), mul(Lf, -0.025), mul(Tv, -0.05));
    for (const [sh, el, wr, sd] of [[11, 13, 15, 1], [12, 14, 16, -1]]) {
      P[el] = add(P[sh], mul(nrm(add(mul(Tv, -0.6), mul(F, 0.6), mul(Lf, 0.2 * sd))), 0.27));
      P[wr] = add(P[el], mul(nrm(add(mul(F, 0.8), mul(Tv, 0.4))), 0.25));
    }
    for (const [wr, a, b, c] of [[15, 17, 19, 21], [16, 18, 20, 22]]) { P[a] = add(P[wr], mul(F, 0.06)); P[b] = add(P[wr], mul(F, 0.08)); P[c] = add(P[wr], mul(Tv, 0.04)); }
    P[23] = add(H, mul(Lf, 0.14)); P[24] = add(H, mul(Lf, -0.14));
    const shin = nrm(add(mul(thigh, 0.7), [0, 0.7, 0]));
    for (const [hp, kn, an, he, ft] of [[23, 25, 27, 29, 31], [24, 26, 28, 30, 32]]) {
      P[kn] = add(P[hp], mul(thigh, 0.44)); P[an] = add(P[kn], mul(shin, 0.42));
      P[he] = add(P[an], [0, 0.03, 0.05]); P[ft] = add(P[an], mul(nrm(add(thigh, [0, 0, -1])), 0.15));
    }
    // the boat's frame -> the phone's (tilted down by PITCH): x right, y down, z away from the phone
    const cp = Math.cos(PITCH), sp = Math.sin(PITCH);
    return P.map((p) => [p[0], p[1] * cp - p[2] * sp, p[1] * sp + p[2] * cp]);
  }

  const FX = 0.5 / Math.tan(50 * R);                                         // 100° wide camera
  const D = () => window.coachDebug;
  const simT = (ts) => (D() && D().startTime ? ((ts ?? performance.now()) - D().startTime) / 1000 : -1);
  const stats = { calls: 0, missed: 0, outOfView: 0 };
  window.__simDetect = (ts) => {
    const t = simT(ts); stats.calls++;
    if (t < 0 || t > truth.end + 5) return null;
    if (rnd() < Math.min(0.95, at("miss", t) * NOISE)) { stats.missed++; return null; }
    const v = document.querySelector("#video"), W = v.videoWidth || 1280, Hh = v.videoHeight || 720, FY = (FX * W) / Hh;
    const P = body(t), hip = mul(add(P[23], P[24]), 0.5);
    const view = (D() && D().aiView) || { x0: 0, y0: 0, w: W, h: Hh };
    let inside = 0;
    const lm = P.map((p) => {
      const x = (0.5 + (FX * p[0]) / p[2]) * W + gauss() * 0.003 * NOISE * W, y = (0.5 + (FY * p[1]) / p[2]) * Hh + gauss() * 0.003 * NOISE * Hh;
      const cx = (x - view.x0) / view.w, cy = (y - view.y0) / view.h;
      if (cx >= 0 && cx <= 1 && cy >= 0 && cy <= 1) inside++;
      return { x: cx, y: cy, z: 0, visibility: 0.9 + 0.09 * rnd() };
    });
    if (inside < 26) { stats.outOfView++; return null; }                     // the AI is looking somewhere else
    const w3 = P.map((p) => { const q = add(p, mul(hip, -1)); return { x: q[0] + gauss() * 0.02 * NOISE, y: q[1] + gauss() * 0.02 * NOISE, z: q[2] + gauss() * 0.03 * NOISE, visibility: 0.95 }; });
    return { lm, w3 };
  };
  // the motion sensor: 60 times a second
  setInterval(() => {
    const t = simT();
    const phi = (t < 0 ? 0 : phiAt(t)) + gauss() * 0.3;
    const yaw = t < 0 ? 0 : (at("head", t + 0.05) - at("head", t - 0.05)) / 0.1 + gauss() * 1.5;
    // "down" in the picture's frame, then in the phone's own axes (x right, y up, z out of the screen; the same
    // "down" sign as iPhones give). The selfie camera looks out of the screen, so its picture is the other way round.
    const dc = [Math.sin(phi * R), Math.cos(phi * R) * Math.cos(PITCH), Math.cos(phi * R) * Math.sin(PITCH)];
    const dd = FRONT ? [-dc[0], -dc[1], dc[2]] : [dc[0], -dc[1], -dc[2]];
    try {
      window.dispatchEvent(new DeviceMotionEvent("devicemotion", {
        accelerationIncludingGravity: { x: 9.81 * dd[0], y: 9.81 * dd[1], z: 9.81 * dd[2] },
        rotationRate: { alpha: yaw * dd[2], beta: yaw * dd[0], gamma: yaw * dd[1] }, interval: 16,
      }));
    } catch {}
  }, 16);

  // the GPS: a fix every second, with the speed (m/s, a little behind and noisy, like a phone's) and the course
  if (GPSMODE !== "off" && navigator.geolocation) {
    let lat = 24.47, lon = 54.32, lastT = null, wid = 0, perr = [0, 0];
    const watches = new Map();
    const fix = () => {
      const t = Math.max(0, simT()), dt = lastT == null ? 0 : t - lastT; lastT = t;
      const v = speed(t) / 1.943844, hd = at("head", t);
      lat += (v * dt * Math.cos(hd * R)) / 111320; lon += (v * dt * Math.sin(hd * R)) / (111320 * Math.cos(lat * R));
      perr = perr.map((e) => e * 0.95 + gauss() * 0.12 * NOISE);              // GPS position error drifts slowly
      const gv = Math.max(0, speed(Math.max(0, t - 0.5)) / 1.943844 + gauss() * 0.06 * NOISE);
      return { timestamp: Date.now(), coords: { latitude: lat + perr[0] / 111320, longitude: lon + perr[1] / (111320 * Math.cos(lat * R)),
        accuracy: 4, altitude: null, altitudeAccuracy: null, speed: GPSMODE === "nospeed" ? null : gv,
        heading: GPSMODE === "nospeed" ? null : (((hd + gauss() * 2 * NOISE) % 360) + 360) % 360 } };
    };
    navigator.geolocation.watchPosition = (ok) => { const id = ++wid; watches.set(id, setInterval(() => ok(fix()), 1000)); return id; };
    navigator.geolocation.clearWatch = (id) => { clearInterval(watches.get(id)); watches.delete(id); };
    navigator.geolocation.getCurrentPosition = (ok) => setTimeout(() => ok(fix()), 50);
  }

  // truth for scoring: true hiking angle, and the boat's heel away from the sailor
  window.__sim = {
    truth, stats, scenario: SCEN, windFrom: SIM_WIND_FROM[SCEN],
    hike: (t) => at("h", t),
    heel: (t) => { const s = at("s", t); return -phiAt(t) * (s >= 0 ? 1 : -1); },
    side: (t) => Math.sign(at("s", t)),
    tack: (t) => tackOf(at("head", t)),
    s: (t) => at("s", t),
    speed,
    // deck to deck: from 12% to 88% of the way across (the same as the app measures)
    crossTime: (a, b) => { const s0 = at("s", a), s1 = at("s", b); let t12 = null, t88 = null;
      for (let t = a; t <= b; t += 0.01) { const f = (at("s", t) - s0) / (s1 - s0); if (t12 == null && f >= 0.12) t12 = t; if (t88 == null && f >= 0.88) t88 = t; }
      return t12 != null && t88 != null ? t88 - t12 : null; },
  };
})();
