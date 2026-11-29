// Calibration: find the value of one setting (viscosity, evaporation rate, withdraw rate,
// air temperature, …) for which a whole-process run reproduces a measured result (mean dry
// film thickness, mean cure). Each evaluation is a full simulation, so the search must need
// few runs: the two range ends are run first to bracket the target, then the Illinois
// (modified regula falsi) method is applied to g(x) = ln y(x) − ln y* with x on a log scale
// for positive ranges. Film laws are power laws (LLD/Bretherton h ∝ (μU)^2/3, Jeffreys
// drainage h ∝ √(μ/t), evaporation-limited h ∝ 1/E…), so in ln–ln coordinates g is nearly
// linear and the secant step converges in 2–4 runs; the Illinois halving keeps the bracket
// shrinking from both sides when it is not.
//
// Pure: `evaluate(x)` is supplied by the caller (a worker run in the app, `simulate` in the
// tests) and may be async. No DOM.

export const CALIBRATION_TARGETS = {
  dryMean: { label: 'Mean dry film', unit: 'µm', pick: (m) => m.dry.mean, positive: true },
  dryMedian: { label: 'Median dry film (P50)', unit: 'µm', pick: (m) => m.dry.p50, positive: true },
  cure: { label: 'Mean cure', unit: '%', pick: (m) => m.cureMean * 100, positive: true },
};

// opts: { lo, hi, target, evaluate, log = (lo > 0 && hi > 0), tol = 0.01 (relative),
//         maxRuns = 10, onStep(entry, history) }
// Returns { status, x, y, relErr, runs, history, slope, message }
//   status: 'converged' | 'maxRuns' | 'outOfRange' | 'failed'
//   slope: local sensitivity d ln y / d ln x (log) or d ln y / dx (linear) from the last bracket
export async function fitParameter(opts) {
  const { target, evaluate } = opts;
  let lo = Math.min(opts.lo, opts.hi), hi = Math.max(opts.lo, opts.hi);
  if (!(isFinite(lo) && isFinite(hi) && hi > lo)) throw new Error('Calibration needs a range with two different values');
  if (!(target > 0)) throw new Error('Calibration target must be a positive number');
  const log = opts.log ?? (lo > 0 && hi > 0);
  if (log && lo <= 0) throw new Error('Log-scale calibration needs positive values');
  const tol = opts.tol ?? 0.01, maxRuns = Math.max(3, opts.maxRuns ?? 10);
  const u = (x) => (log ? Math.log(x) : x), xu = (v) => (log ? Math.exp(v) : v);
  const history = [];
  const g = (y) => (y > 0 ? Math.log(y / target) : -Infinity);
  const run = async (x) => {
    let y, error = null;
    try { y = await evaluate(x); } catch (e) { error = e?.message || String(e); y = NaN; }
    const entry = { n: history.length + 1, x, y, relErr: isFinite(y) ? y / target - 1 : NaN, error };
    history.push(entry);
    opts.onStep?.(entry, history);
    return entry;
  };
  const best = () => history.filter((h) => isFinite(h.y)).reduce((a, b) => (Math.abs(b.relErr) < Math.abs(a.relErr) ? b : a), { relErr: Infinity });
  // local sensitivity from the run closest to the target and its nearest neighbour (in u)
  const localSlope = () => {
    const ok = history.filter((h) => h.y > 0); const b = best(); if (ok.length < 2 || !(b.y > 0)) return null;
    const nb = ok.filter((h) => h !== b && u(h.x) !== u(b.x)).sort((p, q) => Math.abs(u(p.x) - u(b.x)) - Math.abs(u(q.x) - u(b.x)))[0];
    return nb ? (Math.log(nb.y) - Math.log(b.y)) / (u(nb.x) - u(b.x)) : null;
  };
  const done = (status, message) => { const b = best(); return { status, x: b.x, y: b.y, relErr: b.relErr, runs: history.length, history, slope: localSlope(), message, log }; };

  const A = await run(lo), B = await run(hi);
  if (!isFinite(A.y) || !isFinite(B.y)) return done('failed', `A run failed: ${(A.error || B.error) ?? 'no result'}`);
  let ua = u(lo), ub = u(hi), ga = g(A.y), gb = g(B.y);
  if (Math.abs(A.relErr) <= tol || Math.abs(B.relErr) <= tol) return done('converged', 'The target is matched at one end of the range.');
  if (Math.sign(ga) === Math.sign(gb)) {
    const s = localSlope();
    const flat = s != null && Math.abs(gb - ga) < 0.02;
    return done('outOfRange', flat
      ? `The result barely changes over this range (${fmtN(A.y)} → ${fmtN(B.y)}), so this setting cannot reach the target here. Try another setting.`
      : `The target lies outside the results for this range (${fmtN(A.y)} at ${fmtN(lo)}, ${fmtN(B.y)} at ${fmtN(hi)}). Widen the range${s ? ` toward ${Math.sign(s) === Math.sign(-ga) ? 'higher' : 'lower'} values` : ''}.`);
  }
  let side = 0; // Illinois: which end was kept last time
  while (history.length < maxRuns) {
    let um = ub - (gb * (ub - ua)) / (gb - ga);
    if (!isFinite(um) || um <= Math.min(ua, ub) || um >= Math.max(ua, ub)) um = 0.5 * (ua + ub);
    const M = await run(xu(um));
    if (!isFinite(M.y)) return done('failed', `A run failed: ${M.error ?? 'no result'}`);
    const gm = g(M.y);
    if (Math.abs(M.relErr) <= tol) return done('converged', `Matched within ${(tol * 100).toFixed(1)}% after ${history.length} runs.`);
    if (Math.sign(gm) === Math.sign(gb)) { ub = um; gb = gm; if (side === -1) ga /= 2; side = -1; }
    else { ua = um; ga = gm; if (side === 1) gb /= 2; side = 1; }
  }
  return done('maxRuns', `Stopped after ${history.length} runs; the closest run is ${(best().relErr * 100).toFixed(1)}% from the target.`);
}

function fmtN(v) { return !isFinite(v) ? String(v) : Math.abs(v) >= 100 ? v.toFixed(0) : +v.toPrecision(3) + ''; }
