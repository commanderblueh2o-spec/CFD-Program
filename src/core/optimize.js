// Process optimization for the two-coat SAICCS process (and any spec with the same stage roles):
// which settings give the most uniform cured film stack while meeting the cure, coverage,
// dryness and tip-pool constraints inside the machine limits.
//
// Every evaluation is a whole-process simulation, so this module is pure bookkeeping: the
// levers (what can be changed, its range and scale), the objective and constraint evaluation
// of a run's metrics, and two derivative-free bounded searches (compass/pattern search and
// Nelder–Mead) that work in normalised coordinates u ∈ [0, 1] (log-mapped for settings that act
// multiplicatively: viscosity, pump rates, cure time). The caller supplies `evaluate(spec)`.
// No DOM.
import { resolveCoating, resolveTopcoat } from './materials.js';

// ---------- stage roles in a two-coat process
// base fill = the first fill stage not marked coat:'top'; top fill = the first fill marked
// coat:'top'; each cure = the first airflow (or cure) stage after its fill.
export function twoCoatStageRoles(spec) {
  const st = spec.stages || [];
  const roles = {};
  const fi = (pred, from = 0) => { for (let i = from; i < st.length; i++) if (pred(st[i])) return i; return -1; };
  roles.baseFill = fi((s) => s.type === 'fill' && s.coat !== 'top');
  roles.topFill = fi((s) => s.type === 'fill' && s.coat === 'top');
  const cureAfter = (i) => (i < 0 ? -1 : fi((s) => s.type === 'airflow' || s.type === 'cure', i + 1));
  roles.baseCure = cureAfter(roles.baseFill);
  roles.topCure = cureAfter(roles.topFill);
  return roles;
}

const stageLever = (role, key, o) => ({
  ...o,
  get: (spec) => { const i = twoCoatStageRoles(spec)[role]; return i < 0 ? undefined : spec.stages[i][key]; },
  set: (spec, v) => { const i = twoCoatStageRoles(spec)[role]; if (i < 0) throw new Error(`No ${role} stage`); spec.stages[i] = { ...spec.stages[i], [key]: v }; },
});

// Ranges: the owner's machine limits (pumps 0–10 mL/min, heated air 20–60 SCFH at 60–80 °C) and
// plausible viscosities (base ~1–20 cP, top ~200–1000 cP). Tip jets and cure times have no stated
// limit; the ranges below are generous but finite. The low pump end is 0.1 mL/min (0 = stopped).
export const OPT_LEVERS = {
  baseMuCp: {
    label: 'Base coat viscosity', unit: 'cP', lo: 1, hi: 20, log: true,
    get: (spec) => resolveCoating(spec).mu0 * 1000,
    set: (spec, v) => { spec.coatingOverrides = { ...(spec.coatingOverrides || {}), mu0: v / 1000 }; },
  },
  topMuCp: {
    label: 'Top coat viscosity', unit: 'cP', lo: 200, hi: 1000, log: true,
    get: (spec) => { const t = resolveTopcoat(spec); return t ? t.mu0 * 1000 : undefined; },
    set: (spec, v) => { spec.topcoat = { ...spec.topcoat, coatingOverrides: { ...(spec.topcoat?.coatingOverrides || {}), mu0: v / 1000 } }; },
  },
  baseFill: stageLever('baseFill', 'fillMlMin', { label: 'Base coat fill pump', unit: 'mL/min', lo: 0.1, hi: 10, log: true }),
  baseWithdraw: stageLever('baseFill', 'withdrawMlMin', { label: 'Base coat withdraw pump', unit: 'mL/min', lo: 0.1, hi: 10, log: true }),
  topFill: stageLever('topFill', 'fillMlMin', { label: 'Top coat fill pump', unit: 'mL/min', lo: 0.1, hi: 10, log: true }),
  topWithdraw: stageLever('topFill', 'withdrawMlMin', { label: 'Top coat withdraw pump', unit: 'mL/min', lo: 0.1, hi: 10, log: true }),
  baseCureC: stageLever('baseCure', 'airTempC', { label: 'Base coat HACS air temperature', unit: '°C', lo: 60, hi: 80, log: false }),
  baseCureS: stageLever('baseCure', 'duration', { label: 'Base coat HACS time', unit: 's', lo: 60, hi: 900, log: true }),
  baseAirScfh: stageLever('baseCure', 'airFlowScfh', { label: 'Base coat heated air', unit: 'SCFH', lo: 20, hi: 60, log: false }),
  baseJetScfh: stageLever('baseCure', 'crossJetScfh', { label: 'Base coat tip jets', unit: 'SCFH', lo: 0, hi: 20, log: false }),
  topCureC: stageLever('topCure', 'airTempC', { label: 'Top coat HACS air temperature', unit: '°C', lo: 60, hi: 80, log: false }),
  topCureS: stageLever('topCure', 'duration', { label: 'Top coat HACS time', unit: 's', lo: 120, hi: 1800, log: true }),
  topAirScfh: stageLever('topCure', 'airFlowScfh', { label: 'Top coat heated air', unit: 'SCFH', lo: 20, hi: 60, log: false }),
  topJetScfh: stageLever('topCure', 'crossJetScfh', { label: 'Top coat tip jets', unit: 'SCFH', lo: 0, hi: 20, log: false }),
};

export function leverToUnit(lever, v) {
  const L = OPT_LEVERS[lever];
  const x = Math.min(L.hi, Math.max(L.lo, v));
  return L.log ? Math.log(x / L.lo) / Math.log(L.hi / L.lo) : (x - L.lo) / (L.hi - L.lo);
}
export function leverFromUnit(lever, u) {
  const L = OPT_LEVERS[lever];
  const c = Math.min(1, Math.max(0, u));
  return L.log ? L.lo * Math.pow(L.hi / L.lo, c) : L.lo + c * (L.hi - L.lo);
}

// Round to what one would actually dial in (3 significant figures; temperatures to 0.5 °C,
// times to 5 s), so that logged settings reproduce exactly.
export function roundLever(lever, v) {
  if (lever.endsWith('C')) return Math.round(v * 2) / 2;
  if (lever.endsWith('S')) return Math.round(v / 5) * 5;
  return +v.toPrecision(3);
}

// The current values of the given levers on a spec.
export function readLevers(spec, levers = Object.keys(OPT_LEVERS)) {
  const out = {};
  for (const id of levers) { const v = OPT_LEVERS[id].get(spec); if (v !== undefined) out[id] = v; }
  return out;
}

// A deep copy of the spec with the settings applied (each clamped to its range and rounded).
// opts.noClamp: lever ids not clamped to their search range (a coating lot's viscosity may fall
// outside the range the search is allowed to choose from; machine settings are always clamped).
export function applyLevers(spec, settings, opts = {}) {
  const s = JSON.parse(JSON.stringify(spec));
  const free = new Set(opts.noClamp || []);
  for (const [id, v] of Object.entries(settings)) {
    const L = OPT_LEVERS[id];
    if (!L) throw new Error(`Unknown setting "${id}"`);
    L.set(s, roundLever(id, free.has(id) ? v : Math.min(L.hi, Math.max(L.lo, v))));
  }
  return s;
}

// ---------- robustness: how the optimized point holds up to process tolerances
// Default tolerances: peristaltic pumps ±10% (tubing wear, occlusion), coating lot viscosity ±10%
// and ±20% (HA viscosity varies with molecular-weight lot and solids), heated air and tip jets
// ±10% / ±20% (rotameter reading), air temperature −3 °C (heater regulation; the optimum sits at
// the 80 °C limit, so only the low side is reachable). rel = relative steps, abs = absolute steps.
export const ROBUST_TOLERANCES = {
  baseFill: { rel: [-0.1, 0.1] }, baseWithdraw: { rel: [-0.1, 0.1] },
  topFill: { rel: [-0.1, 0.1] }, topWithdraw: { rel: [-0.1, 0.1] },
  baseMuCp: { rel: [-0.2, -0.1, 0.1, 0.2], material: true }, topMuCp: { rel: [-0.2, -0.1, 0.1, 0.2], material: true },
  baseAirScfh: { rel: [-0.1, 0.1] }, topAirScfh: { rel: [-0.1, 0.1] },
  baseJetScfh: { rel: [-0.2, 0.2] }, topJetScfh: { rel: [-0.2, 0.2] },
  baseCureC: { abs: [-3] }, topCureC: { abs: [-3] },
};

// The perturbed settings to run around `settings`: one lever at a time for every step in `tol`
// (skipping steps that the machine limits would clamp back to the start value), then "corners"
// where the tolerances that thicken (or thin) the top coat stack up: top withdraw and HA viscosity
// both +10% / +20% or both −10% / −20%, and the same on the base coat. Returns
// [{ tag, lever, step, settings }] and the lever ids that must not be clamped (materials).
export function robustPerturbations(settings, tol = ROBUST_TOLERANCES) {
  const out = [];
  const noClamp = Object.keys(tol).filter((k) => tol[k].material);
  const clampTo = (id, v) => (tol[id]?.material ? v : Math.min(OPT_LEVERS[id].hi, Math.max(OPT_LEVERS[id].lo, v)));
  for (const [id, t] of Object.entries(tol)) {
    if (settings[id] === undefined) continue;
    const steps = [...(t.rel || []).map((r) => ({ r })), ...(t.abs || []).map((a) => ({ a }))];
    for (const st of steps) {
      const raw = st.r !== undefined ? settings[id] * (1 + st.r) : settings[id] + st.a;
      const v = roundLever(id, clampTo(id, raw));
      if (Math.abs(v - roundLever(id, settings[id])) < 1e-9) continue;
      const label = st.r !== undefined ? `${st.r > 0 ? '+' : ''}${Math.round(st.r * 100)}%` : `${st.a > 0 ? '+' : ''}${st.a}`;
      out.push({ tag: `${id} ${label}`, lever: id, step: label, settings: { ...settings, [id]: v } });
    }
  }
  for (const [coat, w, mu] of [['top', 'topWithdraw', 'topMuCp'], ['base', 'baseWithdraw', 'baseMuCp']]) {
    if (settings[w] === undefined || settings[mu] === undefined) continue;
    for (const [rw, rm] of [[0.1, 0.1], [0.1, 0.2], [-0.1, -0.1], [-0.1, -0.2]]) {
      const label = `${coat} withdraw ${rw > 0 ? '+' : ''}${rw * 100}% & viscosity ${rm > 0 ? '+' : ''}${rm * 100}%`;
      out.push({ tag: `corner ${label}`, lever: 'corner', step: label, settings: { ...settings, [w]: roundLever(w, clampTo(w, settings[w] * (1 + rw))), [mu]: roundLever(mu, settings[mu] * (1 + rm)) } });
    }
  }
  return { list: out, noClamp };
}

// ---------- tolerance-aware ("robust") objective
// The four stacked-tolerance corners that bound the film build of each coat (night 5: these are
// where the stack CoV is worst; single-lever tolerances stay inside them): the withdraw pump +10%
// with a lot +20% more viscous (thickest that coat gets) and −10% / −20% (thinnest).
export const ROBUST_CORNERS = [
  { tag: 'top thick', rel: { topWithdraw: 0.1, topMuCp: 0.2 } },
  { tag: 'top thin', rel: { topWithdraw: -0.1, topMuCp: -0.2 } },
  { tag: 'base thick', rel: { baseWithdraw: 0.1, baseMuCp: 0.2 } },
  { tag: 'base thin', rel: { baseWithdraw: -0.1, baseMuCp: -0.2 } },
];

// The corner settings around `settings` (pumps clamped to the machine limits, viscosities not).
export function robustCornerSettings(settings, corners = ROBUST_CORNERS) {
  return corners.map((c) => {
    const s = { ...settings };
    for (const [id, r] of Object.entries(c.rel)) {
      const raw = settings[id] * (1 + r);
      const L = OPT_LEVERS[id];
      s[id] = roundLever(id, ROBUST_TOLERANCES[id]?.material ? raw : Math.min(L.hi, Math.max(L.lo, raw)));
    }
    return { tag: c.tag, settings: s };
  });
}

// Combine the nominal run's score and the corner runs' scores (from scoreTwoCoat) into one value
// to minimise: the worst stack CoV over nominal + corners, plus the nominal run's penalties, plus
// the largest constraint penalty of any corner except the film-build target (a "thin" corner is
// thin by construction; the build target applies to the nominal setting only).
export function robustScore(nominal, corners) {
  const thinW = OPT_PENALTY_WEIGHTS.stackThin;
  const cov = (s) => (isFinite(s.stackCov) ? s.stackCov : 10);
  const all = [nominal, ...corners];
  const worst = all.reduce((a, s) => (cov(s) > cov(a) ? s : a), nominal);
  const nomPen = nominal.score - cov(nominal);
  const cornerPen = Math.max(0, ...corners.map((s) => s.score - cov(s) - thinW * (s.violations?.stackThin || 0)));
  return {
    score: cov(worst) + nomPen + cornerPen,
    worstCov: cov(worst), worstIndex: all.indexOf(worst) - 1, // −1 = nominal
    nominalCov: cov(nominal),
    feasibleAll: nominal.feasible && corners.every((s) => Object.entries(s.violations || {}).every(([k, v]) => k === 'stackThin' || v <= 1e-9)),
  };
}

// ---------- objective and constraints of a two-coat run
export const OPT_PENALTY_WEIGHTS = { baseCure: 3, topCure: 3, coverage: 10, baseWet: 1, pool: 0.5, stackThin: 2 };
export const OPT_CONSTRAINTS = { minCure: 0.9, minCoverage: 0.999, maxBaseWetFrac: 0.25, maxPoolUl: 0.3 };

// result: what `simulate` returns. Returns the metrics the optimization tracks, the constraint
// violations (0 = met) and the penalised score to minimise: stack CoV + Σ weight × violation.
// opts.constraints overrides OPT_CONSTRAINTS (and may add minStackUm, a minimum mean dry stack).
// opts.cycleCapS adds a soft penalty for a cycle longer than that (0.05 per extra minute), so
// uniformity is not bought with an unreasonable cycle time without it showing.
export function scoreTwoCoat(result, opts = {}) {
  const C = { ...OPT_CONSTRAINTS, ...(opts.constraints || {}) };
  const m = result.metrics;
  if (!m.layers || !m.stack) throw new Error('Not a two-coat run (no base/top layers)');
  const [Lb, Lt] = m.layers;
  const poolMax = Math.max(0, ...(m.pools || []).map((p) => p.uL));
  const cycleS = result.stageInfo?.length ? result.stageInfo[result.stageInfo.length - 1].tEnd : 0;
  const out = {
    stackMean: m.stack.mean, stackCov: m.stack.cov, stackP5: m.stack.p5, stackP95: m.stack.p95,
    stackAxialRatio: m.stack.axialRatio, tipDepositRatio: m.stack.tipDepositRatio,
    stackEdgeMm: m.stack.edgeMm, stackEdgeShare: m.stack.edgeVarShare, stackInteriorCov: m.stack.interiorCov,
    baseMean: Lb.dry.mean, baseCov: Lb.dry.cov, topMean: Lt.dry.mean, topCov: Lt.dry.cov,
    baseCure: Lb.cureOn ? Lb.cureMean : 1, topCure: Lt.cureOn ? Lt.cureMean : 1,
    coverage: Math.min(Lb.coverage, Lt.coverage),
    baseWetFrac: Lb.solidsUl > 0 ? Lb.wetLeftUl / Lb.solidsUl : 0,
    poolMaxUl: poolMax, cycleS,
  };
  const v = {
    baseCure: Math.max(0, C.minCure - out.baseCure),
    topCure: Math.max(0, C.minCure - out.topCure),
    coverage: Math.max(0, C.minCoverage - out.coverage),
    baseWet: Math.max(0, out.baseWetFrac - C.maxBaseWetFrac),
    pool: Math.max(0, poolMax - C.maxPoolUl),
    // optional film-build target: a thinner stack is (almost) always more uniform, so without it
    // the search trades thickness for uniformity (relative shortfall of the mean stack)
    stackThin: C.minStackUm ? Math.max(0, 1 - out.stackMean / C.minStackUm) : 0,
  };
  const W = OPT_PENALTY_WEIGHTS;
  let penalty = 0;
  for (const k of Object.keys(v)) penalty += W[k] * v[k];
  const cyclePenalty = opts.cycleCapS ? 0.05 * Math.max(0, cycleS - opts.cycleCapS) / 60 : 0;
  out.violations = v;
  out.feasible = Object.values(v).every((x) => x <= 1e-9);
  out.score = (isFinite(out.stackCov) ? out.stackCov : 10) + penalty + cyclePenalty;
  return out;
}

// ---------- derivative-free bounded searches in u ∈ [0, 1]^n
// Both take f(u[]) → number (may be async), a start point and a run budget, cache repeated
// points, and return { u, f, runs, history }.
function memo(f) {
  const cache = new Map();
  const history = [];
  const g = async (u) => {
    const key = u.map((x) => x.toFixed(6)).join(',');
    if (cache.has(key)) return cache.get(key);
    const y = await f(u);
    const val = isFinite(y) ? y : Infinity;
    cache.set(key, val);
    history.push({ u: u.slice(), f: val });
    return val;
  };
  g.history = history;
  return g;
}
const clamp01 = (u) => u.map((x) => Math.min(1, Math.max(0, x)));

// Compass (coordinate pattern) search: try ±step along each coordinate, move to the first
// improvement, keep moving in a successful direction; halve the step after a full sweep without
// improvement. Robust to the small run-to-run noise of a whole-process simulation.
export async function compassSearch(f, u0, opts = {}) {
  const g = memo(f);
  const budget = opts.maxRuns ?? 40, minStep = opts.minStep ?? 0.02;
  let step = opts.step ?? 0.25;
  let u = clamp01(u0), fu = await g(u);
  const dirs = u.map(() => 0);
  while (g.history.length < budget && step >= minStep) {
    let improved = false;
    for (let d = 0; d < u.length && g.history.length < budget; d++) {
      const order = dirs[d] < 0 ? [-1, 1] : [1, -1];
      const cand = order.map((sgn) => { const v = u.slice(); v[d] = Math.min(1, Math.max(0, v[d] + sgn * step)); return { sgn, v }; }).filter((c) => c.v[d] !== u[d]);
      if (opts.parallel) {
        // both directions at once (two workers): take the better one
        const fs = await Promise.all(cand.map((c) => g(c.v)));
        let b = -1; fs.forEach((fv, i) => { if (fv < fu - (opts.tol ?? 1e-4) && (b < 0 || fv < fs[b])) b = i; });
        if (b >= 0) { u = cand[b].v; fu = fs[b]; dirs[d] = cand[b].sgn; improved = true; opts.onImprove?.(u, fu); }
        continue;
      }
      for (const { sgn, v } of cand) {
        if (g.history.length >= budget) break;
        const fv = await g(v);
        if (fv < fu - (opts.tol ?? 1e-4)) { u = v; fu = fv; dirs[d] = sgn; improved = true; opts.onImprove?.(u, fu); break; }
      }
    }
    if (!improved) step /= 2;
  }
  return { u, f: fu, runs: g.history.length, history: g.history, step };
}

// Nelder–Mead with the simplex kept inside the unit box (points are clamped).
export async function nelderMeadBox(f, u0, opts = {}) {
  const g = memo(f);
  const n = u0.length, budget = opts.maxRuns ?? 40, h = opts.step ?? 0.15;
  let S = [clamp01(u0)];
  for (let i = 0; i < n; i++) { const v = clamp01(u0).slice(); v[i] = v[i] + h <= 1 ? v[i] + h : v[i] - h; S.push(v); }
  let F = [];
  for (const p of S) F.push(await g(p));
  const add = (a, b, t) => clamp01(a.map((x, i) => x + t * (b[i] - x)));
  while (g.history.length < budget) {
    const idx = F.map((_, i) => i).sort((a, b) => F[a] - F[b]);
    S = idx.map((i) => S[i]); F = idx.map((i) => F[i]);
    if (F[n] - F[0] < (opts.ftol ?? 1e-4) && Math.max(...S.map((p) => Math.max(...p.map((x, i) => Math.abs(x - S[0][i]))))) < (opts.xtol ?? 0.01)) break;
    const c = S[0].map((_, i) => S.slice(0, n).reduce((a, p) => a + p[i], 0) / n);
    const xr = add(c, S[n], -1), fr = await g(xr);
    if (fr < F[0]) {
      const xe = add(c, S[n], -2), fe = g.history.length < budget ? await g(xe) : Infinity;
      if (fe < fr) { S[n] = xe; F[n] = fe; } else { S[n] = xr; F[n] = fr; }
    } else if (fr < F[n - 1]) { S[n] = xr; F[n] = fr; }
    else {
      const outside = fr < F[n];
      const xc = outside ? add(c, xr, 0.5) : add(c, S[n], 0.5);
      const fc = g.history.length < budget ? await g(xc) : Infinity;
      if (fc < Math.min(fr, F[n])) { S[n] = xc; F[n] = fc; }
      else {
        for (let i = 1; i <= n && g.history.length < budget; i++) { S[i] = add(S[0], S[i], 0.5); F[i] = await g(S[i]); }
      }
    }
    opts.onIter?.(S[0], F[0]);
  }
  let b = 0; for (let i = 1; i < F.length; i++) if (F[i] < F[b]) b = i;
  return { u: S[b], f: F[b], runs: g.history.length, history: g.history };
}
