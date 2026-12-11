import { test, assert, near, run } from './harness.mjs';
import { simulate, makeContext, withDefaults, mlMinToUlS } from '../src/core/processes.js';
import { brethertonFilm, dipFilmOuter, viscosity } from '../src/core/physics.js';
import { COATINGS, SUBSTRATES, contactAngleOWRK, coatFilmSurface, resolveTopcoat } from '../src/core/materials.js';
import { getPreset } from '../src/core/presets.js';
import { frameLiquid, autoMagnifier, drawnBoreFraction } from '../src/core/drawn.js';
import { fitParameter } from '../src/core/calibrate.js';
import { scoreTwoCoat, readLevers, OPT_LEVERS, applyLevers, robustPerturbations, robustCornerSettings } from '../src/core/optimize.js';

const oil = { mu0: 0.1, evap0: 0, solids: 1, phiMax: 1, thick: 0, cure: { model: 'none' } };

test('dip (coupon): film at the bath line matches Landau–Levich', () => {
  const U = 1; // mm/s
  const spec = {
    geometry: { type: 'coupon', length: 20, width: 6 }, substrate: 'pp', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 100, nphi: 6 }, stages: [{ type: 'dip', speed: U, dwell: 0, drainAfter: 0, tilt: 0 }], framesPerStage: 40,
  };
  const r = simulate(spec);
  // the frame at ~60% of withdrawal: the cells just above the bath line were just deposited
  const c = { ...COATINGS.silicone_oil_350, ...oil };
  const hLLD = dipFilmOuter(0.1, U * 1e-3, (c.d + c.p) * 1e-3, c.rho, Infinity);
  const fr = r.frames.find((f) => f.aux.bath > 0.012);
  const i = Math.floor(fr.aux.bath / (20e-3 / 100)) - 2;
  const h = fr.h[i * 6 + 3];
  near(h, hLLD, 0.1, 'film just above the bath');
  return `h = ${(h * 1e6).toFixed(1)} µm vs LLD ${(hLLD * 1e6).toFixed(1)} µm`;
});

test('dip speed ramp: film at the bath line follows LLD for the local speed; slowing down evens out a draining film', () => {
  const c = { ...COATINGS.silicone_oil_350, ...oil };
  const gam = (c.d + c.p) * 1e-3;
  const mk = (stage) => simulate({
    geometry: { type: 'coupon', length: 20, width: 6 }, substrate: 'pp', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 100, nphi: 6 }, stages: [{ type: 'dip', dwell: 0, drainAfter: 30, tilt: 0, ...stage }], framesPerStage: 60,
  });
  const ramp = mk({ mode: 'ramp', speed: 3, speedEnd: 0.5 });
  const out = [];
  for (const target of [0.006, 0.016]) {
    const fr = ramp.frames.find((f) => f.aux.bath > target && f.aux.withdraw);
    const i = Math.floor(fr.aux.bath / (20e-3 / 100)) - 2;
    const s = (i + 0.5) * 0.2e-3;
    const hL = dipFilmOuter(0.1, (3 + (0.5 - 3) * (s / 0.02)) * 1e-3, gam, c.rho, Infinity);
    near(fr.h[i * 6 + 3], hL, 0.12, `film at ${(s * 1e3).toFixed(1)} mm`);
    out.push(`${(s * 1e3).toFixed(0)} mm: ${(fr.h[i * 6 + 3] * 1e6).toFixed(1)}/${(hL * 1e6).toFixed(1)} µm`);
  }
  // fast-setting coating (no time to drain): the dry film keeps the local speed^(2/3) law
  const dry = (coating, stage) => {
    const r = simulate({ geometry: { type: 'coupon', length: 20, width: 6 }, substrate: 'glass', coating, grid: { ns: 100, nphi: 6 }, stages: [{ type: 'dip', dwell: 0, drainAfter: 60, tilt: 0, ...stage }] });
    const m = r.frames[r.frames.length - 1].m;
    return { at: (smm) => m[Math.floor(smm / 0.2) * 6 + 3], cov: r.metrics.dry.cov };
  };
  const rampS = { mode: 'ramp', speed: 2.5, speedEnd: 0.6 };
  const fast = dry('silicone_disp', rampS);
  const v = (smm) => 2.5 + (0.6 - 2.5) * ((Math.floor(smm / 0.2) + 0.5) * 0.2 / 20);
  const want = Math.pow(v(15) / v(5), 2 / 3), got = fast.at(15) / fast.at(5);
  near(got, want, 0.12, 'dry 15 mm / 5 mm ratio');
  // drying while draining (PU/THF): a gentle slow-down evens out the drainage gradient
  const cConst = dry('pu_thf', { speed: 1.5 }).cov, cRamp = dry('pu_thf', rampS).cov;
  assert(cRamp < 0.9 * cConst, `ramp should improve uniformity: CoV ${(cRamp * 100).toFixed(0)}% vs ${(cConst * 100).toFixed(0)}%`);
  return out.join(', ') + `; set-before-drain ratio ${got.toFixed(2)} vs (v15/v5)^2/3 ${want.toFixed(2)}; PU/THF CoV ${(cConst * 100).toFixed(0)}% → ${(cRamp * 100).toFixed(0)}%`;
});

test('vacuum withdraw leaves the Bretherton film for the controlled meniscus speed', () => {
  const spec = {
    geometry: { type: 'catheter', length: 30, od: 2, id: 1.2 }, surface: 'inner', substrate: 'pebax', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 90, nphi: 16 },
    stages: [{ type: 'vacuum', pressureKpa: 20, fillLengthMm: 30, fromEnd: 'start', direction: 'through', maxSpeedMmS: 4, airTime: 0, tilt: 90 }],
  };
  const r = simulate(spec);
  const gamma = (COATINGS.silicone_oil_350.d + COATINGS.silicone_oil_350.p) * 1e-3;
  const hB = brethertonFilm(0.6e-3, 0.1, 4e-3, gamma);
  near(r.metrics.wet.mean * 1e-6, hB, 0.15, 'mean wet film');
  return `mean ${r.metrics.wet.mean.toFixed(1)} µm vs Bretherton ${(hB * 1e6).toFixed(1)} µm`;
});

test('narrow wetting lumen holds its liquid column after dip (capillary rise)', () => {
  const spec = {
    geometry: { type: 'catheter', length: 20, od: 0.6, id: 0.3 }, surface: 'inner', substrate: 'glass', coating: 'water',
    grid: { ns: 60, nphi: 12 }, stages: [{ type: 'dip', speed: 2, dwell: 0, drainAfter: 2, tilt: 0 }],
  };
  const r = simulate(spec);
  assert(r.warnings.some((w) => /Capillary forces hold/.test(w)), 'expected capillary hold warning, got ' + JSON.stringify(r.warnings));
  assert(r.metrics.groups.jurinHeight_mm > 20, 'Jurin height should exceed the part length');
  // a weak air jet cannot clear it, a strong one can
  const weak = simulate({ ...spec, stages: [...spec.stages, { type: 'airflow', duration: 3, airFlowScfh: 0.5, nozzleDiaMm: 2, fromEnd: 'start', tilt: 0 }] });
  assert(weak.warnings.some((w) => /still held/.test(w)), 'weak air should fail to clear: ' + weak.warnings.join('; '));
  const strong = simulate({ ...spec, stages: [...spec.stages, { type: 'airflow', duration: 3, airFlowScfh: 40, nozzleDiaMm: 1, fromEnd: 'start', tilt: 0 }] });
  assert(!strong.warnings.some((w) => /still held/.test(w)), 'strong air should clear: ' + strong.warnings.join('; '));
  return `Jurin height ${r.metrics.groups.jurinHeight_mm.toFixed(0)} mm; 40 SCFH clears it, 0.5 SCFH does not`;
});

test('wide lumen drains after dip and leaves a thin film', () => {
  const spec = {
    geometry: { type: 'catheter', length: 40, od: 5, id: 4 }, surface: 'inner', substrate: 'pp', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 80, nphi: 16 }, stages: [{ type: 'dip', speed: 2, dwell: 0, drainAfter: 2, tilt: 0 }], metrics: { zone: [0, 34] },
  };
  const r = simulate(spec);
  // only a short plug about one capillary-rise height long may stay at the bottom end
  const jur = r.metrics.groups.jurinHeight_mm;
  const w = r.warnings.find((x) => /Capillary forces hold/.test(x));
  const held = w ? parseFloat(w.match(/a ([\d.]+) mm/)[1]) : 0;
  assert(held <= jur * 1.2 + 1, `retained ${held} mm > Jurin ${jur.toFixed(1)} mm`);
  assert(r.metrics.wet.mean < 200, 'drained film should be thin, got ' + r.metrics.wet.mean);
  return `drained film ${r.metrics.wet.mean.toFixed(1)} µm; ${held.toFixed(1)} mm plug retained (Jurin ${jur.toFixed(1)} mm)`;
});

test('evaporation conserves solids: dry film = wet film × solids', () => {
  const spec = {
    geometry: { type: 'coupon', length: 10, width: 10 }, substrate: 'glass', coating: 'pu_thf',
    grid: { ns: 40, nphi: 8 },
    stages: [{ type: 'drip', mode: 'drops', dropUl: 2, count: 1, startMm: 5, endMm: 5, tilt: 90, drainAfter: 1 }, { type: 'dwell', duration: 400, tilt: 90, tempC: 40, ambientAir: 1 }],
  };
  const r = simulate(spec);
  const mb = r.metrics.massBalance;
  const c = COATINGS.pu_thf;
  near(mb.solids_uL, mb.deposited_uL * c.solids, 0.02, 'solids volume');
  assert(r.history[r.history.length - 1].phi > 0.9 * c.phiMax, 'film should be dry');
  return `solids ${mb.solids_uL.toFixed(4)} µL of ${(mb.deposited_uL * c.solids).toFixed(4)} µL`;
});

test('spray deposits no more than the transfer-efficient flow', () => {
  const spec = {
    geometry: { type: 'catheter', length: 40, od: 3, id: 2 }, surface: 'outer', substrate: 'tpu', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 80, nphi: 24 },
    stages: [{ type: 'spray', flowMlMin: 1, transferEff: 0.5, standoffMm: 30, coneDeg: 20, traverseMmS: 20, passes: 2, startMm: 0, endMm: 40, nozzles: 3, tilt: 90, inFlightEvapPct: 0, drainAfter: 0 }],
  };
  const r = simulate(spec);
  const sprayed = (1e3 / 60) * 0.5 * 4; // µL: flow × TE × time (2 passes × 2 s)
  const dep = r.metrics.massBalance.deposited_uL;
  assert(dep <= sprayed * 1.02 && dep > 0.2 * sprayed, `deposited ${dep.toFixed(2)} of ${sprayed.toFixed(2)} µL`);
  near(r.metrics.massBalance.film_uL, dep, 0.02, 'film volume vs deposited');
  return `captured ${(dep / sprayed * 100).toFixed(0)}% of the spray`;
});

test('plasma lowers the contact angle and decays inside a lumen', () => {
  const spec = { geometry: { type: 'catheter', length: 40, od: 3, id: 2 }, surface: 'inner', substrate: 'pp', coating: 'water', grid: { ns: 40, nphi: 8 }, stages: [] };
  const ctx = makeContext(spec);
  const before = ctx.thetaField[20 * 8];
  const r = simulate({ ...spec, stages: [{ type: 'plasma', duration: 20, power: 1, penetrationMm: 5, fromEnd: 'start', holdMinutes: 0 }] });
  const end = r.theta[0], mid = r.theta[20 * 8], far = r.theta[39 * 8];
  assert(end < before - 0.5, 'treated end angle should drop a lot');
  assert(end < mid && mid <= far + 1e-9, 'activation should decay with depth');
  return `water on PP: ${(before * 57.3).toFixed(0)}° → ${(end * 57.3).toFixed(0)}° at the treated end, ${(far * 57.3).toFixed(0)}° at the far end`;
});

test('UV cure follows first-order dose kinetics', () => {
  const spec = {
    geometry: { type: 'coupon', length: 10, width: 10 }, substrate: 'glass', coating: 'acrylate_uv', grid: { ns: 20, nphi: 6 },
    stages: [{ type: 'drip', mode: 'drops', dropUl: 1, count: 1, startMm: 5, endMm: 5, tilt: 90, drainAfter: 0.5 }, { type: 'cure', mode: 'uv', duration: 5, uvIntensity: 100, tilt: 90 }],
  };
  const r = simulate(spec);
  const expected = 1 - Math.exp(-COATINGS.acrylate_uv.cure.kUV * 5);
  near(r.metrics.cureMean, expected, 0.03, 'degree of cure');
  return `α = ${r.metrics.cureMean.toFixed(3)} vs ${expected.toFixed(3)}`;
});

test('viscosity rises with solids and diverges at gelation', () => {
  const c = COATINGS.pvp_water;
  const m0 = viscosity(c, c.solids, 0, 298.15), m1 = viscosity(c, 0.5, 0, 298.15), mg = viscosity(c, c.solids, 0.299, 298.15);
  assert(m1 > 10 * m0, 'solids thickening');
  assert(mg > 100 * m0, 'gelation');
  assert(viscosity(c, c.solids, 0, 350) < m0, 'temperature thinning');
});

test('oven cure includes part heat-up lag (HA thermal crosslink)', () => {
  const tau = 40, Toven = 110 + 273.15, dur = 600;
  const spec = {
    geometry: { type: 'coupon', length: 10, width: 10 }, substrate: 'glass', coating: 'ha_thermal', coatingOverrides: { evap0: 0 }, heatUpSeconds: tau,
    grid: { ns: 20, nphi: 6 },
    stages: [{ type: 'drip', mode: 'drops', dropUl: 1, count: 1, startMm: 5, endMm: 5, tilt: 90, drainAfter: 0.5 }, { type: 'cure', mode: 'thermal', duration: dur, tempC: 110, tilt: 90 }],
  };
  const r = simulate(spec);
  const c = COATINGS.ha_thermal.cure;
  // integrate k(T(t)) with T(t) = Toven - (Toven - 298.15) exp(-t/tau)
  let I = 0; const n = 6000;
  for (let q = 0; q < n; q++) { const t = (q + 0.5) * dur / n; const T = Toven - (Toven - 298.15) * Math.exp(-t / tau); I += c.A1 * Math.exp(-c.Ea1 * 1000 / (8.314 * T)) * dur / n; }
  const expected = 1 - Math.exp(-I);
  near(r.metrics.cureMean, expected, 0.03, 'degree of cure');
  const noLag = 1 - Math.exp(-c.A1 * Math.exp(-c.Ea1 * 1000 / (8.314 * Toven)) * dur);
  return `α = ${r.metrics.cureMean.toFixed(3)} vs ${expected.toFixed(3)} with lag (${noLag.toFixed(3)} if instant)`;
});

test('heated down-draft heats the lumen from the inlet and cures it', () => {
  const spec = {
    geometry: { type: 'catheter', length: 40, od: 3, id: 2 }, surface: 'inner', substrate: 'pp', coating: 'ha_thermal', heatUpSeconds: 20,
    grid: { ns: 40, nphi: 12 },
    stages: [{ type: 'drip', mode: 'bead', lines: 4, startMm: 38, endMm: 2, beadUlS: 2, needleMmS: 5, tilt: 0, drainAfter: 1 },
             { type: 'airflow', duration: 300, airFlowScfh: 30, airTempC: 60, fromEnd: 'start', tilt: 0 }],
  };
  const ctxT = [];
  const r = simulate(spec, { onStepDebug: (fs) => { if (fs.t > 300) ctxT[0] = [fs.Tf[0], fs.Tf[fs.Tf.length - 1]]; } });
  const [Tin, Tout] = ctxT[0];
  assert(Tin > 330 && Tin <= 333.2, 'inlet wall should approach the jet temperature, got ' + (Tin - 273.15).toFixed(1));
  assert(Tout < Tin, 'outlet cooler than inlet');
  const fr = r.frames[r.frames.length - 1], Nj = 12;
  const aIn = fr.alpha[2 * Nj], aOut = fr.alpha[37 * Nj];
  assert(aIn > 0.5 && aIn > 1.3 * aOut, `cure should be high at the inlet and fall downstream (${aIn.toFixed(2)} vs ${aOut.toFixed(2)})`);
  return `wall ${(Tin - 273.15).toFixed(0)} °C at inlet, ${(Tout - 273.15).toFixed(0)} °C at outlet; cure ${(aIn * 100).toFixed(0)}% → ${(aOut * 100).toFixed(0)}%`;
});

test('horizontal cross-jet strips excess liquid near the chosen opening', () => {
  const mk = (jet) => ({
    geometry: { type: 'catheter', length: 20, od: 4, id: 3 }, surface: 'inner', substrate: 'glass', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 40, nphi: 12 },
    stages: [{ type: 'drip', mode: 'drops', dropUl: 4, count: 1, startMm: 19, endMm: 19, tilt: 90, drainAfter: 0.2 },
             { type: 'airflow', duration: 2, nozzleSpeed: 0, crossJetSpeed: jet, crossJetEnd: 'end', crossJetReachMm: 3, tilt: 90 }],
  });
  const a = simulate(mk(0)), b = simulate(mk(30));
  assert(b.metrics.massBalance.dripped_uL > a.metrics.massBalance.dripped_uL + 0.5, 'jet should remove liquid');
  return `removed ${(b.metrics.massBalance.dripped_uL - a.metrics.massBalance.dripped_uL).toFixed(2)} µL of the 4 µL drop`;
});

test('bevelled tip: no liquid in the cut-away region and mass is conserved', () => {
  const spec = {
    geometry: { type: 'catheter', length: 12, od: 3, id: 2, tipBevelDeg: 45 }, surface: 'inner', substrate: 'glass', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 48, nphi: 16 },
    stages: [{ type: 'drip', mode: 'drops', dropUl: 1, count: 1, startMm: 6, endMm: 6, tilt: 90, drainAfter: 0.2 }, { type: 'dwell', duration: 5, tilt: 90 }],
  };
  const ctx = makeContext(spec);
  const nVoid = ctx.geo.voidMask.reduce((a, b) => a + b, 0);
  assert(nVoid > 0, 'bevel should remove cells');
  const r = simulate(spec);
  const fr = r.frames[r.frames.length - 1];
  for (let k = 0; k < fr.h.length; k++) if (ctx.geo.voidMask[k]) assert(fr.h[k] <= 1.01 * 0.05e-6, 'liquid in void cell');
  const mb = r.metrics.massBalance;
  near(mb.film_uL + mb.dripped_uL, mb.deposited_uL, 0.02, 'volume');
  return `${nVoid} cells cut away by the 45° bevel; volume conserved`;
});

test('liquid collecting in a narrow bore bridges into a plug that the air pushes out', () => {
  const spec = {
    geometry: { type: 'catheter', length: 30, od: 2.4, id: 1.6 }, surface: 'inner', substrate: 'glass', coating: 'silicone_oil_350', coatingOverrides: { ...oil, mu0: 0.05 },
    grid: { ns: 60, nphi: 16 },
    stages: [{ type: 'drip', mode: 'pump', startMm: 10, pumpUlS: 20, pumpVolumeUl: 4, lines: 4, tilt: 0, drainAfter: 2 },
             { type: 'airflow', duration: 5, airFlowScfh: 30, airTempC: 25, nozzleDiaMm: 2, captureFrac: 0.5, fromEnd: 'start', tilt: 0 }],
  };
  const r = simulate(spec);
  assert(r.warnings.some((w) => /bridged the bore/.test(w)), 'expected a plug to form: ' + r.warnings.join('; '));
  assert(!r.warnings.some((w) => /still held/.test(w)), 'air should clear the plug');
  // the plug leaves film all round the bore below the dispense point
  const c = r.metrics.circ.mean, mn = Math.min(...c), mx = Math.max(...c);
  assert(mn > 0.2 * mx, `film should go all the way round (min ${mn.toFixed(2)}, max ${mx.toFixed(2)})`);
  return `plug formed and cleared; film around the bore ${mn.toFixed(1)}–${mx.toFixed(1)} µm`;
});

test('blow-off jets aligned with the bevel spare the bevel-face film; misaligned jets thin it', () => {
  const mk = (ang) => ({
    geometry: { type: 'catheter', length: 10, od: 3, id: 2, tipBevelDeg: 45 }, surface: 'outer', substrate: 'glass', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 40, nphi: 16 },
    stages: [{ type: 'dip', speed: 1, dwell: 0, drainAfter: 0, tilt: 0 },
             { type: 'airflow', duration: 40, nozzleSpeed: 0, crossJetSpeed: 25, crossJetEnd: 'end', crossJetReachMm: 1.5, crossJetAngleDeg: ang, tilt: 0 }],
    metrics: { zone: [8, 10] },
  });
  const a = simulate(mk(0)), b = simulate(mk(40));
  assert(b.metrics.wet.mean < 0.9 * a.metrics.wet.mean, `misaligned should thin the bevel film (${b.metrics.wet.mean.toFixed(1)} vs ${a.metrics.wet.mean.toFixed(1)} µm)`);
  return `bevel-zone film ${a.metrics.wet.mean.toFixed(1)} µm aligned vs ${b.metrics.wet.mean.toFixed(1)} µm at 40° misalignment`;
});

test('fill pump rates in mL/min (SAICCS 0–10 mL/min): old µL/s setups convert; film follows Bretherton–Aussillous–Quéré up to 10 mL/min', () => {
  const base = (stage) => ({
    geometry: { type: 'catheter', length: 30, od: 3, id: 2 }, surface: 'inner', substrate: 'glass', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 60, nphi: 16 }, stages: [{ type: 'fill', fillFrom: 'start', primeS: 2, dwellS: 5, airTime: 0, tilt: 0, ...stage }], metrics: { zone: [3, 27] },
  });
  // 1) an old setup in µL/s and the same rates in mL/min give the same run
  const a = simulate(base({ fillUlS: 20, withdrawUlS: 10 })), b = simulate(base({ fillMlMin: 1.2, withdrawMlMin: 0.6 }));
  near(a.metrics.wet.mean, b.metrics.wet.mean, 1e-12, 'µL/s vs mL/min');
  const w = withDefaults({ type: 'fill', withdrawUlS: 50 }, { type: 'iol_cartridge' });
  near(w.withdrawMlMin, 3, 1e-12, '50 µL/s = 3 mL/min'); assert(w.withdrawUlS === undefined && w.fillMlMin === 1.2, 'defaults in mL/min');
  // 2) at the top of the SAICCS range the meniscus is fast (Ca ~ 0.1–1) and the film follows the
  //    saturating Bretherton/Aussillous–Quéré law h/R = 1.34Ca^⅔/(1 + 2.5·1.34Ca^⅔)
  const out = [];
  for (const q of [1, 10]) {
    const r = simulate(base({ fillMlMin: 10, withdrawMlMin: q })), U = (mlMinToUlS(q) * 1e-9) / (Math.PI * 1e-6);
    const gam = (COATINGS.silicone_oil_350.d + COATINGS.silicone_oil_350.p) * 1e-3, hB = brethertonFilm(1e-3, 0.1, U, gam);
    assert(r.metrics.coverage > 0.999, 'whole bore coated');
    near(r.metrics.wet.mean * 1e-6, hB, 0.15, `film at ${q} mL/min`);
    out.push(`${q} mL/min: Ca ${(0.1 * U / gam).toFixed(3)}, film ${r.metrics.wet.mean.toFixed(1)} µm vs ${(hB * 1e6).toFixed(1)} µm`);
  }
  return out.join('; ');
});

test('fill, dwell & withdraw: pump-set meniscus speed gives the Bretherton film everywhere', () => {
  const Q = 10; // µL/s
  const spec = {
    geometry: { type: 'catheter', length: 30, od: 3, id: 2 }, surface: 'inner', substrate: 'glass', coating: 'silicone_oil_350', coatingOverrides: oil,
    grid: { ns: 60, nphi: 16 },
    stages: [{ type: 'fill', fillFrom: 'start', primeS: 2, fillUlS: 20, dwellS: 5, withdrawUlS: Q, airTime: 0, tilt: 0 }],
    metrics: { zone: [3, 27] },
  };
  const r = simulate(spec);
  const A = Math.PI * 1e-6, U = (Q * 1e-9) / A;
  const hB = brethertonFilm(1e-3, 0.1, U, (COATINGS.silicone_oil_350.d + COATINGS.silicone_oil_350.p) * 1e-3);
  assert(r.metrics.coverage > 0.999, 'whole bore should be coated');
  near(r.metrics.wet.mean * 1e-6, hB, 0.12, 'film thickness');
  return `meniscus ${(U * 1e3).toFixed(2)} mm/s → film ${r.metrics.wet.mean.toFixed(1)} µm vs Bretherton ${(hB * 1e6).toFixed(1)} µm, coverage 100%`;
});

test('two-coat process: the basecoat is frozen as its own layer and the topcoat lays its own Bretherton film on it', () => {
  // base: a thin non-volatile oil (50 cP); top: 300 cP; both laid by the same pumped withdraw
  const Q = 10, base = { ...oil, mu0: 0.05 }, topOv = { ...oil, mu0: 0.3, d: 24, p: 6 };
  const fillSt = (coat) => ({ type: 'fill', coat, fillFrom: 'start', primeS: 2, fillUlS: 20, dwellS: 5, withdrawUlS: Q, airTime: 0, tilt: 0 });
  const mk = (stages, top = true) => ({
    geometry: { type: 'catheter', length: 30, od: 3, id: 2 }, surface: 'inner', substrate: 'glass', coating: 'silicone_oil_350', coatingOverrides: base,
    ...(top ? { topcoat: { coating: 'silicone_oil_350', coatingOverrides: topOv } } : {}),
    grid: { ns: 60, nphi: 16 }, stages, metrics: { zone: [3, 27] },
  });
  const two = simulate(mk([fillSt('base'), { type: 'dwell', duration: 2, tilt: 0 }, fillSt('top')]));
  const one = simulate(mk([fillSt('base'), { type: 'dwell', duration: 2, tilt: 0 }], false));
  const A = Math.PI * 1e-6, U = (Q * 1e-9) / A, gam = (c) => (c.d + c.p) * 1e-3;
  const cTop = { ...COATINGS.silicone_oil_350, ...topOv };
  const hBase = brethertonFilm(1e-3, base.mu0, U, gam(COATINGS.silicone_oil_350)), hTop = brethertonFilm(1e-3, topOv.mu0, U, gam(cTop));
  const [Lb, Lt] = two.metrics.layers;
  assert(Lb.role === 'base' && Lt.role === 'top', 'two layers reported');
  // the frozen basecoat is exactly what a base-only run leaves at that moment
  assert(two.layers[0].dry.every((v, k) => Math.abs(v - Math.max(0, one.frames[one.frames.length - 1].m[k])) <= 1e-12 + 1e-6 * v), 'frozen basecoat = base-only run');
  near(Lb.dry.mean, one.metrics.dry.mean, 1e-9, 'basecoat metrics');
  near(Lb.dry.mean * 1e-6, hBase, 0.12, 'basecoat film (Bretherton, 50 cP)');
  near(two.metrics.wet.mean * 1e-6, hTop, 0.12, 'topcoat film (Bretherton, 300 cP)');
  near(two.metrics.totalDryMean, Lb.dry.mean + Lt.dry.mean, 1e-12, 'total stack');
  // the stack field's zone statistics (Float32 per-cell fields): means add over the same cells and weights
  near(two.metrics.stack.mean, Lb.dry.mean + Lt.dry.mean, 1e-6, 'stack field mean = base + top');
  near(two.metrics.layerStats[1].cov, Lt.dry.cov, 1e-5, 'top-layer zone statistics match the run metrics');
  assert(Array.isArray(two.metrics.pools), 'pool log reported');
  // the topcoat wets the basecoat film, not the glass
  const thTop = contactAngleOWRK(coatFilmSurface(COATINGS.silicone_oil_350), resolveTopcoat(mk([])));
  near(two.theta[two.geometry.Nj * 30], Math.max(thTop, 0.0175), 1e-6, 'topcoat contact angle on the basecoat');
  // frames say which coat is on the part; the topcoat mass balance starts at the switch
  const firstTop = two.frames.findIndex((f) => f.layer === 1);
  assert(firstTop > 0 && two.frames.slice(firstTop).every((f) => f.layer === 1) && two.frames.slice(0, firstTop).every((f) => f.layer === 0), 'frame layers');
  near(two.metrics.massBalance.deposited_uL, one.metrics.massBalance.deposited_uL, 1e-9, 'topcoat pumped volume counted from the switch (not base + top)');
  return `base ${Lb.dry.mean.toFixed(1)} µm vs Bretherton ${(hBase * 1e6).toFixed(1)} µm; top ${(two.metrics.wet.mean).toFixed(1)} µm vs ${(hTop * 1e6).toFixed(1)} µm; topcoat θ on the base ${(thTop * 180 / Math.PI).toFixed(0)}° (on glass ${(contactAngleOWRK(SUBSTRATES.glass, cTop) * 180 / Math.PI).toFixed(0)}°)`;
});

test('mass balance closes: pumped = evaporated + pumped out/dripped + left on the part (SAICCS fill/withdraw, two-coat, vacuum)', () => {
  // every step (outside the fill/dwell, whose column is held by the pump) the books must close,
  // including the column still in the bore. Before v0.24.4 the film draining back into the
  // withdrawn column vanished (~2.1 µL per SAICCS fill) and the vacuum stage booked nothing.
  const out = [];
  for (const id of ['saiccs_ha_heated', 'saiccs_pud_ha', 'cartridge_vacuum']) {
    let worst = 0;
    const colV = (ctx) => [ctx._fill && ctx._fill.plug, ctx.plug, ctx._plug].reduce((v, p) => v + (p && !p.done ? p.V : 0), 0);
    const r = simulate(getPreset(id), { onStepDebug(s, ctx) {
      const F = ctx._fill;
      if (F && ['prime', 'fill', 'dwell'].includes(F.phase)) return;
      const S = ctx.fs.stats;
      worst = Math.max(worst, Math.abs(S.deposited - S.evaporated - S.dripped - ctx.fs.volume() - colV(ctx)) * 1e9);
    } });
    const m = r.metrics.massBalance;
    const gap = m.deposited_uL - m.evaporated_uL - m.dripped_uL - m.film_uL;
    assert(m.deposited_uL > 100, `${id}: the pumped column is booked (${m.deposited_uL.toFixed(1)} µL)`);
    assert(Math.abs(gap) < 1e-4 * m.deposited_uL, `${id}: final gap ${gap.toFixed(3)} µL of ${m.deposited_uL.toFixed(0)} µL`);
    assert(worst < 1e-3 * m.deposited_uL, `${id}: worst gap during the run ${worst.toFixed(3)} µL`);
    out.push(`${id} gap ${gap.toFixed(3)} µL (worst ${worst.toFixed(3)}) of ${m.deposited_uL.toFixed(0)} µL`);
  }
  return out.join('; ');
});

test('coating draining to a bevelled tip pools there; bevel jets above the capillary hold blow it out', () => {
  const mk = (jet) => ({
    geometry: { type: 'catheter', length: 20, od: 2.2, id: 1.4, tipBevelDeg: 45 }, surface: 'inner', substrate: 'glass', coating: 'silicone_oil_350', coatingOverrides: { ...oil, mu0: 0.05 },
    grid: { ns: 60, nphi: 16 },
    stages: [{ type: 'drip', mode: 'pump', startMm: 8, pumpUlS: 10, pumpVolumeUl: 3, lines: 4, tilt: 0, drainAfter: 20 },
             { type: 'airflow', duration: 2, nozzleSpeed: 0, crossJetSpeed: jet, crossJetEnd: 'end', crossJetReachMm: 1.5, tilt: 0 }],
  });
  const held = simulate(mk(5)), blown = simulate(mk(30));
  const pooled = held.metrics.defects.find((d) => /pooled at the tip/.test(d.title));
  assert(pooled, 'expected a tip pool with weak jets: ' + held.warnings.join('; '));
  assert(!blown.metrics.defects.some((d) => /pooled at the tip/.test(d.title)), 'strong jets should clear the pool');
  near(held.metrics.massBalance.film_uL + held.metrics.massBalance.dripped_uL, 3, 0.03, 'volume (held)');
  return `${pooled.detail.split(' collected')[0]} held at 5 m/s; cleared at 30 m/s`;
});

test('3D view draws the simulated liquid volume in every frame (SAICCS fill/withdraw/HACS, lumen dip)', () => {
  const out = [];
  for (const id of ['saiccs_ha_heated', 'catheter_lumen_dip', 'saiccs_pud_ha']) {
    const spec = getPreset(id), res = simulate(spec), hp = (spec.precursorUm || 0.05) * 1e-6;
    let worst = 0, n = 0, kinds = new Set();
    // the view draws the menisci with the run's contact angle at the tip (near 0° for HA on
    // plasma-treated PP, so the meniscus is deep and pins at the proximal rim when the bore is full)
    const g = res.geometry; let th = 0, c = 0;
    for (let j = 0; j < g.Nj; j++) { const k = (g.Ni - 1) * g.Nj + j; if (!g.voidMask[k]) { th += res.theta[k]; c++; } }
    for (const theta of [0.5, c ? th / c : 0.5]) for (const fr of res.frames) {
      const L = frameLiquid(res.geometry, fr, hp, theta);
      if (fr.aux.held) kinds.add(fr.aux.held.kind);
      if (!(L.expected > 1e-12)) continue;
      n++;
      const e = (L.drawn - L.expected) / L.expected;
      if (Math.abs(e) > Math.abs(worst)) worst = e;
    }
    assert(Math.abs(worst) < 0.012, `${id}: drawn volume off by ${(worst * 100).toFixed(2)}%`);
    // the solids moved with the liquid: none created or destroyed by clipping (was +0.72 µL on the heated run)
    const clip = res.stats.solidsClipGain + res.stats.solidsClipLoss, sol = res.metrics.massBalance.solids_uL * 1e-9;
    assert(clip < 1e-3 * sol, `${id}: solids clipping ${(clip * 1e9).toFixed(4)} µL vs ${(sol * 1e9).toFixed(3)} µL of solids`);
    out.push(`${id} ${n} frames, worst ${(worst * 100).toFixed(2)}% (${[...kinds].join('/')}), solids clipping ${(clip * 1e9).toExponential(1)} µL`);
  }
  return out.join('; ');
});

test('3D view auto magnifier: a drained bore is drawn open (thick nozzle films no longer drawn flooded)', () => {
  // rule: outside tubes / coupons the 95th percentile film/radius is drawn at 1/3 of the radius;
  // in a bore the 99.9th percentile at 0.25 (t = 1 − √0.5 ≈ 0.29 of a round bore), never below ×1
  const geoOf = (surface) => ({ Nj: 4, A: [1e-3, 1e-3], B: [1e-3, 1e-3], surface, flat: false });
  const h = Float64Array.from({ length: 1000 }, (_, k) => 1e-9 + (k / 999) * 1e-4); // film/r 0 → 0.1, every other cell sampled
  for (const [surf, pct, target] of [['outer', 0.95, 0.33], ['inner', 0.999, 0.25]]) {
    const m = autoMagnifier({ ...geoOf(surf), A: new Array(250).fill(1e-3), B: new Array(250).fill(1e-3) }, [{ h }], 1e-9);
    near(m.ratio, pct * 0.1, 0.01, `${surf}: sampled percentile`);
    near(m.e, target / (pct * 0.1), 0.01, `${surf}: magnifier`);
  }
  const thick = autoMagnifier({ ...geoOf('inner'), A: new Array(250).fill(1e-3), B: new Array(250).fill(1e-3) }, [{ h: new Float64Array(1000).fill(6e-4) }], 1e-9);
  assert(thick.e === 1, 'never below true scale');
  // the SAICCS cartridges: away from the bevel zone (last 2 mm) the drawn film never takes up more
  // than 40% of the bore section in any frame; the old rule (95th percentile at 1/3) drew the
  // drained nozzle flooded to the axis
  const out = [];
  for (const id of ['saiccs_ha_heated', 'cartridge_vacuum']) {
    const spec = getPreset(id), res = simulate(spec), hp = (spec.precursorUm || 0.05) * 1e-6, g = res.geometry;
    const m = autoMagnifier(g, res.frames, hp);
    let rr = []; const step = Math.max(1, Math.floor(res.frames.length / 40));
    for (let q = 0; q < res.frames.length; q += step) { const f = res.frames[q]; for (let k = 0; k < f.h.length; k += 2) { if ((f.mask && f.mask[k] === 1) || f.h[k] <= 5 * hp) continue; const i = Math.floor(k / g.Nj); rr.push((f.h[k] - hp) / Math.min(g.A[i], g.B[i])); } }
    rr.sort((x, y) => x - y); const eOld = Math.max(1, 0.33 / rr[Math.floor(0.95 * (rr.length - 1))]);
    let w = 0, wOld = 0;
    for (const fr of res.frames) for (let i = 0; i < g.Ni; i++) {
      if (g.s[i] > g.L - 2e-3) continue;
      w = Math.max(w, drawnBoreFraction(g, fr, hp, m.e, i)); wOld = Math.max(wOld, drawnBoreFraction(g, fr, hp, eOld, i));
    }
    assert(w < 0.4, `${id}: drawn film fills ${(w * 100).toFixed(0)}% of a bore section at ×${m.e.toFixed(2)}`);
    out.push(`${id} ×${m.e.toFixed(2)} fills ≤ ${(w * 100).toFixed(0)}% of the bore (old ×${eOld.toFixed(2)}: ${(wOld * 100).toFixed(0)}%)`);
  }
  return out.join('; ');
});

test('calibration: fitting the dip speed to a measured film recovers the speed that made it (coupon, LLD regime)', async () => {
  const base = getPreset('coupon_lld');
  const runAt = (v) => { const s = JSON.parse(JSON.stringify(base)); s.stages[0].speed = v; s.framesPerStage = 1; return simulate(s).metrics.dry.mean; };
  // "measurement": the film the preset makes at 1 mm/s; search 0.2–5 mm/s for it
  const measured = runAt(1);
  const r = await fitParameter({ lo: 0.2, hi: 5, target: measured, evaluate: runAt });
  assert(r.status === 'converged' && r.runs <= 6, `${r.status} after ${r.runs} runs`);
  near(r.x, 1, 0.025, 'recovered dip speed');
  // the sensitivity is the LLD exponent 2/3, lowered a little by drainage during the 10 s drain
  assert(r.slope > 0.5 && r.slope < 0.7, `d ln h / d ln U = ${r.slope}`);
  // and a new target: rerunning at the fitted speed reproduces it
  const r2 = await fitParameter({ lo: 0.2, hi: 5, target: 50, evaluate: runAt });
  near(runAt(r2.x), 50, 0.01, 'film at the fitted speed');
  return `measured ${measured.toFixed(2)} µm → ${r.x.toFixed(3)} mm/s in ${r.runs} runs (h ∝ U^${r.slope.toFixed(2)}, LLD 0.67); 50 µm → ${r2.x.toFixed(3)} mm/s in ${r2.runs} runs`;
});

test('optimized two-coat preset meets the process constraints, is more uniform than the original settings at the same film build and leaves a small tip deposit', () => {
  const opt = getPreset('saiccs_pud_ha'), base = getPreset('saiccs_pud_ha_baseline');
  // every setting inside the owner's machine limits and viscosity ranges
  const L = readLevers(opt);
  for (const [k, v] of Object.entries(L)) assert(v >= OPT_LEVERS[k].lo - 1e-9 && v <= OPT_LEVERS[k].hi + 1e-9, `${k} = ${v} outside ${OPT_LEVERS[k].lo}–${OPT_LEVERS[k].hi} ${OPT_LEVERS[k].unit}`);
  assert(opt.stages.every((st) => !st.rpm), 'nothing rotates');
  const So = scoreTwoCoat(simulate(opt)), Sb = scoreTwoCoat(simulate(base));
  assert(So.baseCure >= 0.9 && So.topCure >= 0.9, `cure ${So.baseCure} / ${So.topCure}`);
  assert(So.coverage >= 0.999, `coverage ${So.coverage}`);
  assert(So.baseWetFrac <= 0.25, `base coat still wet when the top coat goes on (${So.baseWetFrac})`);
  assert(So.poolMaxUl <= 0.3, `tip pool ${So.poolMaxUl} µL`);
  assert(So.feasible, 'feasible');
  assert(!Sb.feasible && Sb.topCure < 0.9, 'the original settings under-cure the top coat');
  assert(Math.abs(So.stackMean / Sb.stackMean - 1) < 0.1, `film build kept: ${So.stackMean} vs ${Sb.stackMean} µm`);
  assert(So.stackCov < Sb.stackCov - 0.05, `stack CoV ${So.stackCov} vs original ${Sb.stackCov}`);
  // tolerance-aware optimum (2026-12-07): 14.8% at the same build (v0.23.0: 16.9%, original 23.7%)
  assert(So.stackCov < 0.16, `stack CoV ${So.stackCov} (optimum 14.8%)`);
  // slow top withdraw (2026-12-04): the HA film is pump-set, not drainage-set, so it no longer
  // thickens toward the tip (original 1.6×, fast-withdraw optimum 1.3×)
  assert(So.stackAxialRatio < 1.2, `axial ratio ${So.stackAxialRatio}`);
  assert(So.cycleS <= Sb.cycleS * 1.05, `cycle ${So.cycleS} s vs ${Sb.cycleS} s`);
  // tip jets at 15 SCFH (2026-12-03) blow the excess off the tip: the deposit just below the
  // evaluation zone stays within ~4× the zone mean (5 SCFH left ~9×; the original ~10×)
  assert(So.tipDepositRatio < 4.5 && So.tipDepositRatio < Sb.tipDepositRatio / 2, `tip deposit ${So.tipDepositRatio}× vs original ${Sb.tipDepositRatio}×`);
  return `tip deposit ${So.tipDepositRatio.toFixed(1)}× (original ${Sb.tipDepositRatio.toFixed(1)}×), stack ${So.stackMean.toFixed(2)} µm CoV ${(So.stackCov * 100).toFixed(1)}% (original ${Sb.stackMean.toFixed(2)} µm, ${(Sb.stackCov * 100).toFixed(1)}%), cure ${(So.baseCure * 100).toFixed(0)}/${(So.topCure * 100).toFixed(0)}% (original ${(Sb.baseCure * 100).toFixed(0)}/${(Sb.topCure * 100).toFixed(0)}%), cycle ${(So.cycleS / 60).toFixed(1)} vs ${(Sb.cycleS / 60).toFixed(1)} min`;
});

test('optimized two-coat preset stays feasible and uniform at all four pump + coating-lot tolerance corners', () => {
  // tolerance-aware optimum (2026-12-07): each coat's withdraw pump ±10% stacked with its lot
  // viscosity ±20% (ROBUST_CORNERS). The worst corner is the thick top coat (faster pump, more
  // viscous HA), which pushes the HA film toward the drainage regime: 16.5% (v0.23.0: 19.1%).
  const opt = getPreset('saiccs_pud_ha');
  const out = [];
  for (const c of robustCornerSettings(readLevers(opt))) {
    const S = scoreTwoCoat(simulate(applyLevers(opt, c.settings, { noClamp: ['baseMuCp', 'topMuCp'] })));
    assert(S.feasible, `${c.tag} infeasible: ${JSON.stringify(S.violations)}`);
    assert(S.stackCov < 0.18, `${c.tag}: stack CoV ${S.stackCov} (study ≤ 16.5%)`);
    assert(S.stackMean > 1.9 && S.stackMean < 2.55, `${c.tag}: film build ${S.stackMean} µm (study 2.00–2.40 µm)`);
    assert(S.stackAxialRatio < 1.25 && S.tipDepositRatio < 4.5, `${c.tag}: axial ${S.stackAxialRatio}×, tip ${S.tipDepositRatio}×`);
    out.push(`${c.tag} ${S.stackMean.toFixed(2)} µm ${(S.stackCov * 100).toFixed(1)}%`);
  }
  return out.join(', ');
});

run();
