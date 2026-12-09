import { test, assert, near, run } from './harness.mjs';
import { PentaSolver, solveDense } from '../src/core/linalg.js';
import { buildGeometry, parseProfileCSV, profileToCSV, tipPoolBody, rowOfS } from '../src/core/geometry.js';
import { getPreset } from '../src/core/presets.js';
import { makeContext } from '../src/core/processes.js';
import { FilmSolver } from '../src/core/film.js';
import { coatingMesh, meshVolume, heldBody } from '../src/core/drawn.js';
import { diffSpecs, resampleField, diffStats } from '../src/core/compare.js';
import { fitParameter } from '../src/core/calibrate.js';
import { OPT_LEVERS, applyLevers, readLevers, leverToUnit, leverFromUnit, scoreTwoCoat, compassSearch, nelderMeadBox, twoCoatStageRoles, robustPerturbations, robustCornerSettings, robustScore, ROBUST_CORNERS } from '../src/core/optimize.js';
import { fieldZoneStats } from '../src/core/metrics.js';
import { COATINGS, SUBSTRATES, contactAngleOWRK } from '../src/core/materials.js';
import { viscosity, levelingRate, jeffreysDrainage, drainageEdgeLength, dipFilmOuter, brethertonFilm, capillaryLength, dipSpeedAt, dipWithdrawTable, dipPositionAt } from '../src/core/physics.js';

function rnd(seed) { let s = seed; return () => ((s = (s * 16807) % 2147483647) / 2147483647); }

test('pentadiagonal solver matches dense LU', () => {
  const n = 12, r = rnd(3);
  const a = [], b = [], c = [], d = [], e = [], rhs = [];
  for (let i = 0; i < n; i++) { a.push(r() - 0.5); b.push(r() - 0.5); c.push(4 + r()); d.push(r() - 0.5); e.push(r() - 0.5); rhs.push(r()); }
  for (const cyclic of [false, true]) {
    const M = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 0; i < n; i++) {
      const put = (o, v) => { let j = i + o; if (cyclic) j = (j + n) % n; if (j >= 0 && j < n) M[i][j] += v; };
      put(-2, a[i]); put(-1, b[i]); put(0, c[i]); put(1, d[i]); put(2, e[i]);
    }
    const ref = solveDense(M, rhs);
    const ps = new PentaSolver(n);
    const x = Float64Array.from(rhs);
    const A = Float64Array.from(a), B = Float64Array.from(b), C = Float64Array.from(c), D = Float64Array.from(d), E = Float64Array.from(e);
    if (cyclic) ps.solveCyclic(A, B, C, D, E, x); else ps.solve(A, B, C, D, E, x);
    for (let i = 0; i < n; i++) assert(Math.abs(x[i] - ref[i]) < 1e-10, `mismatch at ${i} (cyclic=${cyclic})`);
  }
});

test('Owens–Wendt contact angles are physically ordered', () => {
  const w = COATINGS.water;
  const thPTFE = contactAngleOWRK(SUBSTRATES.ptfe, w) * 180 / Math.PI;
  const thPP = contactAngleOWRK(SUBSTRATES.pp, w) * 180 / Math.PI;
  const thGlass = contactAngleOWRK(SUBSTRATES.glass, w) * 180 / Math.PI;
  assert(thPTFE > 100 && thPTFE < 125, 'water on PTFE ~110°, got ' + thPTFE);
  assert(thPP > 90 && thPP < 110, 'water on PP ~100°, got ' + thPP);
  assert(thGlass < 40, 'water on glass < 40°, got ' + thGlass);
  return `water: PTFE ${thPTFE.toFixed(0)}°, PP ${thPP.toFixed(0)}°, glass ${thGlass.toFixed(0)}°`;
});

function couponSolver(opts) {
  const spec = { geometry: { type: 'coupon', length: opts.L, width: opts.W }, grid: { ns: opts.ns, nphi: opts.nphi || 6 } };
  const geo = buildGeometry(spec);
  const coat = { ...COATINGS.silicone_oil_1000, mu0: opts.mu || 1, evap0: 0, cure: { model: 'none' } };
  const fs = new FilmSolver(geo, coat, { drip: false, precursor: opts.hp || 1e-8 });
  fs.setContactAngle(1e-3);
  return { geo, fs };
}

test('capillary levelling decay rate matches linear theory', () => {
  const L = 4, ns = 64; // mm
  const { geo, fs } = couponSolver({ L, W: 1, ns });
  fs.setGravity([0, 0, 0]);
  const h0 = 50e-6, eps = 0.02 * h0, k = Math.PI / (L * 1e-3);
  for (let i = 0; i < geo.Ni; i++) for (let j = 0; j < geo.Nj; j++) {
    const kk = i * geo.Nj + j; fs.h[kk] = h0 + eps * Math.cos(k * geo.s[i]); fs.m[kk] = fs.h[kk];
  }
  const rate = levelingRate(fs.gamma, fs.coat.mu0, h0, k);
  const tEnd = 1 / rate;
  fs.dt = tEnd / 200;
  fs.advance(tEnd, null, { dtMax: tEnd / 100 });
  const amp = (fs.h[0] - fs.h[(geo.Ni - 1) * geo.Nj]) / 2;
  const amp0 = eps * (Math.cos(k * geo.s[0]) - Math.cos(k * geo.s[geo.Ni - 1])) / 2;
  // discrete wavenumber correction for 2nd-order FV laplacian (k^4 -> (2 sin(k dx/2)/dx)^4)
  const dx = geo.ds;
  const kd = 2 * Math.sin(k * dx / 2) / dx;
  const expected = Math.exp(-rate * Math.pow(kd / k, 4) * tEnd);
  near(amp / amp0, expected, 0.03, 'amplitude ratio');
  return `decay ${ (amp / amp0).toFixed(4) } vs theory ${expected.toFixed(4)}`;
});

test('mass is conserved without sources or evaporation', () => {
  const { geo, fs } = couponSolver({ L: 10, W: 4, ns: 50, nphi: 12 });
  fs.setGravity([3, -2, 8]);
  for (let k = 0; k < geo.N; k++) { const i = Math.floor(k / geo.Nj); fs.h[k] = 20e-6 * (1 + 0.5 * Math.sin(i / 5)); fs.m[k] = fs.h[k]; }
  const v0 = fs.volume();
  fs.dt = 1e-3;
  fs.advance(20, null, { dtMax: 1 });
  near(fs.volume(), v0, 1e-9, 'film volume');
  return `${fs.stats.steps} steps`;
});

test('vertical gravity drainage approaches the Jeffreys solution', () => {
  const L = 20; // mm
  const { geo, fs } = couponSolver({ L, W: 1, ns: 100, mu: 0.5, nphi: 5 });
  fs.setGravity([0, 0, 9.81]); // s increases downward
  for (let k = 0; k < geo.N; k++) { fs.h[k] = 200e-6; fs.m[k] = fs.h[k]; }
  const t = 200;
  fs.dt = 1e-3;
  fs.advance(t, null, { dtMax: 2 });
  // compare in the upper-middle region (away from the top edge and bottom bead)
  let errMax = 0; const out = [];
  for (const smm of [5, 8, 12]) {
    const i = Math.round(smm / L * geo.Ni - 0.5);
    const hs = fs.h[i * geo.Nj + 2];
    const hj = jeffreysDrainage(0.5, fs.rho, geo.s[i], t);
    errMax = Math.max(errMax, Math.abs(hs - hj) / hj);
    out.push(`${smm}mm: ${(hs * 1e6).toFixed(1)}/${(hj * 1e6).toFixed(1)}µm`);
  }
  assert(errMax < 0.06, 'Jeffreys mismatch ' + (errMax * 100).toFixed(1) + '% ' + out.join(' '));
  return out.join(', ') + ` (${fs.stats.steps} steps, ${fs.stats.rejected} rejected)`;
});

test('a uniform film draining below a dry upper edge thins only over the analytic edge zone x_e = h0² ρ g t / μ', () => {
  // the proximal-opening zone of a withdrawn vertical bore: Jeffreys above x_e, untouched h0 below
  const L = 30; // mm
  const mu = 0.5, h0 = 50e-6, t = 150;
  const { geo, fs } = couponSolver({ L, W: 1, ns: 150, mu, nphi: 5 });
  fs.setGravity([0, 0, 9.81]);
  for (let k = 0; k < geo.N; k++) { fs.h[k] = h0; fs.m[k] = h0; }
  fs.dt = 1e-3;
  fs.advance(t, null, { dtMax: 2 });
  const xe = drainageEdgeLength(h0, mu, fs.rho, t, 9.81);
  const at = (x) => fs.h[Math.round(x / (L * 1e-3) * geo.Ni - 0.5) * geo.Nj + 2];
  const out = [];
  let errMax = 0;
  for (const f of [0.3, 0.6]) { const x = f * xe, hj = jeffreysDrainage(mu, fs.rho, x, t, 9.81); errMax = Math.max(errMax, Math.abs(at(x) - hj) / hj); out.push(`${(x * 1e3).toFixed(1)} mm: ${(at(x) * 1e6).toFixed(1)}/${(hj * 1e6).toFixed(1)} µm`); }
  for (const f of [1.3, 1.8]) { const x = f * xe; errMax = Math.max(errMax, Math.abs(at(x) - h0) / h0); out.push(`${(x * 1e3).toFixed(1)} mm: ${(at(x) * 1e6).toFixed(1)}/${(h0 * 1e6).toFixed(1)} µm`); }
  assert(xe > 3e-3 && xe < 15e-3, 'edge zone in the coupon ' + xe);
  assert(errMax < 0.07, 'edge zone mismatch ' + (errMax * 100).toFixed(1) + '% ' + out.join(' '));
  return `x_e = ${(xe * 1e3).toFixed(1)} mm; ` + out.join(', ');
});

test('zone statistics find the proximal edge zone, its share of the variance and the CoV beyond it', () => {
  const spec = { geometry: { type: 'catheter', length: 30, od: 3, id: 2 }, surface: 'inner', grid: { ns: 60, nphi: 16 } };
  const geo = buildGeometry(spec);
  // 0.5 µm over the first 4 mm of the zone (from 2 mm), then 1 µm with ±10% around the bore
  const f = new Float64Array(geo.N);
  for (let i = 0; i < geo.Ni; i++) for (let j = 0; j < geo.Nj; j++) f[i * geo.Nj + j] = geo.s[i] * 1e3 < 6 ? 0.5 : 1 + 0.1 * Math.cos((2 * Math.PI * j) / geo.Nj);
  const z = fieldZoneStats(geo, [2, 28], f);
  near(z.edgeMm, 4, 1e-9, 'edge length');
  near(z.interiorMean, 1, 1e-9, 'interior mean');
  near(z.interiorCov, 0.1 / Math.SQRT2, 1e-9, 'interior CoV');
  const fe = 4 / 26, mean = fe * 0.5 + (1 - fe), varTot = fe * (0.5 - mean) ** 2 + (1 - fe) * ((1 - mean) ** 2 + 0.005);
  near(z.edgeVarShare, (fe * (0.5 - mean) ** 2) / varTot, 1e-9, 'edge share of the variance');
  // no edge: a flat field
  const z2 = fieldZoneStats(geo, [2, 28], new Float64Array(geo.N).fill(1));
  assert(z2.edgeMm === 0 && z2.edgeVarShare === 0, 'no edge on a flat field');
  return `edge ${z.edgeMm.toFixed(1)} mm, ${(z.edgeVarShare * 100).toFixed(0)}% of the variance, CoV ${(z.cov * 100).toFixed(1)}% → ${(z.interiorCov * 100).toFixed(2)}% beyond it`;
});

test('dip-coating and Bretherton laws reproduce known limits', () => {
  const mu = 0.05, gamma = 0.03, rho = 1000, U = 1e-3;
  const lc = capillaryLength(gamma, rho);
  const Ca = mu * U / gamma;
  near(dipFilmOuter(mu, U, gamma, rho, Infinity), 0.94 * lc * Math.pow(Ca, 2 / 3), 1e-9, 'LLD plate');
  const hf = dipFilmOuter(mu, U, gamma, rho, 50e-6);
  near(hf, 1.34 * 50e-6 * Math.pow(Ca, 2 / 3), 0.05, 'thin fibre limit');
  const R = 1e-3, Cb = 1e-4;
  near(brethertonFilm(R, Cb * gamma, 1, gamma), 1.34 * R * Math.pow(Cb, 2 / 3), 0.02, 'Bretherton small Ca');
});

test('dip withdrawal profiles: ramp and step timing match closed forms', () => {
  const D = 0.02; // 20 mm
  // linear ramp in distance: v(x) = v0 + (v1 − v0) x/D → T = D ln(v1/v0)/(v1 − v0)
  const ramp = { mode: 'ramp', speed: 3, speedEnd: 0.5 };
  const tabR = dipWithdrawTable(ramp, D);
  const Tr = (D * 1e3) * Math.log(0.5 / 3) / (0.5 - 3);
  near(tabR.T, Tr, 1e-4, 'ramp withdrawal time');
  // position after half the time is where ∫dx/v = T/2: x = D (v0/(v1−v0)) (exp((v1−v0)T/(2D))−1)
  const xHalf = (3 / (0.5 - 3)) * (Math.exp(((0.5 - 3) * (Tr / 2)) / (D * 1e3)) - 1) * D;
  near(dipPositionAt(tabR, Tr / 2), xHalf, 1e-3, 'ramp position at T/2');
  // three steps: 2 mm/s to 40%, 1 mm/s to 75%, 0.5 mm/s to the end
  const steps = { mode: 'steps', speed: 2, speed2: 1, speedEnd: 0.5, switch1Pct: 40, switch2Pct: 75 };
  const Ts = 20 * (0.4 / 2 + 0.35 / 1 + 0.25 / 0.5);
  near(dipWithdrawTable(steps, D).T, Ts, 2e-3, 'multi-step withdrawal time');
  assert(dipSpeedAt(steps, 0.1) === 2 && dipSpeedAt(steps, 0.5) === 1 && dipSpeedAt(steps, 0.9) === 0.5, 'step speeds');
  near(dipWithdrawTable({ speed: 2 }, D).T, 10, 1e-9, 'constant speed');
  return `ramp T = ${tabR.T.toFixed(3)} s (exact ${Tr.toFixed(3)}), steps T = ${dipWithdrawTable(steps, D).T.toFixed(3)} s (exact ${Ts.toFixed(3)})`;
});

test('cylinder outer film shows Rayleigh–Plateau beading (thin fibre)', () => {
  const spec = { geometry: { type: 'catheter', length: 6, od: 0.2, id: 0.1 }, surface: 'outer', grid: { ns: 60, nphi: 8 } };
  const geo = buildGeometry(spec);
  const coat = { ...COATINGS.silicone_oil_350, evap0: 0 };
  const fs = new FilmSolver(geo, coat, { drip: false, precursor: 1e-7 });
  fs.setContactAngle(0.05); fs.setGravity([0, 0, 0]);
  for (let k = 0; k < geo.N; k++) { const i = Math.floor(k / geo.Nj); fs.h[k] = 15e-6 * (1 + 0.01 * Math.sin(i * 0.7)); fs.m[k] = fs.h[k]; }
  fs.dt = 1e-4;
  fs.advance(60, null, { dtMax: 1 });
  let mx = 0, mn = 1;
  for (let k = 0; k < geo.N; k++) { mx = Math.max(mx, fs.h[k]); mn = Math.min(mn, fs.h[k]); }
  assert(mx / mn > 2, 'expected beads to grow, max/min=' + (mx / mn).toFixed(2));
  return `max/min thickness ${(mx / mn).toFixed(1)}`;
});

test('CSV profile import: headers, units, delimiters and a frustum bore volume', () => {
  // Diameters in µm with a header, measured from the tip (descending), semicolon + decimal comma
  const eu = 'Position (mm);Diameter (µm)\n30;1600\n20,0;1600\n10;4000\n0;4000\n';
  const a = parseProfileCSV(eu);
  assert(a.points.length === 4 && a.kind === 'full', 'four full-size points');
  near(a.points[0][1], 2.0, 1e-9, 'r at s=0 (µm diameter → mm radius)');
  near(a.points[3][2], 0.8, 1e-9, 'r at tip');
  // No header: s, half-width, half-height in mm (same as the text box); comments, blanks, tabs
  const b = parseProfileCSV('# bore\n5\t2.8\t2.0\n\n17\t1.05\t0.85\n27\t0.85\t0.68\n');
  near(b.points[0][0], 0, 1e-12, 'shifted to s=0'); near(b.length, 22, 1e-12, 'length');
  assert(b.notes.some((n) => /Shifted/.test(n)), 'shift noted');
  // Header synonyms: width/height in inches → halved and scaled
  const c = parseProfileCSV('z_in, width_in, height_in\n0, 0.2, 0.1\n1, 0.1, 0.05\n');
  near(c.points[1][0], 25.4, 1e-9, 'inch position'); near(c.points[0][1], 2.54, 1e-9, 'half width'); near(c.points[0][2], 1.27, 1e-9, 'half height');
  // radius column; flip
  const d = parseProfileCSV('s,r\n0,0.5\n10,1.5\n', { flip: true });
  near(d.points[0][1], 1.5, 1e-12, 'flipped: wide end first');
  // Round trip
  const e = parseProfileCSV(profileToCSV(b.points));
  assert(JSON.stringify(e.points) === JSON.stringify(b.points), 'round trip');
  // Errors
  let threw = 0;
  for (const bad of ['', 's,d\n0,1\n', 's,d\n0,1\n5,-1\n', 's (m),d (m)\n0,0.002\n0.3,0.002\n10,0.002\n']) { try { parseProfileCSV(bad); } catch { threw++; } }
  assert(threw === 4, 'invalid profiles rejected, got ' + threw);
  // Frustum: lumen volume from the built grid matches pi L/3 (r1^2 + r1 r2 + r2^2)
  const L = 20, r1 = 1.5, r2 = 0.6;
  const fr = parseProfileCSV(`s_mm,diameter_mm\n0,${2 * r1}\n${L},${2 * r2}\n`);
  const geo = buildGeometry({ geometry: { type: 'custom', points: fr.points }, surface: 'inner', grid: { ns: 200, nphi: 24 } });
  let V = 0; for (let i = 0; i < geo.Ni; i++) V += geo.crossArea[i] * geo.dsR[i];
  const Vref = Math.PI * L / 3 * (r1 * r1 + r1 * r2 + r2 * r2) * 1e-9;
  near(V, Vref, 1e-4, 'frustum volume');
  // Dense noisy measurement → averaged down, volume kept
  let txt = 's,d\n'; const rng = rnd(7);
  for (let i = 0; i <= 4000; i++) { const s = L * i / 4000; txt += `${s},${2 * (r1 + (r2 - r1) * s / L) + 0.01 * (rng() - 0.5)}\n`; }
  const dn = parseProfileCSV(txt);
  assert(dn.points.length <= 240, 'decimated to ' + dn.points.length);
  const g2 = buildGeometry({ geometry: { type: 'custom', points: dn.points }, surface: 'inner', grid: { ns: 200, nphi: 24 } });
  let V2 = 0; for (let i = 0; i < g2.Ni; i++) V2 += g2.crossArea[i] * g2.dsR[i];
  near(V2, Vref, 2e-3, 'noisy frustum volume');
  return `frustum ${(V * 1e9).toFixed(3)} µL vs ${(Vref * 1e9).toFixed(3)}; 4001 noisy points → ${dn.points.length}`;
});

test('A/B comparison: resampling between grids, difference statistics and setting diffs', () => {
  // Smooth analytic field on a tube; resample from a coarse grid to a fine one and back.
  const field = (geo) => { const f = new Float32Array(geo.Ni * geo.Nj); for (let i = 0; i < geo.Ni; i++) for (let j = 0; j < geo.Nj; j++) f[i * geo.Nj + j] = 2 + Math.sin(geo.s[i] / geo.L * Math.PI) + 0.3 * Math.cos(2 * Math.PI * (j + 0.5) / geo.Nj); return f; };
  const tube = { type: 'catheter', length: 40, od: 3 };
  const A = buildGeometry({ geometry: tube, surface: 'outer', grid: { ns: 60, nphi: 16 } });
  const B = buildGeometry({ geometry: tube, surface: 'outer', grid: { ns: 150, nphi: 24 } });
  const fa = field(A), fb = field(B), r = resampleField(A, fa, B);
  let err = 0, errEnd = 0;
  for (let i = 0; i < B.Ni; i++) for (let j = 0; j < B.Nj; j++) { const k = i * B.Nj + j, e = Math.abs(r[k] - fb[k]); if (B.s[i] >= A.s[0] && B.s[i] <= A.s[A.Ni - 1]) err = Math.max(err, e); else errEnd = Math.max(errEnd, e); }
  // interior: linear-interpolation error ≈ 0.3·Δφ²/8 ≈ 6e-3; end half-cells are held constant (≤ slope × half cell ≈ 0.026)
  assert(err < 0.008, 'coarse → fine interpolation error ' + err);
  assert(errEnd < 0.03, 'end half-cell error ' + errEnd);
  // identical grids: exact copy, zero difference
  const same = resampleField(B, fb, B); const d0 = fb.map((v, k) => v - same[k]);
  const s0 = diffStats(d0, B.area);
  assert(s0.rms === 0 && s0.thicker === 0, 'same grid gives zero difference');
  // uniform +0.5 µm offset: mean = RMS = max = offset, all thicker
  const d1 = fb.map((v, k) => v + 0.5 - same[k]), s1 = diffStats(d1, B.area, () => true, 0.01);
  near(s1.mean, 0.5, 1e-6, 'mean offset'); near(s1.rms, 0.5, 1e-6, 'rms offset'); near(s1.thicker, 1, 1e-9, 'all thicker');
  // a shorter part: stations beyond its end have no data (NaN) and are skipped by the stats
  const C = buildGeometry({ geometry: { ...tube, length: 20 }, surface: 'outer', grid: { ns: 30, nphi: 16 } });
  const rc = resampleField(C, field(C), B);
  const nanRows = B.s.filter((s, i) => !isFinite(rc[i * B.Nj])).length, expect = B.s.filter((s) => s > 0.02 + 1e-9).length;
  assert(Math.abs(nanRows - expect) <= 1 && nanRows > 0, `rows beyond the shorter part: ${nanRows} vs ~${expect}`);
  assert(isFinite(diffStats(rc.map((v, k) => v - fb[k]), B.area).mean), 'stats skip missing cells');
  // bevelled cartridge: cut-away cells of the source never leak into the result
  const cart = { type: 'iol_cartridge', chamberLength: 12, chamberWidth: 5.6, chamberHeight: 4.0, taperLength: 14, nozzleWidth: 2.1, nozzleHeight: 1.7, nozzleLength: 10, tipWidth: 1.7, tipHeight: 1.35, wall: 0.6, tipBevelDeg: 45, bevelClockDeg: 270 };
  const P = buildGeometry({ geometry: cart, surface: 'inner', grid: { ns: 80, nphi: 16 } }), Q = buildGeometry({ geometry: cart, surface: 'inner', grid: { ns: 120, nphi: 24 } });
  const fp = new Float32Array(P.Ni * P.Nj).fill(1); for (let k = 0; k < fp.length; k++) if (P.voidMask[k]) fp[k] = 1e6;
  const rq = resampleField(P, fp, Q);
  assert(P.hasVoid && rq.every((v) => !isFinite(v) || Math.abs(v - 1) < 1e-6), 'void cells carry no weight');
  // setting diffs
  const sa = { presetId: 'x', geometry: { type: 'catheter', length: 40 }, stages: [{ type: 'dip', speed: 2 }, { type: 'cure', T: 80 }], metrics: { zone: [0, 10] } };
  const sb = { presetId: 'y', geometry: { type: 'catheter', length: 40 }, stages: [{ type: 'dip', speed: 2.5 }, { type: 'cure', T: 80, time: 60 }], metrics: { zone: [0, 12] } };
  const ds = diffSpecs(sa, sb);
  assert(ds.length === 3 && ds[0].path === 'stages[0].speed' && ds[0].a === 2 && ds[0].b === 2.5, JSON.stringify(ds));
  assert(ds.some((d) => d.path === 'stages[1].time' && d.a === undefined && d.b === 60), 'added field');
  assert(ds.some((d) => d.path === 'metrics.zone' && d.a === '[0,10]'), 'array leaf compared whole');
  assert(diffSpecs(sa, JSON.parse(JSON.stringify(sa))).length === 0, 'identical setups');
  return `interp err ${err.toExponential(1)}; ${nanRows} stations beyond a 20 mm part; ${ds.length} setting diffs`;
});

test('tip pool drawn as a meniscus body: volume matches the held pool (analytic cylinder, voxel check on the cartridge)', () => {
  // 1) square-ended tube: V = πr²(L − s0) + πr²·hm/2 (paraboloid meniscus)
  const tube = buildGeometry({ geometry: { type: 'catheter', length: 20, od: 2.2, id: 1.4 }, surface: 'inner', grid: { ns: 80, nphi: 16 } });
  const r = 0.7e-3, V1 = 2e-9, b1 = tipPoolBody(tube, V1, null, { theta: 0.5 });
  near(b1.V, V1, 2e-3, 'square tip body volume');
  near(Math.PI * r * r * (tube.L - b1.s0 + b1.hm / 2), V1, 3e-3, 'square tip analytic');
  assert(b1.hm > 0.2 * r, 'meniscus drawn');
  // 2) bevelled tube, pool above the short side: V = πr²(L − s0 + hm/2) − πr²·qmax·tanβ (the cut wedge)
  const bev = buildGeometry({ geometry: { type: 'catheter', length: 20, od: 2.2, id: 1.4, tipBevelDeg: 35 }, surface: 'inner', grid: { ns: 80, nphi: 16 } });
  const V2 = 4e-9, b2 = tipPoolBody(bev, V2, null, { theta: 0.5 });
  assert(b2.s0 < bev.L - b2.cutLen, 'pool reaches above the short side');
  near(Math.PI * r * r * (bev.L - b2.s0 + b2.hm / 2) - Math.PI * r * r * b2.qmax * b2.tanB, V2, 4e-3, 'bevel analytic');
  // 3) the SAICCS cartridge (taper, oval bore, 35° bevel on the floor): independent voxel count
  //    using the geometry's own cut rule, for a puddle in the bevel scoop and a full tip pool
  const spec = getPreset('saiccs_ha_heated');
  const geo = buildGeometry({ ...spec, grid: { ns: 120, nphi: 32 } });
  const { Ni, ds, L, A, B } = geo, cb = (geo.bevel.clockDeg * Math.PI) / 180, qmax = geo.bevel.qmax, tb = Math.tan(Math.min((geo.bevel.deg * Math.PI) / 180, 1.4));
  const out = [];
  for (const Vp of [0.3e-9, 3.5e-9]) {
    const body = tipPoolBody(geo, Vp, null, { theta: 0.6 });
    near(body.V, Vp, 3e-3, 'cartridge body volume');
    let Vv = 0; const NX = 70, NS = 400, z0 = body.top - ds;
    for (let n = 0; n < NS; n++) {
      const sz = z0 + ((n + 0.5) / NS) * (L - z0), i = rowOfS(geo, sz), a = A[i], b = B[i], qi = Math.hypot(a * Math.cos(cb), b * Math.sin(cb));
      for (let p = 0; p < NX; p++) for (let q = 0; q < NX; q++) {
        const X = -1 + (2 * (p + 0.5)) / NX, Y = -1 + (2 * (q + 0.5)) / NX, r2 = X * X + Y * Y; if (r2 > 1) continue;
        const qT = ((a * X * Math.cos(cb) + b * Y * Math.sin(cb)) / qi) * qmax;
        if (sz > L - (qmax - qT) * tb || sz < body.zTop(r2)) continue;
        Vv += a * b * (4 / (NX * NX)) * ((L - z0) / NS);
      }
    }
    near(Vv, Vp, 0.02, 'voxel volume');
    out.push(`${(Vp * 1e9).toFixed(1)} µL → voxel ${(Vv * 1e9).toFixed(3)}, ${(body.height * 1e3).toFixed(2)} mm tall`);
  }
  // 4) film in the covered cells is part of the body: V = pool + film there
  const film = new Float64Array(geo.N).fill(20e-6), body = tipPoolBody(geo, 2e-9, film, { theta: 0.6 });
  let Vf = 0; for (let k = 0; k < geo.N; k++) if (body.inBody[k]) Vf += film[k] * geo.area[k];
  near(body.Vfilm, Vf, 1e-9, 'film in body'); near(body.V, 2e-9 + Vf, 0.01, 'pool + film');
  return out.join('; ');
});

test('film fronts and contact lines drawn smooth, monotone and to volume (PCHIP sub-rows)', () => {
  // A draining film ending in a sharp front (60 µm → bare over one cell), a contact line on a bare
  // band and a capillary ridge, on a round bore, an oval bore, a tube outside and a coupon.
  const out = [];
  const shape = (i, Ni) => (i < Ni * 0.4 ? 60e-6 : i < Ni * 0.4 + 1 ? 25e-6 : i < Ni * 0.6 ? 0 : i === Math.floor(Ni * 0.8) ? 40e-6 : 8e-6);
  for (const [name, g] of [
    ['round bore', { geometry: { type: 'catheter', length: 20, od: 2, id: 1.4 }, surface: 'inner', grid: { ns: 40, nphi: 16 } }],
    ['oval bore', { geometry: { type: 'catheter', length: 20, od: 2, id: 1.4, ovality: 0.7 }, surface: 'inner', grid: { ns: 40, nphi: 16 } }],
    ['tube outside', { geometry: { type: 'catheter', length: 20, od: 1, id: 0.6 }, surface: 'outer', grid: { ns: 40, nphi: 16 } }],
    ['coupon', { geometry: { type: 'coupon', length: 20, width: 6 }, grid: { ns: 40, nphi: 8 } }],
  ]) {
    const geo = buildGeometry(g), film = new Float64Array(geo.N);
    for (let k = 0; k < geo.N; k++) film[k] = shape(Math.floor(k / geo.Nj), geo.Ni);
    let Vs = 0; for (let k = 0; k < geo.N; k++) Vs += film[k] * geo.area[k];
    const lin = coatingMesh(geo, film, null, { rsub: 1 }), sm = coatingMesh(geo, film, null);
    assert(sm.RS === 3 && sm.rows === geo.Ni + 2 + 2 * (geo.Ni - 1), 'three render rows per cell');
    const eL = (meshVolume(lin) - Vs) / Vs, eS = (meshVolume(sm) - Vs) / Vs;
    assert(Math.abs(eS) < 2e-3, `${name}: smooth layer volume off by ${(eS * 100).toFixed(3)}%`);
    assert(Math.abs(eS - eL) < 5e-4, `${name}: smoothing changed the drawn volume by ${((eS - eL) * 100).toFixed(3)}%`);
    // along one column: never negative, never outside the two neighbouring cell values (no
    // overshoot, no invented ridge), equal to the cell value at every cell centre
    const u = 0;
    for (let r = 1; r < sm.rows - 1; r++) {
      const v = r * sm.cols + u, i0 = sm.rowI0[r], i1 = sm.rowI1[r], a = film[i0 * geo.Nj], b = film[i1 * geo.Nj], dd = sm.dd[v];
      assert(dd >= 0 && dd <= Math.max(a, b) + 1e-15 && dd >= Math.min(a, b) - 1e-15, `${name}: overshoot at row ${r}: ${dd} not in [${a}, ${b}]`);
      if (sm.rowT[r] === 0) near(dd, a, 1e-12, `${name}: value at the cell centre`);
    }
    // kink at each cell centre: the slope change across the node of the drawn polyline. Linear
    // segments jump by the full change of secant; the PCHIP curve is C1, so its polyline kink
    // shrinks with the sub-row count (≈ 1/rsub of the curvature × ds) instead.
    const kink = (M, R) => {
      let w = 0;
      for (let i = 1; i < geo.Ni - 1; i++) {
        const r = 1 + i * R, d = (rr) => M.dd[rr * M.cols + u], z = M.rowZ;
        w = Math.max(w, Math.abs((d(r + 1) - d(r)) / (z[r + 1] - z[r]) - (d(r) - d(r - 1)) / (z[r] - z[r - 1])));
      }
      return w;
    };
    const kL = kink(lin, 1), k3 = kink(sm, 3), k12 = kink(coatingMesh(geo, film, null, { rsub: 12 }), 12);
    assert(k3 < 0.9 * kL && k12 < 0.3 * kL, `${name}: fronts still kinked (×${(k3 / kL).toFixed(2)} at 3 sub-rows, ×${(k12 / kL).toFixed(2)} at 12)`);
    out.push(`${name} ${(eS * 100).toFixed(3)}% (linear ${(eL * 100).toFixed(3)}%), kink ×${(k3 / kL).toFixed(2)} (×${(k12 / kL).toFixed(2)} at 12 sub-rows)`);
  }
  return out.join('; ');
});

test('drawn coating volume: film layer, full bore and held liquid bodies hold the simulated volume', () => {
  const out = [];
  // 1) oval bore (b/a = 0.7) filled to the axis: a 128-sided polygon of the ellipse
  const ov = buildGeometry({ geometry: { type: 'catheter', length: 20, od: 2, id: 1.4, ovality: 0.7 }, surface: 'inner', grid: { ns: 40, nphi: 32 } });
  const Vbore = Math.PI * 0.7e-3 * 0.49e-3 * 20e-3, Vf = meshVolume(coatingMesh(ov, null, new Uint8Array(ov.N).fill(1)));
  near(Vf, Vbore, 1e-3, 'flooded oval bore');
  // 2) thick, varying film in the oval bore (up to 35% of the minor radius, edge bead at the tip):
  //    drawn wedge volume = Σ film × area although the inner surface shrinks
  const film = new Float64Array(ov.N);
  for (let k = 0; k < ov.N; k++) { const i = Math.floor(k / ov.Nj), j = k % ov.Nj; film[k] = 20e-6 * (1 + 0.5 * Math.sin(ov.phi[j]) ** 2) * (1 + 3 * (i / ov.Ni) ** 4) + (i === ov.Ni - 1 ? 60e-6 : 0); }
  let Vs = 0; for (let k = 0; k < ov.N; k++) Vs += film[k] * ov.area[k];
  const e1 = near(meshVolume(coatingMesh(ov, film, null)), Vs, 2e-3, 'thick film in an oval bore');
  // 3) same film outside a round tube (the layer grows outward) and on a flat coupon with an edge bead
  const tube = buildGeometry({ geometry: { type: 'catheter', length: 20, od: 1, id: 0.6 }, surface: 'outer', grid: { ns: 40, nphi: 32 } });
  let Vo = 0; for (let k = 0; k < tube.N; k++) Vo += film[k] * tube.area[k];
  const e2 = near(meshVolume(coatingMesh(tube, film, null)), Vo, 2e-3, 'film outside a tube');
  const cp = buildGeometry({ geometry: { type: 'coupon', length: 20, width: 6 }, grid: { ns: 40, nphi: 12 } });
  const fc = new Float64Array(cp.N); let Vc = 0;
  for (let k = 0; k < cp.N; k++) { const j = k % cp.Nj; fc[k] = j === 0 || j === cp.Nj - 1 ? 90e-6 : 30e-6; Vc += fc[k] * cp.area[k]; }
  const e3 = near(meshVolume(coatingMesh(cp, fc, null)), Vc, 1e-9, 'coupon film with edge beads');
  out.push(`film ${(e1 * 100).toFixed(2)}% in bore, ${(e2 * 100).toFixed(2)}% outside, ${(e3 * 100).toFixed(4)}% coupon`);
  // 4) liquid plug in a straight round bore: concave menisci, volume as given, mean levels at the ends
  const rb = buildGeometry({ geometry: { type: 'catheter', length: 30, od: 2, id: 1.4 }, surface: 'inner', grid: { ns: 60, nphi: 16 } });
  const r = 0.7e-3, Vp = Math.PI * r * r * 8e-3, hb = heldBody(rb, { a: 10e-3, b: 18e-3, V: Vp, kind: 'plug' }, { theta: 0.5 });
  near(hb.V, Vp, 2e-3, 'plug body volume'); near(hb.a, 10e-3, 0.01, 'upper meniscus mean level');
  near(hb.hmA, (r * (1 - Math.sin(0.5))) / Math.cos(0.5), 1e-9, 'spherical-cap sag');
  assert(hb.zTop(1) < hb.zTop(0) && hb.zBot(1, 0) > hb.zBot(0, 0), 'both menisci concave: the liquid climbs the wall at each end');
  // 4b) bore filled to just below the proximal opening (well-wetting coating, θ = 1°): the meniscus
  // would climb above the opening, so it pins at the rim and only the centre dips; the volume is
  // still exact (before, the end was drawn flat at the opening, up to 1% too much liquid)
  for (const a0 of [0.1e-3, 0.25e-3]) {
    const Vf = Math.PI * r * r * (30e-3 - a0), hf = heldBody(rb, { a: a0, b: 30e-3, V: Vf, kind: 'fill' }, { theta: (1 * Math.PI) / 180 });
    near(hf.V, Vf, 2e-3, `fill ${a0 * 1e3} mm below the opening`);
    assert(hf.hmA > 0 && hf.zTop(1) === 0 && hf.zTop(0) > a0, 'contact line pinned at the rim, centre dipped below the mean level');
  }
  // 5) SAICCS cartridge: liquid draining out of the 35° bevelled tip, and the bore filled from the tip
  const geo = buildGeometry({ ...getPreset('saiccs_ha_heated'), grid: { ns: 120, nphi: 32 } });
  const cx = makeContext({ ...getPreset('saiccs_ha_heated'), grid: { ns: 120, nphi: 32 } });
  for (const V of [8e-9, 120e-9]) {
    const top = (() => { let lo = 0, hi = geo.L; for (let it = 0; it < 60; it++) { const m = 0.5 * (lo + hi); let v = 0; for (let i = 0; i < geo.Ni; i++) { const s0 = geo.sE[i], s1 = geo.sE[i + 1]; v += Math.PI * geo.A[i] * geo.B[i] * Math.max(0, s1 - Math.max(s0, m)); } if (v > V) lo = m; else hi = m; } return 0.5 * (lo + hi); })();
    const sSolver = cx.invCumA(cx.cumA(cx.L) - V); // the solver's (bevel-aware) meniscus level
    const b = heldBody(geo, { a: sSolver, b: geo.L, V, kind: 'plug' }, { theta: 0.6 });
    near(b.V, V, 3e-3, 'cartridge tip plug volume');
    assert(sSolver < top, 'the bevel scoop holds no liquid, so the plug reaches higher than the full-section estimate');
    assert(Math.abs(b.a - sSolver) < 0.03e-3, `drawn meniscus ${(b.a * 1e3).toFixed(3)} mm at the solver's ${(sSolver * 1e3).toFixed(3)} mm`);
    out.push(`${(V * 1e9).toFixed(0)} µL plug: solver meniscus ${(sSolver * 1e3).toFixed(2)} mm, drawn ${(b.a * 1e3).toFixed(2)} mm (full-section ${(top * 1e3).toFixed(2)})`);
  }
  return out.join('; ');
});

test('bevel: liquid-holding section of the bevelled rows is the uncut circular segment', () => {
  // round bore r = 0.7 mm, 35° bevel (face to axis): the cut is 2r·tan55° long and, by symmetry,
  // the bevelled length holds exactly half its full volume, πr²·r·tan55°
  const r = 0.7e-3, g = buildGeometry({ geometry: { type: 'catheter', length: 20, od: 2, id: 1.4, tipBevelDeg: 35 }, surface: 'inner', grid: { ns: 200, nphi: 32 } });
  const tanB = Math.tan((55 * Math.PI) / 180), cut = 2 * r * tanB;
  let Vh = 0, Vf = 0;
  for (let i = 0; i < g.Ni; i++) if (g.L - g.sE[i + 1] < cut) { Vh += g.holdArea[i] * g.dsR[i]; Vf += g.crossArea[i] * g.dsR[i]; }
  const Vrow = Vf - Math.PI * r * r * cut; // full-section part of the row that straddles the top of the cut
  const e = near(Vh - Vrow, Math.PI * r * r * r * tanB, 2e-3, 'bevel holds half the cut length');
  assert(g.holdArea[g.Ni - 1] < 0.02 * g.crossArea[g.Ni - 1] && g.holdArea[0] === g.crossArea[0], 'empty at the point, full above the cut');
  // mid-cut row: the plane passes through the axis, half the section is left
  const iMid = rowOfS(g, g.L - r * tanB), fMid = g.holdArea[iMid] / g.crossArea[iMid];
  assert(Math.abs(fMid - 0.5) < 0.035, `half section at mid-cut (got ${fMid.toFixed(3)})`); // within half a row of the axis
  // square end: unchanged
  const sq = buildGeometry({ geometry: { type: 'catheter', length: 20, od: 2, id: 1.4 }, surface: 'inner', grid: { ns: 40, nphi: 16 } });
  assert(sq.holdArea.every((v, i) => v === sq.crossArea[i]), 'square end holds the full section');
  return `bevelled length holds ${((Vh - Vrow) * 1e9).toFixed(3)} µL of ${((Vf - Vrow) * 1e9).toFixed(3)} µL (error ${(e * 100).toFixed(2)}%)`;
});

// Thick film draining down the bore of the SAICCS cartridge into its bevelled tip (no drip-off, no
// evaporation): large implicit steps in the stiff tip cells, where explicit and implicit fluxes differ.
function tipDrainSolver(grid) {
  const spec = getPreset('saiccs_ha_heated');
  const geo = buildGeometry({ ...spec, grid });
  const coat = { ...COATINGS.silicone_oil_1000, mu0: 0.3, evap0: 0, cure: { model: 'none' } };
  const fs = new FilmSolver(geo, coat, { drip: false, precursor: 5e-8 });
  fs.setContactAngle(0.05);
  fs.setGravity([0, 0, 9.81]);
  for (let k = 0; k < geo.N; k++) {
    const i = Math.floor(k / geo.Nj), z = geo.s[i] / geo.L;
    if (geo.voidMask[k]) continue;
    fs.h[k] = 60e-6 * (1 + 0.5 * Math.sin(9 * z) + 0.3 * Math.cos(3 * (k % geo.Nj))); // ≥ 12 µm everywhere
    fs.m[k] = 0.1 * fs.h[k];
  }
  return { geo, fs };
}

test('solids move with the liquid the implicit step moved (uniform solids stay uniform, solids conserved)', () => {
  const { geo, fs } = tipDrainSolver({ ns: 120, nphi: 32 });
  const solids0 = fs.solidsVolume(), v0 = fs.volume();
  fs.dt = 1e-3;
  fs.advance(15, null, { dtMax: 2 });
  let dev = 0;
  for (let k = 0; k < geo.N; k++) if (!geo.voidMask[k] && fs.h[k] > 4 * fs.hp) dev = Math.max(dev, Math.abs(fs.m[k] / fs.h[k] - 0.1));
  near(fs.volume() - fs.stats.clipped, v0, 1e-9, 'liquid volume (+ precursor clipping)');
  near(fs.solidsVolume(), solids0, 1e-6, 'solids volume');
  assert(dev < 1e-6, `uniform solids fraction kept (max deviation ${dev.toExponential(2)})`);
  assert(fs.stats.solidsClipGain + fs.stats.solidsClipLoss < 1e-6 * solids0, 'no solids created or destroyed by clipping');
  // tip film thickened well beyond the start: this is the stiff regime the old explicit solids flux got wrong
  let hTip = 0; for (let j = 0; j < geo.Nj; j++) hTip = Math.max(hTip, fs.h[geo.endCell[j] * geo.Nj + j]);
  return `${fs.stats.steps} steps; φ deviation ${dev.toExponential(1)}; solids drift ${((fs.solidsVolume() / solids0 - 1) * 100).toExponential(1)}%; tip film up to ${(hTip * 1e6).toFixed(0)} µm`;
});

test('axial grid refined toward a bevelled tip: smooth rows, exact bore volume, conservation and drawn volume', () => {
  const spec = getPreset('saiccs_ha_heated');
  const g1 = buildGeometry({ ...spec, grid: { ns: 120, nphi: 32 } }), g3 = buildGeometry({ ...spec, grid: { ns: 120, nphi: 32, tipRefine: 3 } });
  assert(g1.uniform && g1.Ni === 120, 'off by default');
  assert(!g3.uniform && g3.Ni > 140 && g3.Ni < 170, `refined rows (Ni = ${g3.Ni})`);
  let ratio = 1, sum = 0;
  for (let i = 0; i < g3.Ni; i++) { sum += g3.dsR[i]; if (i) ratio = Math.max(ratio, g3.dsR[i] / g3.dsR[i - 1], g3.dsR[i - 1] / g3.dsR[i]); }
  near(sum, g3.L, 1e-12, 'rows span the part');
  assert(ratio < 1.25, `neighbouring rows differ by < 25% (max ${ratio.toFixed(3)})`);
  near(g3.dsR[g3.Ni - 1], g1.ds / 3, 5e-3, 'tip rows 3× shorter');
  let nb = 0; for (let i = 0; i < g3.Ni; i++) if (g3.L - g3.sE[i + 1] < 1.9e-3) nb++;
  assert(nb >= 18, `≥ 18 rows over the bevel (${nb}; 6 on the uniform grid)`);
  // bore and holding volumes do not depend on the grid
  const vol = (g, arr) => { let v = 0; for (let i = 0; i < g.Ni; i++) v += arr[i] * g.dsR[i]; return v; };
  near(vol(g3, g3.crossArea), vol(g1, g1.crossArea), 2e-4, 'bore volume');
  near(vol(g3, g3.holdArea), vol(g1, g1.holdArea), 2e-3, 'liquid-holding volume');
  // the solver conserves liquid and solids on the refined grid, and the drawn film holds the film volume
  const { geo, fs } = tipDrainSolver({ ns: 120, nphi: 32, tipRefine: 3 });
  const v0 = fs.volume(), s0 = fs.solidsVolume();
  fs.dt = 1e-3; fs.advance(10, null, { dtMax: 2 });
  near(fs.volume() - fs.stats.clipped, v0, 1e-9, 'liquid volume (refined)');
  near(fs.solidsVolume(), s0, 1e-6, 'solids volume (refined)');
  const film = new Float64Array(geo.N); let Vf = 0;
  for (let k = 0; k < geo.N; k++) if (!geo.voidMask[k]) { film[k] = fs.h[k] - fs.hp; Vf += film[k] * geo.area[k]; }
  const Vd = meshVolume(coatingMesh(geo, film, null));
  const e = near(Vd, Vf, 5e-3, 'drawn film volume (refined)');
  return `Ni ${g3.Ni}, ${nb} rows over the bevel, max row ratio ${ratio.toFixed(3)}; drawn film ${(e * 100).toFixed(2)}% off`;
});

// The closure-based line assembly used up to v0.19.0, kept as the reference for the faster one.
function refLineSolve(self, idx, n, periodic, cl, gm, gd, ua, Aa, r, solver) {
  const a = new Float64Array(n), b = new Float64Array(n), c = new Float64Array(n), d = new Float64Array(n), e = new Float64Array(n);
  const gam = self.gamma, dt = self.dt;
  const has = (f) => periodic || (f >= 0 && f < n - 1);
  const pc = (k, o) => {
    const fl = k - 1, fr = k;
    const clL = has(fl) ? cl[periodic ? (fl + n) % n : fl] : 0, clR = has(fr) ? cl[periodic ? (fr + n) % n : fr] : 0;
    if (o === -1) return (-gam / Aa[k]) * clL;
    if (o === 1) return (-gam / Aa[k]) * clR;
    return (gam / Aa[k]) * (clL + clR);
  };
  const add = (row, col, val) => {
    let off = col - row;
    if (periodic) { if (off > 2) off -= n; if (off < -2) off += n; }
    switch (off) {
      case -2: a[row] += val; break; case -1: b[row] += val; break; case 0: c[row] += val; break;
      case 1: d[row] += val; break; case 2: e[row] += val; break; default: break;
    }
  };
  for (let k = 0; k < n; k++) {
    c[k] += 1;
    if (self.mask[idx[k]]) { r[k] = 0; continue; }
    for (let side = -1; side <= 1; side += 2) {
      const f = side === 1 ? k : k - 1;
      if (!has(f)) continue;
      const fi = periodic ? (f + n) % n : f;
      const kn = periodic ? (k + side + n) % n : k + side;
      const s = -dt / Aa[k];
      const g1 = gm[fi], g2 = gd[fi];
      for (let o = -1; o <= 1; o++) {
        const col = periodic ? (kn + o + n) % n : kn + o;
        if (col >= 0 && col < n) add(k, col, s * g1 * pc(kn, o));
        const col2 = periodic ? (k + o + n) % n : k + o;
        if (col2 >= 0 && col2 < n) add(k, col2, -s * g1 * pc(k, o));
      }
      add(k, kn, s * g2);
      add(k, k, -s * g2);
      const u = ua[fi];
      if (u !== 0) {
        const inflow = side === 1 ? -u : u;
        if (inflow > 0) add(k, kn, s * inflow); else add(k, k, s * inflow);
      }
    }
  }
  if (periodic) solver.solveCyclic(a, b, c, d, e, r); else solver.solve(a, b, c, d, e, r);
  return { a, b, c, d, e };
}

test('implicit line assembly (closure-free, v0.19.1) is bit-identical to the reference, open and periodic lines', () => {
  const { geo, fs } = tipDrainSolver({ ns: 40, nphi: 16 });
  const R = rnd(11);
  let lines = 0, worst = 0;
  for (const periodic of [false, true]) for (const n of [5, 6, 9, 16, 40]) for (let trial = 0; trial < 6; trial++) {
    const idx = new Int32Array(n), cl = new Float64Array(n), gm = new Float64Array(n), gd = new Float64Array(n), ua = new Float64Array(n), Aa = new Float64Array(n), r0 = new Float64Array(n);
    for (let k = 0; k < n; k++) {
      idx[k] = k; cl[k] = 0.5 + R(); gm[k] = R() * 1e-3; gd[k] = R() < 0.3 ? 0 : R() * 1e-4;
      ua[k] = R() < 0.3 ? 0 : (R() - 0.5) * 1e-2; Aa[k] = 0.2 + R(); r0[k] = R() - 0.5;
    }
    fs.mask.fill(0);
    if (trial % 2) { fs.mask[Math.floor(R() * n)] = 1; if (trial === 5) fs.mask[0] = 2; }
    fs.dt = 10 ** (-3 + 4 * R()); fs.gamma = 0.02 + 0.05 * R();
    const ps = new PentaSolver(n);
    const r1 = Float64Array.from(r0), r2 = Float64Array.from(r0);
    const ref = refLineSolve(fs, idx, n, periodic, cl, gm, gd, ua, Aa, r1, ps);
    fs._lineSolve(idx, n, periodic, cl, gm, gd, ua, Aa, r2, ps);
    for (const [nm, band] of [['a', fs.la], ['b', fs.lb], ['c', fs.lc], ['d', fs.ld], ['e', fs.le]])
      for (let k = 0; k < n; k++) assert(Object.is(band[k], ref[nm][k]), `band ${nm}[${k}] differs (n=${n}, periodic=${periodic}): ${band[k]} vs ${ref[nm][k]}`);
    for (let k = 0; k < n; k++) { assert(Object.is(r2[k], r1[k]), `solution differs at ${k} (n=${n}, periodic=${periodic})`); worst = Math.max(worst, Math.abs(r2[k] - r1[k])); }
    lines++;
  }
  fs.mask.fill(0);
  return `${lines} random lines (n = 5–40, masked cells, both flow directions, dt 1e-3–10): bands and solutions identical`;
});

test('cached Arrhenius viscosity factor matches viscosity() exactly as the film temperature changes', () => {
  const { geo, fs } = tipDrainSolver({ ns: 40, nphi: 16 });
  fs.coat = { ...COATINGS.ha_thermal, mu0: 0.3 };
  const R = rnd(5);
  let checked = 0;
  for (let pass = 0; pass < 4; pass++) {
    // change the temperature of some cells between calls (others keep the cached factor)
    for (let k = 0; k < geo.N; k++) if (pass === 0 || R() < 0.3) fs.Tf[k] = 293 + 60 * R();
    for (let k = 0; k < geo.N; k++) fs.alpha[k] = 0.2 * R();
    if (pass === 3) fs.coat = { ...fs.coat, mu0: 0.5 }; // new coating: cache must reset
    fs._rates();
    for (let k = 0; k < geo.N; k++) {
      const ref = viscosity(fs.coat, fs.m[k] / fs.h[k], fs.alpha[k], fs.Tf[k]);
      assert(Object.is(fs.mu[k], ref), `mu[${k}] ${fs.mu[k]} vs ${ref} (pass ${pass})`);
      checked++;
    }
  }
  return `${checked} cell viscosities identical`;
});

test('calibration search: power laws converge in a few runs; out-of-range, flat and failed runs are reported', async () => {
  // a film law h = a·x^p in ln–ln is linear, so the first secant step lands on the answer
  const law = (x) => 3 * Math.pow(x, 2 / 3);
  const r = await fitParameter({ lo: 0.1, hi: 100, target: law(2.5), evaluate: law, tol: 1e-3 });
  assert(r.status === 'converged' && r.runs <= 3, `power law: ${r.status} after ${r.runs} runs`);
  near(r.x, 2.5, 1e-3, 'fitted x'); near(r.slope, 2 / 3, 1e-6, 'sensitivity exponent');
  // decreasing, curved response (evaporation-limited film ~ 1/(E + E0)), async evaluate
  const evap = async (E) => 40 / (E + 0.3);
  const r2 = await fitParameter({ lo: 0.05, hi: 20, target: 5, evaluate: evap, tol: 0.005 });
  assert(r2.status === 'converged' && r2.runs <= 8, `decreasing: ${r2.status} after ${r2.runs} runs`);
  near(r2.x, 7.7, 0.006, 'fitted E'); assert(r2.slope < 0, 'negative sensitivity');
  // linear scale (temperature in °C), exponential cure-like response
  const r3 = await fitParameter({ lo: 20, hi: 90, log: false, target: 50, evaluate: (T) => 5 * Math.exp(0.04 * T), tol: 1e-3 });
  near(r3.x, Math.log(10) / 0.04, 2e-3, 'linear-scale fit'); near(r3.slope, 0.04, 1e-6, 'd ln y / dx');
  // target beyond the range: no extra runs, says which way to widen it
  const r4 = await fitParameter({ lo: 0.1, hi: 1, target: 50, evaluate: law });
  assert(r4.status === 'outOfRange' && r4.runs === 2 && /higher/.test(r4.message), r4.message);
  // a setting the result does not depend on (withdraw rate above the drainage plateau)
  const r5 = await fitParameter({ lo: 1, hi: 10, target: 2, evaluate: (q) => 1.28 * (1 + 0.001 * Math.log(q)) });
  assert(r5.status === 'outOfRange' && /barely changes/.test(r5.message), r5.message);
  // a failing run stops the search with its message
  const r6 = await fitParameter({ lo: 1, hi: 10, target: 2, evaluate: (q) => { if (q > 5) throw new Error('solver diverged'); return q; } });
  assert(r6.status === 'failed' && /diverged/.test(r6.message), r6.message);
  let bad = false; try { await fitParameter({ lo: 1, hi: 1, target: 2, evaluate: law }); } catch { bad = true; }
  assert(bad, 'an empty range is rejected');
  return `x^2/3: ${r.runs} runs; 1/(E+E0): ${r2.runs} runs; exp(T): ${r3.runs} runs`;
});

test('zone statistics of a thickness field: linear axial profile gives the exact mean, CoV and end-thirds ratio', () => {
  const spec = { geometry: { type: 'catheter', length: 30, od: 3, id: 2 }, surface: 'inner', grid: { ns: 60, nphi: 16 } };
  const geo = buildGeometry(spec);
  // h = 1 + s/10 mm⁻¹ (µm) over the zone 3–27 mm, uniform around; 5 µm deposit beyond the zone
  const f = new Float64Array(geo.N);
  for (let i = 0; i < geo.Ni; i++) for (let j = 0; j < geo.Nj; j++) f[i * geo.Nj + j] = geo.s[i] * 1e3 > 27 ? 5 : 1 + geo.s[i] * 1e2;
  const z = fieldZoneStats(geo, [3, 27], f);
  const rows = geo.s.filter((s) => s * 1e3 >= 3 && s * 1e3 <= 27).map((s) => 1 + s * 1e2);
  const mean = rows.reduce((a, b) => a + b, 0) / rows.length;
  const sd = Math.sqrt(rows.reduce((a, b) => a + (b - mean) ** 2, 0) / rows.length);
  near(z.mean, mean, 1e-9, 'mean'); near(z.cov, sd / mean, 1e-9, 'CoV');
  const n3 = Math.floor(rows.length / 3), avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  near(z.axialRatio, avg(rows.slice(-n3)) / avg(rows.slice(0, n3)), 1e-9, 'axial ratio');
  near(z.tipDepositMax, 5, 1e-12, 'tip deposit'); near(z.tipDepositRatio, 5 / mean, 1e-9, 'tip deposit ratio');
  return `mean ${z.mean.toFixed(3)} µm, CoV ${(z.cov * 100).toFixed(1)}% (analytic ${((sd / mean) * 100).toFixed(1)}%), axial ${z.axialRatio.toFixed(3)}×`;
});

test('optimizer bookkeeping: levers map to the two-coat stages and back; settings are clamped to the machine limits', () => {
  const p = getPreset('saiccs_pud_ha_baseline');
  const roles = twoCoatStageRoles(p);
  assert(p.stages[roles.baseFill].coat !== 'top' && p.stages[roles.topFill].coat === 'top', 'fill roles');
  assert(p.stages[roles.baseCure].type === 'airflow' && roles.baseCure < roles.topFill && roles.topCure > roles.topFill, 'cure roles');
  const r0 = readLevers(p);
  near(r0.baseMuCp, 5, 1e-12, 'base viscosity in cP'); near(r0.topMuCp, 500, 1e-12, 'top viscosity in cP');
  const q = applyLevers(p, { topWithdraw: 0.37, topCureC: 95, baseAirScfh: 10, topMuCp: 700, baseCureS: 301 });
  const r1 = readLevers(q);
  near(r1.topWithdraw, 0.37, 1e-12, 'withdraw'); near(r1.topCureC, 80, 1e-12, 'air temperature clamped to 80 °C');
  near(r1.baseAirScfh, 20, 1e-12, 'heated air clamped to 20 SCFH'); near(r1.topMuCp, 700, 1e-12, 'top viscosity');
  near(r1.baseCureS, 300, 1e-12, 'time rounded to 5 s');
  assert(q.stages[roles.topCure].airTempC === 80 && p.stages[roles.topCure].airTempC === 60, 'applied to a copy');
  for (const id of Object.keys(OPT_LEVERS)) for (const u of [0, 0.3, 1]) near(leverToUnit(id, leverFromUnit(id, u)) + 1, u + 1, 1e-12, id);
  return `${Object.keys(OPT_LEVERS).length} levers; log scale for ${Object.keys(OPT_LEVERS).filter((k) => OPT_LEVERS[k].log).join(', ')}`;
});

test('optimizer searches: compass and Nelder–Mead find a bounded minimum (interior and on a bound) within the run budget', async () => {
  // anisotropic quadratic, minimum at (0.3, 0.7, 1.4 → bound 1)
  const f = (u) => (u[0] - 0.3) ** 2 + 4 * (u[1] - 0.7) ** 2 + 0.5 * (u[2] - 1.4) ** 2 + 0.3 * (u[0] - 0.3) * (u[1] - 0.7);
  const fmin = 0.5 * 0.4 ** 2;
  const c = await compassSearch(f, [0.5, 0.5, 0.5], { maxRuns: 60, step: 0.25, minStep: 0.01 });
  const cp = await compassSearch(async (u) => f(u), [0.5, 0.5, 0.5], { maxRuns: 60, step: 0.25, minStep: 0.01, parallel: true });
  const n = await nelderMeadBox(f, [0.5, 0.5, 0.5], { maxRuns: 80, step: 0.2 });
  for (const [name, r] of [['compass', c], ['compass ∥', cp], ['Nelder–Mead', n]]) {
    assert(r.runs <= 80, `${name} budget`);
    assert(r.f - fmin < 2e-3, `${name}: f ${r.f} vs ${fmin}`);
    assert(Math.abs(r.u[0] - 0.3) < 0.05 && Math.abs(r.u[1] - 0.7) < 0.03 && r.u[2] > 0.97, `${name}: u ${r.u}`);
  }
  return `compass ${c.runs} runs (f−fmin ${(c.f - fmin).toExponential(1)}), parallel ${cp.runs}, Nelder–Mead ${n.runs} (${(n.f - fmin).toExponential(1)})`;
});

test('optimizer score: stack CoV plus penalties for under-cure, coverage, a wet base coat and a tip pool', () => {
  const lay = (cure, cov = 1) => ({ dry: { mean: 1, cov: 0.2 }, coverage: cov, cureMean: cure, cureOn: true, wetLeftUl: 0, solidsUl: 1 });
  const mk = (o = {}) => ({ metrics: { layers: [{ ...lay(0.95), ...o.base }, lay(o.topCure ?? 0.95)], stack: { mean: 2, cov: 0.15, p5: 1, p95: 3, axialRatio: 1.2, tipDepositRatio: 2 }, pools: o.pools || [] }, stageInfo: [{ tEnd: 600 }] });
  const ok = scoreTwoCoat(mk());
  assert(ok.feasible && Math.abs(ok.score - 0.15) < 1e-12, 'feasible run scores its stack CoV');
  const under = scoreTwoCoat(mk({ topCure: 0.7 }));
  assert(!under.feasible && Math.abs(under.score - (0.15 + 3 * 0.2)) < 1e-12, 'under-cure penalty');
  const wet = scoreTwoCoat(mk({ base: { wetLeftUl: 0.5 } }));
  assert(!wet.feasible && Math.abs(wet.score - (0.15 + 0.25)) < 1e-12, 'wet base penalty');
  const pool = scoreTwoCoat(mk({ pools: [{ uL: 1.3 }] }));
  assert(!pool.feasible && Math.abs(pool.score - (0.15 + 0.5)) < 1e-12, 'tip pool penalty');
  const slow = scoreTwoCoat(mk(), { cycleCapS: 480 });
  assert(slow.feasible && Math.abs(slow.score - (0.15 + 0.05 * 2)) < 1e-12, 'cycle-time soft cap');
  return 'penalties as weighted';
});

test('optimizer tolerance study: perturbations around a point respect the machine limits, not the coating-lot viscosity', () => {
  const p = getPreset('saiccs_pud_ha');
  const st = { ...readLevers(p), baseMuCp: 19, topCureC: 80, baseAirScfh: 20 };
  const { list, noClamp } = robustPerturbations(st);
  const tags = list.map((q) => q.tag);
  assert(new Set(tags).size === tags.length, 'unique tags');
  assert(tags.includes('topWithdraw -10%') && tags.includes('topWithdraw +10%'), 'pump ±10%');
  assert(!tags.includes('baseAirScfh -10%'), 'heated air already at the 20 SCFH limit: no step below it');
  assert(tags.includes('topCureC -3') && !tags.some((t) => t.startsWith('topCureC +')), 'temperature only below the 80 °C limit');
  const up = list.find((q) => q.tag === 'baseMuCp +20%');
  near(up.settings.baseMuCp, 22.8, 1e-9, 'a lot may be more viscous than the 20 cP search range');
  assert(noClamp.includes('baseMuCp') && noClamp.includes('topMuCp') && !noClamp.includes('topWithdraw'), 'only materials unclamped');
  near(readLevers(applyLevers(p, up.settings, { noClamp })).baseMuCp, 22.8, 1e-9, 'applied unclamped');
  near(readLevers(applyLevers(p, up.settings)).baseMuCp, 20, 1e-9, 'clamped by default');
  const c = list.find((q) => q.tag === 'corner top withdraw +10% & viscosity +20%');
  near(c.settings.topWithdraw, +(st.topWithdraw * 1.1).toPrecision(3), 1e-12, 'corner withdraw');
  near(c.settings.topMuCp, +(st.topMuCp * 1.2).toPrecision(3), 1e-12, 'corner viscosity');
  return `${list.length} perturbations`;
});

test('optimizer robust objective: worst stack CoV over the pump+lot corners, build target on the nominal run only', () => {
  const st = { ...readLevers(getPreset('saiccs_pud_ha')), baseMuCp: 10, topWithdraw: 9.5 };
  const cs = robustCornerSettings(st);
  assert(cs.length === ROBUST_CORNERS.length && cs.map((c) => c.tag).join() === 'top thick,top thin,base thick,base thin', 'four corners');
  near(cs[0].settings.topWithdraw, 10, 1e-12, 'pump clamped to the 10 mL/min machine limit');
  near(cs[0].settings.topMuCp, +(st.topMuCp * 1.2).toPrecision(3), 1e-12, 'lot +20%');
  near(cs[2].settings.baseMuCp, 12, 1e-12, 'base lot +20% (may leave the search range)');
  near(cs[3].settings.baseWithdraw, +(st.baseWithdraw * 0.9).toPrecision(3), 1e-12, 'base pump −10%');
  assert(cs[0].settings.baseWithdraw === st.baseWithdraw, 'a corner only moves its own coat');
  const S = (cov, v = {}) => { const vio = { baseCure: 0, topCure: 0, coverage: 0, baseWet: 0, pool: 0, stackThin: 0, ...v }; let pen = 0; const W = { baseCure: 3, topCure: 3, coverage: 10, baseWet: 1, pool: 0.5, stackThin: 2 }; for (const k in vio) pen += W[k] * vio[k]; return { stackCov: cov, violations: vio, feasible: pen === 0, score: cov + pen }; };
  const a = robustScore(S(0.15), [S(0.19), S(0.14, { stackThin: 0.08 }), S(0.17), S(0.16, { stackThin: 0.05 })]);
  assert(Math.abs(a.score - 0.19) < 1e-12 && a.worstIndex === 0 && a.feasibleAll, 'thin corners are not penalised for build; worst corner sets the score');
  const b = robustScore(S(0.15, { stackThin: 0.1 }), [S(0.12), S(0.12), S(0.12), S(0.12)]);
  assert(Math.abs(b.score - (0.15 + 0.2)) < 1e-12 && b.worstIndex === -1 && !b.feasibleAll, 'nominal build shortfall is penalised');
  const c = robustScore(S(0.15), [S(0.16, { topCure: 0.05 }), S(0.12), S(0.12), S(0.12)]);
  assert(Math.abs(c.score - (0.16 + 0.15)) < 1e-12 && !c.feasibleAll, 'an under-cured corner is penalised');
  return 'corners and aggregation as specified';
});

run();
