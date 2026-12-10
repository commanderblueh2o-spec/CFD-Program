// Headless optimizer for the two-coat SAICCS preset (saiccs_pud_ha): which settings give the most
// uniform cured film stack (base + top) while both coats cure ≥ 90%, coverage is 100%, the base
// coat is dry before the top coat goes on and no tip pool is left, inside the machine limits.
//
//   node tools/optimize.mjs baseline                       evaluate the start point
//   node tools/optimize.mjs scan [--levers a,b] [--n 4]    one-at-a-time sensitivity scans
//   node tools/optimize.mjs search --levers a,b,c [--runs 30] [--method compass|nm] [--step 0.25]
//   node tools/optimize.mjs verify [--ns 200]              re-run the best point (and the start) on another grid
//   node tools/optimize.mjs eval key=value …               one run at given settings
//   node tools/optimize.mjs robust [--from preset|best]    tolerance study around the start point (pumps ±10%,
//                                                          viscosity lot ±10/20%, air ±10%, −3 °C, jets ±20%, corners)
//   node tools/optimize.mjs robust-search --levers a,b [--runs 40] [--method nm|compass]
//                                                          minimise the WORST stack CoV over the nominal point and the
//                                                          four pump+lot corners (ROBUST_CORNERS); each evaluation is
//                                                          5 whole-process runs; best kept in best-robust*.json
//                                                          (--track <name>: best-robust-<name>*.json, a separate track)
// key=value on the other commands moves the start point (e.g. topWithdraw=0.15).
// Common options: --preset saiccs_pud_ha, --from best|preset (start point; default best if
// docs/optimization/best.json exists), --ns <rows>, --jobs <workers> (default: CPU count, ≤ 4),
// --cycle-cap <s> (soft cycle-time cap; default 1.5 × the preset's cycle), --min-stack <µm> (minimum
// mean dry stack; its best point is kept in best-stack<µm>um.json).
// Every run is appended to docs/optimization/runs.jsonl; the best feasible point at the normal
// grid is kept in docs/optimization/best.json, so later nights continue from it.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs';
import { cpus } from 'node:os';
import { fileURLToPath } from 'node:url';
import { getPreset } from '../src/core/presets.js';
import { simulate } from '../src/core/processes.js';
import { OPT_LEVERS, applyLevers, readLevers, scoreTwoCoat, leverToUnit, leverFromUnit, roundLever, compassSearch, nelderMeadBox, robustPerturbations, robustCornerSettings, robustScore, ROBUST_CORNERS } from '../src/core/optimize.js';

if (!isMainThread) {
  parentPort.on('message', ({ id, spec, cycleCapS, constraints }) => {
    const t0 = Date.now();
    try {
      const r = simulate(spec);
      parentPort.postMessage({ id, score: scoreTwoCoat(r, { cycleCapS, constraints }), wall: (Date.now() - t0) / 1000, warnings: r.warnings });
    } catch (e) { parentPort.postMessage({ id, error: e.message, wall: (Date.now() - t0) / 1000 }); }
  });
} else await main();

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || 'baseline';
  const opt = {}; const kv = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) { opt[a.slice(2)] = argv[i + 1]; i++; } else if (a.includes('=')) { const [k, v] = a.split('='); kv[k] = +v; }
  }
  const dir = fileURLToPath(new URL('../docs/optimization/', import.meta.url));
  mkdirSync(dir, { recursive: true });
  const minStack = opt['min-stack'] ? +opt['min-stack'] : null;
  const bestPath = dir + (minStack ? `best-stack${minStack}um.json` : 'best.json'), logPath = dir + 'runs.jsonl';
  const presetId = opt.preset || 'saiccs_pud_ha';
  const preset = getPreset(presetId);
  const ns = opt.ns ? +opt.ns : preset.grid.ns;
  const normalGrid = ns === preset.grid.ns;
  const levers = opt.levers ? opt.levers.split(',') : Object.keys(OPT_LEVERS);
  for (const l of levers) if (!OPT_LEVERS[l]) throw new Error(`Unknown lever ${l}; known: ${Object.keys(OPT_LEVERS).join(', ')}`);
  const presetSettings = readLevers(preset);
  const best = existsSync(bestPath) ? JSON.parse(readFileSync(bestPath, 'utf8')) : null;
  const fromBest = (opt.from || (best ? 'best' : 'preset')) === 'best' && best;
  // key=value arguments override the start point (for `eval`, the settings of the one run)
  const start = { ...presetSettings, ...(fromBest ? best.settings : {}), ...(cmd === 'eval' ? {} : kv) };
  const jobs = Math.max(1, Math.min(+(opt.jobs || cpus().length), 4));
  const night = new Date().toISOString().slice(0, 10);

  // worker pool
  const workers = Array.from({ length: jobs }, () => new Worker(fileURLToPath(import.meta.url)));
  const idle = [...workers], queue = [], pending = new Map(); let nextId = 0;
  const pump = () => { while (idle.length && queue.length) { const w = idle.pop(); const job = queue.shift(); pending.set(job.id, { ...job, w }); w.postMessage({ id: job.id, spec: job.spec, cycleCapS: job.cycleCapS, constraints: minStack ? { minStackUm: minStack } : {} }); } };
  for (const w of workers) w.on('message', (msg) => { const job = pending.get(msg.id); pending.delete(msg.id); idle.push(w); job.resolve(msg); pump(); });
  const runSpec = (spec, cycleCapS) => new Promise((resolve) => { queue.push({ id: nextId++, spec, cycleCapS, resolve }); pump(); });

  // the preset's own cycle time sets the default soft cap
  let cycleCapS = opt['cycle-cap'] ? +opt['cycle-cap'] : null;
  const fmtSet = (s) => Object.entries(s).map(([k, v]) => `${k}=${+(+v).toPrecision(3)}`).join(' ');
  let runCount = 0;
  const evaluate = async (settings, tag, eo = {}) => {
    const full = { ...start, ...settings };
    const rounded = Object.fromEntries(Object.entries(full).map(([k, v]) => [k, roundLever(k, v)]));
    const spec = applyLevers(preset, rounded, { noClamp: eo.noClamp });
    if (ns !== preset.grid.ns) spec.grid = { ...spec.grid, ns };
    const res = await runSpec(spec, cycleCapS);
    runCount++;
    const rec = { night, tag, ns, minStack, settings: rounded, ...(res.error ? { error: res.error } : res.score), wall: res.wall };
    appendFileSync(logPath, JSON.stringify(rec) + '\n');
    const S = res.score;
    console.log(res.error ? `  [${tag}] FAILED ${res.error}` : `  [${tag}] score ${S.score.toFixed(4)}  stack ${S.stackMean.toFixed(2)} µm CoV ${(S.stackCov * 100).toFixed(1)}%  top CoV ${(S.topCov * 100).toFixed(1)}%  axial ${S.stackAxialRatio.toFixed(2)}×  edge ${S.stackEdgeMm.toFixed(1)} mm (${(S.stackEdgeShare * 100).toFixed(0)}% var, beyond ${(S.stackInteriorCov * 100).toFixed(1)}%)  tip ${S.tipDepositRatio.toFixed(1)}×  cure ${(S.baseCure * 100).toFixed(0)}/${(S.topCure * 100).toFixed(0)}%  cov ${(S.coverage * 100).toFixed(1)}%  baseWet ${(S.baseWetFrac * 100).toFixed(0)}%  pool ${S.poolMaxUl.toFixed(2)} µL  cycle ${(S.cycleS / 60).toFixed(1)} min  ${S.feasible ? 'OK' : 'infeasible'}  (${res.wall.toFixed(0)} s)  ${fmtSet(settings)}`);
    if (!res.error && normalGrid && !eo.noBest && S.feasible && (!bestNow || S.score < bestNow.score.score)) {
      bestNow = { preset: presetId, night, ns, settings: rounded, score: S };
      writeFileSync(bestPath, JSON.stringify(bestNow, null, 2) + '\n');
      console.log(`    ↳ new best feasible point (score ${S.score.toFixed(4)})`);
    }
    return res.error ? null : S;
  };
  let bestNow = best && best.preset === presetId ? best : null;

  const t0 = Date.now();
  console.log(`${cmd}: preset ${presetId}, grid ns=${ns}, ${jobs} workers, start = ${fromBest ? bestPath.split('/').pop() : 'preset'}`);
  console.log(`start: ${fmtSet(start)}`);
  if (!cycleCapS) {
    const base = await evaluate({ ...presetSettings }, 'preset');
    cycleCapS = Math.round(1.5 * base.cycleS);
    console.log(`  cycle-time soft cap ${cycleCapS} s (1.5 × the preset's ${base.cycleS.toFixed(0)} s)`);
  }

  if (cmd === 'baseline') {
    if (fromBest) await evaluate({}, 'start');
  } else if (cmd === 'eval') {
    await evaluate(kv, 'eval');
  } else if (cmd === 'scan') {
    // one-at-a-time: n points across each lever's range (in its own scale), the rest at the start
    const n = +(opt.n || 4);
    const jobsList = [];
    for (const l of levers) for (let i = 0; i < n; i++) {
      const v = roundLever(l, leverFromUnit(l, n === 1 ? 0.5 : i / (n - 1)));
      if (Math.abs(v - roundLever(l, start[l])) < 1e-9) continue;
      jobsList.push(evaluate({ [l]: v }, `scan ${l}`).then((S) => ({ l, v, S })));
    }
    const out = await Promise.all(jobsList);
    const startS = await evaluate({}, 'start');
    console.log('\nSensitivity (one at a time; Δ vs the start point):');
    console.log('| Setting | Value | Stack mean | Stack CoV | Δ CoV | Top CoV | Axial | Edge mm (var share) | CoV beyond edge | Base/top cure | Pool µL | Cycle min | Feasible |');
    console.log('|---|---|---|---|---|---|---|---|---|---|');
    console.log(`| start | — | ${startS.stackMean.toFixed(2)} µm | ${(startS.stackCov * 100).toFixed(1)}% | — | ${(startS.topCov * 100).toFixed(1)}% | ${startS.stackAxialRatio.toFixed(2)}× | ${startS.stackEdgeMm.toFixed(1)} (${(startS.stackEdgeShare * 100).toFixed(0)}%) | ${(startS.stackInteriorCov * 100).toFixed(1)}% | ${(startS.baseCure * 100).toFixed(0)}/${(startS.topCure * 100).toFixed(0)}% | ${startS.poolMaxUl.toFixed(2)} | ${(startS.cycleS / 60).toFixed(1)} | ${startS.feasible ? 'yes' : 'no'} |`);
    for (const { l, v, S } of out) if (S) console.log(`| ${l} | ${+v.toPrecision(3)} ${OPT_LEVERS[l].unit} | ${S.stackMean.toFixed(2)} µm | ${(S.stackCov * 100).toFixed(1)}% | ${((S.stackCov - startS.stackCov) * 100).toFixed(1)} | ${(S.topCov * 100).toFixed(1)}% | ${S.stackAxialRatio.toFixed(2)}× | ${S.stackEdgeMm.toFixed(1)} (${(S.stackEdgeShare * 100).toFixed(0)}%) | ${(S.stackInteriorCov * 100).toFixed(1)}% | ${(S.baseCure * 100).toFixed(0)}/${(S.topCure * 100).toFixed(0)}% | ${S.poolMaxUl.toFixed(2)} | ${(S.cycleS / 60).toFixed(1)} | ${S.feasible ? 'yes' : 'no'} |`);
  } else if (cmd === 'search') {
    const runs = +(opt.runs || 30);
    const f = async (u) => { const S = await evaluate(Object.fromEntries(levers.map((l, i) => [l, leverFromUnit(l, u[i])])), 'search'); return S ? S.score : Infinity; };
    const u0 = levers.map((l) => leverToUnit(l, start[l]));
    const method = opt.method || 'compass';
    const r = method === 'nm'
      ? await nelderMeadBox(f, u0, { maxRuns: runs, step: +(opt.step || 0.15) })
      : await compassSearch(f, u0, { maxRuns: runs, step: +(opt.step || 0.25), parallel: jobs > 1 });
    console.log(`\n${method} search: ${r.runs} runs, best score ${r.f.toFixed(4)} at ${fmtSet(Object.fromEntries(levers.map((l, i) => [l, roundLever(l, leverFromUnit(l, r.u[i]))])))}`);
  } else if (cmd === 'verify') {
    await Promise.all([evaluate({ ...presetSettings }, 'verify preset'), evaluate({}, 'verify start')]);
  } else if (cmd === 'robust') {
    // tolerance study: what the process delivers when the pumps, the coating lot, the air and the
    // heater are off their set points by realistic amounts (never written to best*.json)
    const { list, noClamp } = robustPerturbations(start);
    const startS = await evaluate({}, 'robust start', { noBest: true });
    const out = await Promise.all(list.map((p) => evaluate(p.settings, `robust ${p.tag}`, { noClamp, noBest: true }).then((S) => ({ ...p, S }))));
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    console.log(`\nTolerance study around ${fmtSet(start)} (ns = ${ns}):`);
    console.log('| Perturbation | Stack mean | Δ build | Stack CoV | Δ CoV | Top CoV | Axial | Tip | Cure base/top | Feasible |');
    console.log('|---|---|---|---|---|---|---|---|---|---|');
    const row = (tag, S) => console.log(`| ${tag} | ${S.stackMean.toFixed(2)} µm | ${tag === 'start' ? '—' : `${((S.stackMean / startS.stackMean - 1) * 100).toFixed(1)}%`} | ${pct(S.stackCov)} | ${tag === 'start' ? '—' : ((S.stackCov - startS.stackCov) * 100).toFixed(1)} | ${pct(S.topCov)} | ${S.stackAxialRatio.toFixed(2)}× | ${S.tipDepositRatio.toFixed(1)}× | ${(S.baseCure * 100).toFixed(0)}/${(S.topCure * 100).toFixed(0)}% | ${S.feasible ? 'yes' : `no (${Object.entries(S.violations).filter(([, v]) => v > 0).map(([k]) => k).join(', ')})`} |`);
    row('start', startS);
    for (const p of out) if (p.S) row(p.tag, p.S);
    const ok = out.filter((p) => p.S);
    const covs = ok.map((p) => p.S.stackCov), builds = ok.map((p) => p.S.stackMean);
    console.log(`\nWorst stack CoV ${pct(Math.max(...covs))} (start ${pct(startS.stackCov)}); build ${Math.min(...builds).toFixed(2)}–${Math.max(...builds).toFixed(2)} µm; infeasible: ${ok.filter((p) => !p.S.feasible).map((p) => p.tag).join('; ') || 'none'}`);
  } else if (cmd === 'robust-search') {
    // tolerance-aware search: each point = nominal + the four corners; objective = worst stack CoV
    // (robustScore). The film-build target (--min-stack) applies to the nominal run only.
    // --track <name> keeps a separate best point (e.g. a lever set the owner has not accepted yet)
    const track = opt.track ? `-${opt.track}` : '';
    const rbPath = dir + (minStack ? `best-robust${track}-stack${minStack}um.json` : `best-robust${track}.json`);
    let rbBest = existsSync(rbPath) ? JSON.parse(readFileSync(rbPath, 'utf8')) : null;
    const rStart = { ...start, ...(rbBest && opt.from !== 'preset' && opt.from !== 'best' ? rbBest.settings : {}), ...kv };
    const noClamp = ['baseMuCp', 'topMuCp'];
    const pct = (x) => `${(x * 100).toFixed(1)}%`;
    const robustEval = async (settings, tag) => {
      const nominal = Object.fromEntries(Object.entries({ ...rStart, ...settings }).map(([k, v]) => [k, roundLever(k, v)]));
      const corners = robustCornerSettings(nominal);
      const Ss = await Promise.all([evaluate(nominal, `${tag} nominal`, { noBest: true }), ...corners.map((c) => evaluate(c.settings, `${tag} ${c.tag}`, { noClamp, noBest: true }))]);
      if (Ss.some((S) => !S)) return { score: Infinity };
      const R = robustScore(Ss[0], Ss.slice(1));
      const worstTag = R.worstIndex < 0 ? 'nominal' : corners[R.worstIndex].tag;
      console.log(`  ⇒ robust ${R.score.toFixed(4)}: worst ${pct(R.worstCov)} (${worstTag}), nominal ${pct(R.nominalCov)} ${Ss[0].stackMean.toFixed(2)} µm, ${R.feasibleAll ? 'all feasible' : 'INFEASIBLE somewhere'}`);
      if (normalGrid && R.feasibleAll && (!rbBest || R.score < rbBest.robust.score)) {
        rbBest = { preset: presetId, night, ns, settings: nominal, robust: { ...R, worstTag }, nominal: Ss[0], corners: Object.fromEntries(corners.map((c, i) => [c.tag, Ss[i + 1]])) };
        writeFileSync(rbPath, JSON.stringify(rbBest, null, 2) + '\n');
        console.log(`    ↳ new best robust point (worst CoV ${pct(R.worstCov)})`);
      }
      return R;
    };
    console.log(`robust start: ${fmtSet(rStart)}`);
    if (opt.runs === '0') { await robustEval({}, 'rcheck'); } else {
      const runs = +(opt.runs || 40);
      const f = async (u) => (await robustEval(Object.fromEntries(levers.map((l, i) => [l, leverFromUnit(l, u[i])])), 'rsearch')).score;
      const u0 = levers.map((l) => leverToUnit(l, rStart[l]));
      const method = opt.method || 'nm';
      const r = method === 'nm'
        ? await nelderMeadBox(f, u0, { maxRuns: runs, step: +(opt.step || 0.08) })
        : await compassSearch(f, u0, { maxRuns: runs, step: +(opt.step || 0.1), parallel: false });
      console.log(`\nrobust ${method} search: ${r.runs} points, best robust score ${r.f.toFixed(4)} at ${fmtSet(Object.fromEntries(levers.map((l, i) => [l, roundLever(l, leverFromUnit(l, r.u[i]))])))}`);
    }
    if (rbBest) console.log(`best robust so far: worst ${pct(rbBest.robust.worstCov)} (${rbBest.robust.worstTag}), nominal ${pct(rbBest.nominal.stackCov)} ${rbBest.nominal.stackMean.toFixed(2)} µm, ${fmtSet(rbBest.settings)}`);
  } else throw new Error(`Unknown command ${cmd}`);

  console.log(`\n${runCount} runs in ${((Date.now() - t0) / 60000).toFixed(1)} min; best feasible so far: ${bestNow ? `score ${bestNow.score.score.toFixed(4)} (stack CoV ${(bestNow.score.stackCov * 100).toFixed(1)}%) ${fmtSet(bestNow.settings)}` : 'none'}`);
  for (const w of workers) w.terminate();
}
