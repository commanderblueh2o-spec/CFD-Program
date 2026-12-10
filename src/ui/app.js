// CoatSim application controller.
import { PRESETS, getPreset } from '../core/presets.js';
import { SUBSTRATES, COATINGS, contactAngleOWRK, wenzel, resolveCoating, resolveSubstrate, resolveTopcoat, coatFilmSurface } from '../core/materials.js';
import { buildGeometry, parseProfileCSV, profileToCSV } from '../core/geometry.js';
import { frameLiquid, autoMagnifier } from '../core/drawn.js';
import { capillaryLength } from '../core/physics.js';
import { GEOMETRY_SCHEMAS, STAGE_SCHEMAS, SUBSTRATE_OVERRIDES, FIELDS } from './schema.js';
import { STAGE_DEFAULTS, withDefaults, defaultTilt } from '../core/processes.js';
import { SERIES, COLORMAPS, gradientCSS, fmt, niceRange, colorAt } from './colormap.js';
import { LineChart } from './charts.js';
import { Heatmap } from './heatmap.js';
import { View3D } from './view3d.js';
import { diffSpecs, resampleField, diffStats } from '../core/compare.js';
import { fitParameter, CALIBRATION_TARGETS } from '../core/calibrate.js';

const VERSION = '1.0.0';
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, html = '') => { const e = document.createElement(tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (html) e.innerHTML = html; return e; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LN10 = Math.log(10), R_GAS = 8.314;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

const state = {
  spec: null, result: null, p: 0, playing: false, speed: 1, field: 'state', cmap: 'blue', tab: 'v3d',
  openStage: -1, running: false, sweep: null, live: false, ref: null,
};

// ---------------------------------------------------------------- persistence & helpers
function saveLocal() { try { localStorage.setItem('coatsim.spec', JSON.stringify(state.spec)); } catch { /* storage unavailable */ } }
function loadLocal() { try { const s = localStorage.getItem('coatsim.spec'); return s ? JSON.parse(s) : null; } catch { return null; } }
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'toast' + (err ? ' err' : ''); t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), err ? 6000 : 2800); }
function specFromHash() {
  if (!location.hash.startsWith('#setup=')) return null;
  try { return JSON.parse(decodeURIComponent(escape(atob(location.hash.slice(7))))); } catch { return null; }
}

// ---------------------------------------------------------------- controls
function numberRow(def, value, onChange) {
  const row = el('div', { class: def.kind === 'select' ? 'row sel' : 'row' });
  const lab = el('label', { title: def.help || '' }, esc(def.label));
  const inp = el('div', { class: 'inp' });
  let input;
  if (def.kind === 'select') {
    input = el('select');
    for (const [v, t] of def.options) { const o = el('option', { value: v }, esc(t)); if (String(value) === String(v)) o.selected = true; input.append(o); }
    input.addEventListener('change', () => onChange(input.value));
  } else {
    input = el('input', { type: 'number', step: def.step ?? 'any' });
    if (def.min !== undefined) input.min = def.min;
    if (def.max !== undefined && def.max < 1e8) input.max = def.max;
    const big = value !== null && value !== undefined && value >= 1e8;
    input.value = value === null || value === undefined || big ? '' : value;
    if (big) input.placeholder = 'all';
    if (def.optional) input.placeholder = 'auto';
    input.addEventListener('change', () => {
      if (input.value === '') { onChange(def.optional ? null : ['immersionMm', 'fillLengthMm', 'endMm'].includes(def.key) ? 1e9 : (def.min ?? 0)); return; }
      const v = clamp(Number(input.value), def.min ?? -Infinity, def.max ?? Infinity);
      input.value = v; onChange(v);
    });
  }
  inp.append(input);
  if (def.unit) inp.append(el('span', { class: 'unit' }, esc(def.unit)));
  row.append(lab, inp);
  return row;
}

// Slider row: label + editable value on one line, slider underneath.
function sliderRow(def, value, onChange) {
  const [lo, hi, scale] = def.sl || [def.min, def.max, 'lin'];
  const log = scale === 'log' && lo > 0;
  const toPos = (v) => clamp((log ? (Math.log(Math.max(v, lo)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) : (v - lo) / (hi - lo)), 0, 1) * 1000;
  const fromPos = (p) => { const t = p / 1000; return log ? Math.exp(Math.log(lo) + t * (Math.log(hi) - Math.log(lo))) : lo + t * (hi - lo); };
  const nice = (v) => { if (def.step >= 1) return Math.round(v); if (v === 0) return 0; const d = Math.max(0, 2 - Math.floor(Math.log10(Math.abs(v)))); return +v.toFixed(Math.min(d, 4)); };
  const row = el('div', { class: 'srow' });
  const top = el('div', { class: 'stop' });
  top.append(el('label', { title: def.help || '' }, esc(def.label)));
  const box = el('div', { class: 'sval' });
  const num = el('input', { type: 'number', step: 'any' }); num.value = nice(Number(value) || 0);
  box.append(num); if (def.unit) box.append(el('span', { class: 'unit' }, esc(def.unit)));
  top.append(box);
  const rng = el('input', { type: 'range', min: 0, max: 1000, step: 1 }); rng.value = toPos(Number(value) || 0);
  if (def.disabled) { rng.disabled = true; num.disabled = true; row.classList.add('disabled'); }
  rng.addEventListener('input', () => { const v = nice(fromPos(Number(rng.value))); num.value = v; onChange(v, true); });
  rng.addEventListener('change', () => onChange(Number(num.value), false));
  num.addEventListener('change', () => { const v = clamp(Number(num.value), def.min ?? -Infinity, def.max ?? Infinity); num.value = v; rng.value = toPos(v); onChange(v, false); });
  row.append(top, rng);
  return row;
}

function segmented(options, value, onChange) {
  const s = el('div', { class: 'seg' });
  for (const [v, t] of options) {
    const b = el('button', { type: 'button' }, esc(t));
    if (v === value) b.classList.add('on');
    b.addEventListener('click', () => onChange(v));
    s.append(b);
  }
  return s;
}

function changed(dragging) { saveLocal(); renderMaterialInfo(); updateStageSummaries(); if (!dragging) scheduleLive(); }

// ---------------------------------------------------------------- Part
function renderGeometry() {
  const box = $('#geoForm'); box.innerHTML = '';
  const g = state.spec.geometry;
  box.append(numberRow({ key: 'type', label: 'Part', kind: 'select', options: Object.entries(GEOMETRY_SCHEMAS).map(([k, v]) => [k, v.name]) }, g.type, (v) => {
    state.spec.geometry = { type: v, ...JSON.parse(JSON.stringify(GEOMETRY_SCHEMAS[v].defaults)) };
    if (v === 'coupon') state.spec.surface = 'outer';
    // a cartridge stands proximal end up, tip down, in every stage
    if (v === 'iol_cartridge') for (const st of state.spec.stages) st.tilt = 0;
    state.spec.metrics = { zone: null };
    renderGeometry(); renderAdvanced(); changed(); previewGeometry();
  }));
  if (g.type !== 'coupon') {
    const r = el('div', { class: 'row sel' });
    r.append(el('label', {}, 'Coated surface'));
    r.append(segmented([['outer', 'Outside'], ['inner', 'Inside (bore)']], state.spec.surface || 'outer', (v) => { state.spec.surface = v; renderGeometry(); changed(); previewGeometry(); }));
    box.append(r);
  }
  const sch = GEOMETRY_SCHEMAS[g.type];
  const dims = el('details', { class: 'adv' }); dims.append(el('summary', {}, 'Dimensions'));
  for (const d of sch.fields) dims.append(numberRow(d, g[d.key] ?? sch.defaults[d.key], (v) => { g[d.key] = v; changed(); previewGeometry(); }));
  if (sch.hasPoints) {
    dims.append(el('div', { class: 'hint' }, 'Bore profile, one point per line: <code>s, half-width, half-height</code> (mm). CSV with a header also works.'));
    const ta = el('textarea', { class: 'pts', rows: 5 });
    ta.value = (g.points || []).map((p) => p.join(', ')).join('\n');
    ta.addEventListener('change', () => {
      try { const r = parseProfileCSV(ta.value, { dims: /[a-z]/i.test(ta.value) ? 'auto' : 'half' }); g.points = r.points; ta.value = r.points.map((p) => p.join(', ')).join('\n'); changed(); previewGeometry(); }
      catch (err) { toast(err.message, true); }
    });
    dims.append(ta);
  }
  box.append(dims);
  if (g.type !== 'coupon') box.append(profileImportRow(g));
}

// Import a measured axial profile (CSV) — switches the part to a custom profile, keeping the
// wall thickness and any tip bevel so SAICCS jets still line up.
function profileImportRow(g) {
  const wrap = el('div', { class: 'profio' });
  const head = el('div', { class: 'profhead' });
  const outer = (state.spec.surface || 'outer') === 'outer';
  head.append(el('label', { title: `Load a measured ${outer ? 'outer' : 'bore'} profile from a CSV file: position plus diameter, radius or width/height columns. Units in the header (mm, µm, in) are converted.` }, outer ? 'Measured profile' : 'Bore profile'));
  const ctl = el('div', { class: 'profctl' });
  const sizes = el('select', { class: 'small', title: 'How to read the size columns when the header does not say (or there is no header).' });
  for (const [v, t] of [['auto', 'Sizes: from header'], ['full', 'Sizes: diameters'], ['half', 'Sizes: radii']]) sizes.append(el('option', { value: v }, t));
  const flipL = el('label', { class: 'chk', title: 'Tick if position 0 in the file is the tip; CoatSim puts s = 0 at the wide proximal end.' });
  const flip = el('input', { type: 'checkbox' }); flipL.append(flip, document.createTextNode(' from tip'));
  const imp = el('button', { class: 'btn small', type: 'button' }, 'Import CSV…');
  const inp = el('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain', hidden: '' });
  imp.addEventListener('click', () => inp.click());
  inp.addEventListener('change', async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const r = parseProfileCSV(await f.text(), { dims: sizes.value, flip: flip.checked });
      // The custom profile is the bore; the outer surface adds the wall. A file loaded while the
      // outside is coated describes that outer surface, so it is used as-is (wall 0).
      const outer = (state.spec.surface || 'outer') === 'outer';
      const keep = { wall: outer ? 0 : (g.wall ?? GEOMETRY_SCHEMAS.custom.defaults.wall), tipBevelDeg: g.tipBevelDeg || 0, bevelClockDeg: g.bevelClockDeg ?? 270 };
      if (outer) r.notes.push('used as the outer surface (wall 0)');
      state.spec.geometry = { type: 'custom', ...keep, points: r.points, source: f.name };
      // keep the evaluation zone (e.g. excluding the tip) when it still fits the new part
      const z = state.spec.metrics?.zone;
      state.spec.metrics = { ...(state.spec.metrics || {}), zone: z && z[0] < r.length - 0.5 ? [z[0], Math.min(z[1], r.length)] : null };
      renderGeometry(); renderAdvanced(); changed(); previewGeometry();
      toast(`Imported ${r.points.length} points, ${fmt(r.length)} mm` + (r.notes.length ? ' — ' + r.notes.join('; ') : ''));
    } catch (err) { toast('Could not import profile: ' + err.message, true); }
    inp.value = '';
  });
  const btns = el('div', { class: 'profctl', style: 'margin:0' });
  btns.append(imp, inp);
  ctl.append(sizes, flipL);
  if (g.type === 'custom') {
    const exp = el('button', { class: 'btn small', type: 'button', title: 'Download this profile as CSV' }, 'Export');
    exp.addEventListener('click', () => download((g.source || 'profile').replace(/\.[^.]+$/, '') + '.csv', profileToCSV(g.points || []), 'text/csv'));
    btns.append(exp);
  }
  head.append(btns);
  wrap.append(head, ctl);
  return wrap;
}

function partLength() { try { return buildGeometry({ ...state.spec, grid: { ns: 4, nphi: 8 } }).L * 1e3; } catch { return 0; } }

// ---------------------------------------------------------------- Coating
// which: 'base' (spec.coating, the only coat of a single-coat process) or 'top' (spec.topcoat)
function coatTarget(sp, which) { return which === 'top' ? sp.topcoat : sp; }
function coatingSliders(which = 'base') {
  const sp = state.spec, tg = coatTarget(sp, which);
  if (!tg) return [];
  const c = resolveCoating(tg);
  const ov = () => (tg.coatingOverrides = tg.coatingOverrides || {});
  const out = [
    { id: 'mu', def: { label: 'Viscosity', unit: 'cP', min: 0.3, max: 1e5, sl: [1, 5000, 'log'], help: 'As applied, at 25 °C (1 cP = 1 mPa·s; water ≈ 0.9 cP).' }, get: () => c.mu0 * 1e3, set: (v) => { ov().mu0 = v / 1e3; } },
    { id: 'gamma', def: { label: 'Surface tension', unit: 'mN/m', min: 10, max: 80, step: 0.1, sl: [18, 73, 'lin'], help: 'Lower tension wets better.' }, get: () => c.d + c.p, set: (v) => { const r = c.d / (c.d + c.p); ov().d = v * r; ov().p = v * (1 - r); } },
    { id: 'solids', def: { label: 'Solids content', unit: '%', min: 0.1, max: 100, sl: [0.5, 100, 'log'], help: 'Volume % of non-volatile material. Dry film ≈ wet film × solids.' }, get: () => c.solids * 100, set: (v) => { ov().solids = v / 100; if (v / 100 > c.phiMax) ov().phiMax = Math.min(1, v / 100); } },
    { id: 'evap', def: { label: 'Drying rate', unit: 'µm/s', min: 0, max: 20, sl: [0.005, 3, 'log'], help: 'Solvent evaporation of a flat film at 25 °C in still air.', disabled: c.solids >= c.phiMax }, get: () => c.evap0, set: (v) => { ov().evap0 = v; } },
  ];
  if (c.cure.model === 'thermal') {
    const Tref = (c.cure.refC ?? 110) + 273.15;
    const k = (cu) => cu.A1 * Math.exp(-(cu.Ea1 * 1000) / (R_GAS * Tref));
    out.push({ id: 'cure', def: { label: `Cure time at ${c.cure.refC ?? 110} °C (90%)`, unit: 'min', min: 0.05, max: 2000, sl: [0.5, 240, 'log'], help: 'Sets the crosslinking rate; the temperature dependence follows the activation energy.' },
      get: () => LN10 / k(c.cure) / 60, set: (v) => { const cu = { ...c.cure, ...(ov().cure || {}) }; cu.A1 = (LN10 / (v * 60)) * Math.exp((cu.Ea1 * 1000) / (R_GAS * Tref)); ov().cure = cu; } });
    out.push({ id: 'ea', def: { label: 'Cure activation energy', unit: 'kJ/mol', min: 20, max: 200, step: 1, sl: [30, 150, 'lin'], help: 'Higher = more sensitive to temperature.' },
      get: () => c.cure.Ea1, set: (v) => { const cu = { ...c.cure, ...(ov().cure || {}) }; const kref = cu.A1 * Math.exp(-(cu.Ea1 * 1000) / (R_GAS * Tref)); cu.Ea1 = v; cu.A1 = kref * Math.exp((v * 1000) / (R_GAS * Tref)); ov().cure = cu; } });
  } else if (c.cure.model === 'uv') {
    out.push({ id: 'cure', def: { label: 'UV dose for 90% cure', unit: 'mJ/cm²', min: 10, max: 1e5, sl: [100, 20000, 'log'] }, get: () => (100 * LN10) / c.cure.kUV, set: (v) => { ov().cure = { ...c.cure, kUV: (100 * LN10) / v }; } });
  }
  return out;
}

const APPLY_TYPES = ['dip', 'spray', 'drip', 'fill', 'vacuum'];
function renderMaterials() {
  const box = $('#matForm'); box.innerHTML = '';
  const sp = state.spec, two = !!sp.topcoat;
  const coatSel = (which) => {
    const tg = coatTarget(sp, which);
    return numberRow({ key: 'coating', label: two ? (which === 'top' ? 'Top coat' : 'Base coat') : 'Coating', kind: 'select', options: Object.entries(COATINGS).map(([k, v]) => [k, v.name]) }, tg.coating, (v) => { tg.coating = v; tg.coatingOverrides = {}; renderMaterials(); changed(); });
  };
  if (two) box.append(el('div', { class: 'subhead' }, 'Base coat'));
  box.append(coatSel('base'));
  box.append(numberRow({ key: 'substrate', label: 'Part material', kind: 'select', options: Object.entries(SUBSTRATES).map(([k, v]) => [k, v.name]) }, sp.substrate, (v) => { sp.substrate = v; sp.substrateOverrides = {}; renderMaterials(); renderAdvanced(); changed(); }));
  box.append(el('div', { id: 'matInfo' }));
  for (const s of coatingSliders('base')) box.append(sliderRow(s.def, s.get(), (v, dragging) => { s.set(v); changed(dragging); }));
  const reset = el('button', { class: 'linkbtn', type: 'button' }, two ? 'Reset base coat to library values' : 'Reset coating to library values');
  reset.addEventListener('click', () => { sp.coatingOverrides = {}; renderMaterials(); changed(); });
  box.append(reset);
  if (two) {
    box.append(el('div', { class: 'subhead' }, 'Top coat'));
    box.append(coatSel('top'));
    box.append(el('div', { id: 'matInfoTop' }));
    for (const s of coatingSliders('top')) box.append(sliderRow(s.def, s.get(), (v, dragging) => { s.set(v); changed(dragging); }));
    const r2 = el('button', { class: 'linkbtn', type: 'button' }, 'Reset top coat to library values');
    r2.addEventListener('click', () => { sp.topcoat.coatingOverrides = {}; renderMaterials(); changed(); });
    const rm = el('button', { class: 'linkbtn', type: 'button' }, 'Remove the top coat (single-coat process)');
    rm.addEventListener('click', () => { delete sp.topcoat; for (const st of sp.stages) delete st.coat; renderMaterials(); renderStages(); changed(); });
    box.append(r2, rm);
  } else {
    const add = el('button', { class: 'linkbtn', type: 'button', title: 'Base coat + top coat: stages set to "Top coat" apply the second coating onto the dried base coat.' }, '+ Add a top coat (two-coat process)');
    add.addEventListener('click', () => {
      sp.topcoat = { coating: 'ha_thermal', coatingOverrides: {} };
      const ap = sp.stages.filter((st) => APPLY_TYPES.includes(st.type));
      if (ap.length > 1) ap[ap.length - 1].coat = 'top';
      renderMaterials(); renderStages(); changed();
      toast(ap.length > 1 ? 'Top coat added: the last coating stage now applies it.' : 'Top coat added: add a coating stage and set its "Coat" to "Top coat".');
    });
    box.append(add);
  }
  renderMaterialInfo();
}

function renderMaterialInfo() {
  const box = $('#matInfo'); if (!box) return;
  const c = resolveCoating(state.spec), s = resolveSubstrate(state.spec);
  const chip = (c, s, on, after) => {
    const th = (wenzel(contactAngleOWRK(s, c), state.spec.roughness || 1) * 180) / Math.PI;
    const lc = capillaryLength((c.d + c.p) * 1e-3, c.rho) * 1e3;
    const cls = th < 20 ? 'good' : th < 60 ? 'ok' : 'bad';
    const note = th < 20 ? 'spreads well' : th < 60 ? 'wets' : th < 90 ? 'poor wetting — plasma recommended' : 'beads up — plasma needed';
    return `<div class="wet-chip ${cls}"><b>${th.toFixed(0)}°</b> contact angle on ${on} — ${note}${after}</div>
    <div class="hint">${c.cure.model === 'thermal' ? 'Heat-cured' : c.cure.model === 'uv' ? 'UV-cured' : 'Non-curing'} · capillary length ${lc.toFixed(1)} mm</div>`;
  };
  const plasma = state.spec.stages.some((x) => x.type === 'plasma');
  box.innerHTML = chip(c, s, `untreated ${esc(s.name.replace(/ \(.*\)/, ''))}`, plasma ? ' <span class="muted">(the plasma stage lowers it)</span>' : '');
  const top = resolveTopcoat(state.spec), bt = $('#matInfoTop');
  if (top && bt) { const fsurf = coatFilmSurface(c); bt.innerHTML = chip(top, fsurf, `the dried base coat (${esc(fsurf.name)})`, ''); }
}

// ---------------------------------------------------------------- Process stages
function stageSummary(st) {
  const s = withDefaults(st, state.spec.geometry);
  switch (st.type) {
    case 'plasma': return `${s.duration} s`;
    case 'dip': return s.mode === 'ramp' ? `${s.speed}→${s.speedEnd} mm/s ramp` : s.mode === 'steps' ? `${s.speed}/${s.speed2}/${s.speedEnd} mm/s steps` : `${s.speed} mm/s`;
    case 'spray': return `${s.flowMlMin} mL/min × ${s.passes}`;
    case 'drip': return s.mode === 'pump' ? `${s.pumpVolumeUl} µL @ ${s.pumpUlS} µL/s` : s.mode === 'bead' ? `${s.lines > 1 ? s.lines + ' × ' : ''}${s.beadUlS} µL/s` : `${s.count} × ${s.dropUl} µL`;
    case 'vacuum': return `${s.pressureKpa} kPa`;
    case 'fill': { const q = (x) => String(+(+x).toPrecision(3)); return `in ${q(s.fillMlMin)} · dwell ${s.dwellS} s · out ${q(s.withdrawMlMin)} mL/min`; }
    case 'airflow': return [s.airFlowScfh > 0 ? `${s.airFlowScfh} SCFH${s.airTempC > 30 ? ' @ ' + s.airTempC + ' °C' : ''}` : '', jetScfh(s) > 0 && s.crossJetEnd !== 'none' ? `jets ${fmt(jetScfh(s))} SCFH` : '', `${s.duration} s`].filter(Boolean).join(' · ');
    case 'dwell': return `${s.duration} s`;
    case 'cure': return s.mode === 'uv' ? `UV ${s.uvIntensity} mW/cm² · ${s.duration} s` : `${s.tempC} °C · ${fmt(s.duration / 60)} min`;
    default: return '';
  }
}
// stage summary with the coat it applies in a two-coat process (BC / TC)
function stageSum(st) { return (state.spec.topcoat && APPLY_TYPES.includes(st.type) ? (st.coat === 'top' ? 'TC · ' : 'BC · ') : '') + stageSummary(st); }
// older setups may give the jets in m/s; show everything in SCFH
function jetScfh(s) { if (s.crossJetScfh > 0) return s.crossJetScfh; if (s.crossJetSpeed > 0) { const d = (s.crossJetDiaMm || 1.5) * 1e-3; return (s.crossJetSpeed * Math.PI * d * d / 4) / 7.8658e-6; } return 0; }
function updateStageSummaries() { document.querySelectorAll('.stage').forEach((n, i) => { const st = state.spec.stages[i]; if (st) n.querySelector('.sum').textContent = stageSum(st); }); }

function fieldVisible(st, d) {
  const vals = withDefaults(st, state.spec.geometry);
  if (d.mode && vals.mode !== d.mode) return false;
  if (d.modes && !d.modes.includes(vals.mode)) return false;
  if (d.cure && vals.mode !== d.cure) return false;
  if (d.key === 'tilt' && state.spec.geometry.type === 'iol_cartridge') return false; // always upright, tip down
  return true;
}
const isMain = (d) => !!d.sl || (d.kind === 'select' && d.key === 'mode');

function renderStages() {
  const box = $('#stageList'); box.innerHTML = '';
  const stages = state.spec.stages;
  if (!stages.length) box.append(el('div', { class: 'hint' }, 'Add a stage that applies coating (dip, spray, drip or vacuum).'));
  stages.forEach((st, i) => {
    const sch = STAGE_SCHEMAS[st.type];
    const card = el('div', { class: 'stage' + (state.openStage === i ? ' open' : '') });
    card.style.setProperty('--stc', SERIES[(sch.color - 1) % SERIES.length]);
    const head = el('div', { class: 'stage-head' });
    head.innerHTML = `<span class="num">${i + 1}</span><span class="ttl">${esc(st.label || sch.name)}</span><span class="sum">${esc(stageSum(st))}</span>`;
    const mk = (t, title, fn) => { const b = el('button', { class: 'ibtn', type: 'button', title }, t); b.addEventListener('click', (e) => { e.stopPropagation(); fn(); }); return b; };
    const tools = el('span', { class: 'tools' });
    tools.append(mk('↑', 'Move up', () => { if (i > 0) { [stages[i - 1], stages[i]] = [stages[i], stages[i - 1]]; state.openStage = i - 1; renderStages(); changed(); } }));
    tools.append(mk('↓', 'Move down', () => { if (i < stages.length - 1) { [stages[i + 1], stages[i]] = [stages[i], stages[i + 1]]; state.openStage = i + 1; renderStages(); changed(); } }));
    tools.append(mk('✕', 'Remove stage', () => { stages.splice(i, 1); state.openStage = -1; renderStages(); changed(); }));
    head.append(tools);
    head.addEventListener('click', () => { state.openStage = state.openStage === i ? -1 : i; renderStages(); });
    card.append(head);
    if (state.openStage === i) {
      const body = el('div', { class: 'stage-body' });
      body.append(el('div', { class: 'hint' }, esc(sch.help)));
      const vals = withDefaults(st, state.spec.geometry);
      if (state.spec.topcoat && APPLY_TYPES.includes(st.type)) {
        body.append(numberRow({ key: 'coat', label: 'Coat', kind: 'select', options: [['base', 'Base coat'], ['top', 'Top coat']], help: 'Which coating this stage applies. The first top-coat stage starts on the dried base coat.' }, st.coat || 'base', (v) => { st.coat = v; renderStages(); changed(); }));
      }
      const set = (d) => (v, dragging) => {
        st[d.key] = v;
        // first switch to a dip speed profile: start from a sensible slow-down of the current speed
        if (st.type === 'dip' && d.key === 'mode' && v !== 'constant') {
          const v0 = st.speed ?? STAGE_DEFAULTS.dip.speed, r = (x) => Math.max(0.01, Math.round(x * 100) / 100);
          if (st.speedEnd === undefined) st.speedEnd = r(v0 * 0.4);
          if (st.speed2 === undefined) st.speed2 = r(v0 * 0.7);
        }
        if (d.key === 'mode') renderStages();
        changed(dragging);
      };
      for (const d of sch.fields) {
        if (!fieldVisible(st, d) || !isMain(d)) continue;
        body.append(d.kind === 'select' ? numberRow(d, vals[d.key], set(d)) : sliderRow(d, vals[d.key], set(d)));
      }
      const more = el('details', { class: 'adv' }); more.append(el('summary', {}, 'More settings'));
      const lr = el('div', { class: 'row' }); lr.append(el('label', {}, 'Label'));
      const li = el('input', { type: 'text' }); li.value = st.label || ''; li.placeholder = sch.name;
      li.addEventListener('change', () => { st.label = li.value; renderStages(); changed(); });
      const lw = el('div', { class: 'inp' }); lw.append(li); lr.append(lw); more.append(lr);
      for (const d of sch.fields) if (fieldVisible(st, d) && !isMain(d)) more.append(numberRow(d, vals[d.key], set(d)));
      body.append(more);
      card.append(body);
    }
    box.append(card);
  });
}

// ---------------------------------------------------------------- Advanced
function renderAdvanced() {
  const box = $('#advForm'); box.innerHTML = '';
  const sp = state.spec;
  sp.metrics = sp.metrics || {};
  const s = resolveSubstrate(sp);
  sp.substrateOverrides = sp.substrateOverrides || {};
  for (const d of SUBSTRATE_OVERRIDES) box.append(sliderRow({ ...d, sl: [0, 70, 'lin'] }, sp.substrateOverrides[d.key] ?? s[d.key], (v, dr) => { sp.substrateOverrides[d.key] = v; changed(dr); }));
  box.append(sliderRow({ label: 'Surface roughness ratio', unit: '', min: 1, max: 3, step: 0.01, sl: [1, 2, 'lin'], help: 'True/projected area (Wenzel). Amplifies wetting or non-wetting.' }, sp.roughness || 1, (v, dr) => { sp.roughness = v; changed(dr); }));
  box.append(sliderRow({ label: 'Part heat-up time constant', unit: 's', min: 1, max: 1000, step: 1, sl: [2, 300, 'log'], help: 'How quickly the part follows the oven or air temperature (thin plastic ≈ 20–40 s).' }, sp.heatUpSeconds || 30, (v, dr) => { sp.heatUpSeconds = v; changed(dr); }));
  const L = partLength();
  const zone = sp.metrics.zone || [0, L];
  const z = el('div', { class: 'row' }); z.append(el('label', { title: 'Region used for statistics and findings.' }, 'Evaluation zone'));
  const zi = el('div', { class: 'inp' });
  const a = el('input', { type: 'number', step: 0.5 }), b = el('input', { type: 'number', step: 0.5 });
  a.value = zone[0]; b.value = Math.min(zone[1], L);
  const upd = () => { sp.metrics.zone = [Math.max(0, Number(a.value)), Math.min(L, Number(b.value))]; changed(); };
  a.addEventListener('change', upd); b.addEventListener('change', upd);
  zi.append(a, el('span', { class: 'unit' }, '–'), b, el('span', { class: 'unit' }, 'mm'));
  z.append(zi); box.append(z);
  box.append(numberRow({ key: 'minDryUm', label: 'Coverage threshold (dry)', unit: 'µm', min: 0, max: 1000, step: 0.01, optional: true, help: 'Areas thinner than this count as uncovered. Blank = 25% of the median.' }, sp.metrics.minDryUm ?? null, (v) => { sp.metrics.minDryUm = v ?? undefined; changed(); }));
  const res = el('div', { class: 'row sel' }); res.append(el('label', { title: 'Grid cells along × around the part.' }, 'Resolution'));
  const g = sp.grid || { ns: 120, nphi: 32 };
  const cur = g.ns <= 80 ? 'coarse' : g.ns >= 180 ? 'fine' : 'normal';
  const flat = sp.geometry.type === 'coupon';
  res.append(segmented([['coarse', 'Fast'], ['normal', 'Normal'], ['fine', 'Fine']], cur, (v) => {
    sp.grid = { coarse: { ns: 70, nphi: flat ? 6 : 20 }, normal: { ns: 120, nphi: flat ? 8 : 32 }, fine: { ns: 200, nphi: flat ? 12 : 48 } }[v];
    renderAdvanced(); changed(); previewGeometry();
  }));
  box.append(res);
}

function renderAll() { renderGeometry(); renderMaterials(); renderStages(); renderAdvanced(); $('#preset').value = state.spec.presetId || ''; }

// ---------------------------------------------------------------- geometry preview
const specKey = (s) => JSON.stringify(s.geometry) + s.surface + JSON.stringify(s.grid);
function previewGeometry(force) {
  if (!force && state.result && state.resultSpecKey === specKey(state.spec)) return;
  try {
    const geo = buildGeometry(state.spec);
    const sg = { Ni: geo.Ni, Nj: geo.Nj, N: geo.N, L: geo.L, ds: geo.ds, sE: geo.sE, dsR: geo.dsR, surface: geo.surface, flat: geo.flat, periodic: geo.periodic, s: Array.from(geo.s), phi: Array.from(geo.phi), A: Array.from(geo.A), B: Array.from(geo.B), area: geo.area, pos: Float32Array.from(geo.pos), nrm: Float32Array.from(geo.nrm), voidMask: geo.voidMask, edgeEnd: geo.edgeEnd, bevel: geo.bevel };
    view3d.setGeometry(sg);
    const st0 = state.spec.stages[0];
    view3d.tilt = st0 ? st0.tilt ?? defaultTilt(st0.type, state.spec.geometry) : defaultTilt('dwell', state.spec.geometry);
    view3d.setEffects([]);
    view3d.setField(new Float32Array(geo.N), [0, 1], state.cmap, null, [], new Uint8Array(geo.N).fill(1));
    $('#empty3d').style.display = state.result ? 'none' : 'flex';
    $('#ovl3d').innerHTML = `<div class="ov-stage">Ready</div><div>${geo.surface === 'inner' ? 'Inside of the bore (cut open to show it)' : 'Outer surface'} · ${fmt(geo.L * 1e3)} mm long</div>`;
    $('#v3d').className = 'view' + (state.tab === 'v3d' ? ' active' : '');
    if (state.result) { state.result = null; renderResultsPanel(); updateTimeline(); }
  } catch (e) { toast('Geometry error: ' + e.message, true); }
}

// ---------------------------------------------------------------- worker / running
let worker = null, jobId = 0;
function getWorker() {
  if (worker) return worker;
  /*WORKER_CREATE*/
  return worker;
}
function stopWorker() { if (worker) { worker.terminate(); worker = null; } }

function setRunning(on, msg) {
  state.running = on;
  $('#run').disabled = on; $('#stop').hidden = !on; $('#progress').hidden = !on;
  if (on) { $('#progress .bar i').style.width = '0%'; $('#progress .msg').textContent = msg || 'Starting…'; }
}

function validate(spec) {
  const errs = [];
  const g = spec.geometry;
  if (g.type === 'catheter' && g.id >= g.od) errs.push('Inner diameter must be smaller than the outer diameter.');
  if (!spec.stages.length) errs.push('Add at least one process stage.');
  if (!spec.stages.some((s) => ['dip', 'spray', 'drip', 'fill', 'vacuum'].includes(s.type))) errs.push('No stage applies coating: add a dip, spray, drip, fill or vacuum stage.');
  return errs;
}

let liveTimer = null;
function scheduleLive() {
  if (!state.live) return;
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => { if (state.running) { stopWorker(); setRunning(false); } run({ live: true }); }, 700);
}

function run(opts = {}) {
  if (state.running) return;
  const errs = validate(state.spec);
  if (errs.length) { if (!opts.live) toast(errs[0], true); return; }
  const id = ++jobId;
  setPlaying(false);
  setRunning(true);
  const w = getWorker();
  const spec = JSON.parse(JSON.stringify(state.spec));
  if (opts.live) spec.grid = { ns: 64, nphi: spec.geometry.type === 'coupon' ? 6 : 20 };
  w.onmessage = (e) => {
    const d = e.data; if (d.id !== id) return;
    if (d.type === 'progress') { $('#progress .bar i').style.width = (d.f * 100).toFixed(1) + '%'; $('#progress .msg').textContent = d.msg; }
    else if (d.type === 'result') { setRunning(false); onResult(d.result, spec, opts); }
    else if (d.type === 'error') { setRunning(false); toast('Simulation failed: ' + d.message, true); }
  };
  w.onerror = (e) => { setRunning(false); toast('Worker error: ' + e.message, true); stopWorker(); };
  w.postMessage({ cmd: 'run', id, spec });
}

function onResult(res, spec, opts) {
  state.result = res;
  res._id = `${Date.now().toString(36)}-${jobId}`;
  state.resultSpecKey = specKey(spec);
  prepareResult(res); refreshFieldOptions();
  view3d.setGeometry(res.geometry);
  $('#empty3d').style.display = 'none';
  renderResultsPanel(); updateTimeline(); updateHistory();
  if (opts.live) { state.p = res.frames.length - 1; updateViews(); return; }
  state.p = 0; updateViews();
  setPlaying(true);
  const m = res.metrics;
  toast(`Done in ${res.stats.wallSeconds.toFixed(1)} s — ${m.layers ? `base ${fmt(m.layers[0].dry.mean)} + top ${fmt(m.dry.mean)} µm dry` : `dry film ${fmt(m.dry.mean)} µm`}, coverage ${(m.coverage * 100).toFixed(0)}%. Playing the process…`);
}

// ---------------------------------------------------------------- frames, interpolation & fields
function prepareResult(res) {
  // two-coat runs: frames before the first top-coat stage carry the base coat (layer 0), later
  // ones the top coat (layer 1) on the frozen base coat (res.layers[0])
  const top = res.layers && res.layers.length ? resolveTopcoat(res.spec) : null;
  res._coats = top ? [resolveCoating(res.spec), top] : [resolveCoating(res.spec)];
  res._coat = res._coats[res._coats.length - 1]; // the coat the final metrics describe
  res._hp = (res.spec.precursorUm || 0.05) * 1e-6;
  const n = res.frames[0].h.length;
  res._buf = { h: new Float32Array(n), m: new Float32Array(n), alpha: new Float32Array(n), T: new Float32Array(n) };
  const vals = [];
  for (const fr of res.frames) for (let k = 0; k < n; k += 3) { const w = fr.h[k] - res._hp; if (w > 4 * res._hp) vals.push(w); }
  vals.sort((a, b) => a - b);
  res._wetRef = vals.length ? vals[Math.floor(vals.length / 2)] : 10e-6;
  res._stageColor = (si) => (si >= 0 ? SERIES[(STAGE_SCHEMAS[res.spec.stages[si].type].color - 1) % SERIES.length] : '#888');
}

function frameAt(p) {
  const res = state.result, F = res.frames;
  const i0 = clamp(Math.floor(p), 0, F.length - 1), i1 = Math.min(F.length - 1, i0 + 1), f = clamp(p - i0, 0, 1);
  const a = F[i0], b = F[i1], B = res._buf;
  for (const key of ['h', 'm', 'alpha', 'T']) { const A0 = a[key], A1 = b[key], O = B[key]; for (let k = 0; k < O.length; k++) O[k] = A0[k] + (A1[k] - A0[k]) * f; }
  const near = f < 0.5 ? a : b;
  return { h: B.h, m: B.m, alpha: B.alpha, T: B.T, mask: near.mask, t: a.t + (b.t - a.t) * f, label: near.label, stage: near.stage, aux: near.aux, layer: near.layer || 0 };
}
function coatOf(fr) { const C = state.result._coats; return C[Math.min(C.length - 1, (fr && fr.layer) || 0)]; }
// dry base coat (m) under the top coat in a two-coat run (0 before the top coat goes on)
function baseDry(fr, k) { const L = state.result.layers; return L && L.length && fr.layer === 1 ? L[0].dry[k] : 0; }

function fieldValues(fr, key) {
  const res = state.result, n = fr.h.length, out = new Float32Array(n);
  if (key === 'diff') {
    // final dry coating of this run vs that of A (A keeps no frames), whatever frame is shown;
    // the whole dry stack (base + top) for a two-coat run, so a base-coat change shows up too
    const d = finalDry(res), r = refDry(res), vm = res.geometry.voidMask;
    for (let k = 0; k < n; k++) out[k] = !r || (vm && vm[k]) ? NaN : d[k] - r[k];
    return out;
  }
  const hp = res._hp, sh = coatOf(fr).shrink || 0;
  for (let k = 0; k < n; k++) {
    const film = fr.h[k] > 4 * hp;
    switch (key) {
      case 'base': out[k] = (fr.layer === 1 ? baseDry(fr, k) : film ? fr.m[k] * (1 - sh * fr.alpha[k]) : 0) * 1e6; break;
      case 'stack': out[k] = (baseDry(fr, k) + (film ? fr.m[k] * (1 - sh * fr.alpha[k]) : 0)) * 1e6; break;
      case 'wet': out[k] = Math.max(0, fr.h[k] - hp) * 1e6; break;
      case 'dry': case 'state': out[k] = film ? fr.m[k] * (1 - sh * fr.alpha[k]) * 1e6 : 0; break;
      case 'phi': out[k] = film ? fr.m[k] / fr.h[k] : 0; break;
      case 'alpha': out[k] = film ? fr.alpha[k] : 0; break;
      case 'temp': out[k] = fr.T ? fr.T[k] - 273.15 : 25; break;
      case 'theta': out[k] = (res.theta[k] * 180) / Math.PI; break;
      default: out[k] = 0;
    }
  }
  return out;
}

// Animation colours: glossy liquid (light → deep blue with thickness) → matte dry film (sand) → cured (amber)
const C_THIN = [0.62, 0.86, 1.0], C_THICK = [0.10, 0.36, 0.86], C_DRY = [0.90, 0.80, 0.58], C_CURED = [0.82, 0.50, 0.20];
// What the 3D view draws for a frame (frameLiquid in core/drawn.js): the film layer, the tip
// pool as a meniscus body with the solver's volume, and liquid filling the bore (fill stage,
// plugs, held columns) as a body with curved menisci at its true ends, plus the check that the
// drawn liquid volume matches the solver's bookkeeping.
function liquidOf(fr) {
  const res = state.result, geo = res.geometry;
  if (!res._liqCache) res._liqCache = new Map();
  if (res._liqCache.has(fr)) return res._liqCache.get(fr);
  // contact angle at the tip (mean over the last row)
  let th = 0, c = 0; for (let j = 0; j < geo.Nj; j++) { const k = (geo.Ni - 1) * geo.Nj + j; if (res.theta && !geo.voidMask[k]) { th += res.theta[k]; c++; } }
  const liq = frameLiquid(geo, fr, res._hp, c ? th / c : 0.5);
  res._liqCache.set(fr, liq);
  return liq;
}
function poolBody(fr) { return liquidOf(fr).body; }
const HELD_TEXT = { fill: 'Bore filled', plug: 'Liquid plug', column: 'Liquid column held by capillarity', bath: 'Lumen below the bath meniscus' };

const C_BASE = [0.58, 0.68, 0.62]; // dried / cured base coat with no top coat over it (sage)
function stateColors(fr) {
  const res = state.result, c = coatOf(fr), n = fr.h.length, hp = res._hp;
  const rgb = new Float32Array(3 * n), gloss = new Float32Array(n), opa = new Float32Array(n).fill(1);
  const canDry = c.solids < c.phiMax, curing = c.cure.model !== 'none';
  const pool = fr.aux && fr.aux.pool, geo = res.geometry, body = poolBody(fr);
  const inPool = (k) => (body ? body.inBody[k] === 1 : false) || (!!pool && pool[0] > 1e-12 && geo.s[Math.floor(k / geo.Nj)] <= geo.poolReach[0]);
  for (let k = 0; k < n; k++) {
    if ((fr.mask && fr.mask[k] === 1) || inPool(k)) { rgb[3 * k] = 0.08; rgb[3 * k + 1] = 0.30; rgb[3 * k + 2] = 0.80; gloss[k] = 1; continue; } // flooded / bath / plug (the liquid body drawn over it is the see-through part)
    const w = fr.h[k] - hp;
    if (w <= 3 * hp) { if (baseDry(fr, k) > 0.02e-6) { rgb[3 * k] = C_BASE[0]; rgb[3 * k + 1] = C_BASE[1]; rgb[3 * k + 2] = C_BASE[2]; gloss[k] = 0.2; } continue; }
    const t = clamp(0.5 + 0.45 * Math.log10(w / res._wetRef), 0, 1);
    let r = C_THIN[0] + (C_THICK[0] - C_THIN[0]) * t, g = C_THIN[1] + (C_THICK[1] - C_THIN[1]) * t, b = C_THIN[2] + (C_THICK[2] - C_THIN[2]) * t;
    const phi = fr.m[k] / fr.h[k];
    const dd = canDry ? Math.pow(clamp((phi - c.solids) / (c.phiMax - c.solids), 0, 1), 0.6) : 0;
    r += (C_DRY[0] - r) * dd; g += (C_DRY[1] - g) * dd; b += (C_DRY[2] - b) * dd;
    const a = curing ? clamp(fr.alpha[k], 0, 1) : 0;
    r += (C_CURED[0] - r) * a; g += (C_CURED[1] - g) * a; b += (C_CURED[2] - b) * a;
    rgb[3 * k] = r; rgb[3 * k + 1] = g; rgb[3 * k + 2] = b;
    // wet liquid is glossy and see-through (thin films pale and clear, thick ones deep); a dry film
    // is matte and opaque; a cured HA film is a thin glossy layer
    const set = Math.max(dd, a);
    gloss[k] = (1 - set) + set * (0.1 + 0.3 * a);
    opa[k] = 0.35 + 0.5 * t + (1 - (0.35 + 0.5 * t)) * set;
  }
  return { rgb, gloss, opa };
}

// Hover text for one cell of the coating-state map
function stateText(fr, k, bare) {
  const res = state.result, c = coatOf(fr), hp = res._hp, bd = baseDry(fr, k);
  if (fr.mask && fr.mask[k] === 1) return 'Liquid-filled (bath, plug or full bore)';
  if (bare && bare[k]) return 'Bare';
  if (bd > 0 && fr.h[k] <= 4 * hp) return `Base coat only: <b>${fmt(bd * 1e6)}</b> µm dry (no top coat here)`;
  const wet = Math.max(0, fr.h[k] - hp) * 1e6, dry = fr.m[k] * (1 - (c.shrink || 0) * fr.alpha[k]) * 1e6;
  const phi = fr.m[k] / fr.h[k], dried = c.solids >= c.phiMax || phi >= c.phiMax - 0.02;
  const cure = c.cure.model !== 'none' ? ` · cure ${(fr.alpha[k] * 100).toFixed(0)}%` : '';
  const txt = dried ? `Dry film <b>${fmt(dry)}</b> µm${cure}` : `Liquid <b>${fmt(wet)}</b> µm wet (→ ${fmt(dry)} µm dry, ${(phi * 100).toFixed(0)}% solids)${cure}`;
  return bd > 0 ? `Top coat: ${txt} · on ${fmt(bd * 1e6)} µm base coat` : txt;
}

function rangeOf(vals, key) {
  if (key === 'phi' || key === 'alpha') return [0, 1];
  if (key === 'diff') {
    const a = Array.from(vals, Math.abs).filter(isFinite).sort((p, q) => p - q);
    const M = niceRange(0, Math.max(1e-3, a.length ? a[Math.min(a.length - 1, Math.floor(0.98 * a.length))] : 0))[1];
    return [-M, M];
  }
  let lo = Infinity, hi = -Infinity;
  for (const v of vals) { if (v < lo) lo = v; if (v > hi) hi = v; }
  if (key === 'dry' || key === 'wet' || key === 'base' || key === 'stack') {
    lo = 0;
    const s = Float32Array.from(vals).sort();
    const p = s[Math.min(s.length - 1, Math.floor(s.length * 0.995))];
    if (p > 0 && p < hi) hi = p;
  }
  if (key === 'temp') { lo = Math.min(lo, 20); hi = Math.max(hi, lo + 5); }
  return niceRange(lo, hi);
}

const MARKER_STYLE = { bath: ['Bath level', [0.3, 0.75, 1.0]], nozzle: ['Applicator', [0.95, 0.45, 0.25]], meniscus: ['Meniscus', [0.2, 0.85, 0.6]], front: ['Liquid front', [0.6, 0.55, 0.95]] };
function markersOf(fr) {
  const out = [];
  for (const [k, [label, rgb]] of Object.entries(MARKER_STYLE)) {
    const s = fr.aux?.[k];
    if (s !== undefined && s !== null && isFinite(s)) out.push({ s, label, rgb, color: `rgb(${rgb.map((c) => Math.round(c * 255)).join(',')})` });
  }
  return out;
}

function stageOf(fr) { return fr.stage >= 0 ? withDefaults(state.result.spec.stages[fr.stage], state.result.spec.geometry) : null; }

// What is happening, in plain words, plus the visual effects for the 3D view
function activityOf(fr, st) {
  const fx = [], bits = [];
  let bg = '';
  if (!st) return { fx, text: 'Before coating', bg };
  const inner = state.result.geometry.surface === 'inner';
  const ended = / \(end\)$/.test(fr.label);
  switch (st.type) {
    case 'plasma': bg = 'fx-plasma'; bits.push(`Plasma treating ${inner ? 'the bore' : 'the surface'}`); break;
    case 'dip': if (fr.aux.bath !== undefined && !ended) { fx.push({ kind: 'bath', s: fr.aux.bath }); bits.push(`Withdrawing from the bath at ${fr.aux.withdraw ? fmt(fr.aux.withdraw * 1e3) : st.speed} mm/s`); } else bits.push('Draining after dipping'); break;
    case 'spray': if (fr.aux.nozzle !== null && fr.aux.nozzle !== undefined) { fx.push({ kind: 'spray', s: fr.aux.nozzle }); bits.push(`Spraying ${st.flowMlMin} mL/min`); } else bits.push('Spray settling'); break;
    case 'drip': if (fr.aux.nozzle !== undefined && !ended) { fx.push({ kind: 'needle', s: fr.aux.nozzle, fromEnd: st.mode === 'pump' ? 'start' : st.endMm > st.startMm ? 'end' : 'start' }); bits.push(st.mode === 'pump' ? `Pumping coating in at ${st.pumpUlS} µL/s` : st.mode === 'bead' ? `Needle laying ${st.lines > 1 ? st.lines + ' beads' : 'a bead'} (${st.beadUlS} µL/s)` : 'Dispensing drops'); } else bits.push('Coating spreading and draining'); break;
    case 'fill': {
      const F = fr.aux || {};
      const tl = fr.t - (state.result.stageInfo[fr.stage]?.tStart ?? 0);
      if (ended || F.filling === undefined) { bits.push('Cartridge emptied — film left on the bore'); break; }
      if (F.nozzle !== undefined) fx.push({ kind: 'needle', s: F.nozzle, fromEnd: st.fillFrom === 'end' ? 'end' : 'start' });
      if (tl < (st.primeS || 0)) bits.push('Priming: coating pumped in and pulled through the tip by the withdraw pump');
      else if (F.nozzle !== undefined) bits.push('Withdraw pump stopped — cartridge filling');
      else if (!F.speed) bits.push(`Dwell: cartridge full, held by back-pressure (${st.dwellS} s)`);
      else bits.push(`Withdrawing at ${String(+(+st.withdrawMlMin).toPrecision(3))} mL/min — meniscus ${fmt(F.speed * 1e3)} mm/s`);
      break;
    }
    case 'vacuum': if (fr.aux.air) { fx.push({ kind: 'air', speed: fr.aux.air, dir: st.direction === 'back' ? -1 : 1, hot: false }); bits.push(`Vacuum drawing air through (${fmt(fr.aux.airScfh ?? 0)} SCFH)`); } else bits.push(`Vacuum pulling the liquid out${fr.aux.speed ? ` at ${fmt(fr.aux.speed * 1e3)} mm/s` : ''}`); break;
    case 'airflow':
      if (st.nozzleSpeed > 0 || st.airFlowScfh > 0) { const hot = st.airTempC > 40; fx.push({ kind: 'air', speed: st.airFlowScfh > 0 ? st.airFlowScfh / 4 : st.nozzleSpeed, dir: st.fromEnd === 'end' ? -1 : 1, hot }); bits.push(`${hot ? `Heated air ${st.airTempC} °C` : 'Air'} ${st.airFlowScfh > 0 ? st.airFlowScfh + ' SCFH' : fmt((st.nozzleSpeed * Math.PI * (st.nozzleDiaMm || 2) ** 2 / 4e6) / 7.8658e-6) + ' SCFH'} ${inner ? 'down the bore' : 'over the part'}`); if (hot) bg = 'fx-warm'; }
      if (jetScfh(st) > 0 && st.crossJetEnd !== 'none') { fx.push({ kind: 'cross', end: st.crossJetEnd }); bits.push(st.crossJetEnd === 'end' ? `horizontal jets ${fmt(jetScfh(st))} SCFH blowing into the long side of the bevel, ejecting excess off the tip` : `horizontal jets ${fmt(jetScfh(st))} SCFH across the top opening`); }
      if (fr.aux && fr.aux.meniscus !== undefined && fr.aux.front !== undefined) bits.push('liquid plug in the bore');
      break;
    case 'dwell': bits.push(`Resting at ${st.tempC} °C — levelling, draining and drying`); break;
    case 'cure': if (st.mode === 'uv') { bg = 'fx-uv'; bits.push(`UV exposure ${st.uvIntensity} mW/cm²`); } else { bg = 'fx-oven'; bits.push(`Oven at ${st.tempC} °C`); } break;
    default: break;
  }
  return { fx: ended ? [] : fx, text: bits.join(' · '), bg: ended ? '' : bg };
}

function fmtTime(t) { if (t < 120) return t.toFixed(t < 10 ? 1 : 0) + ' s'; const m = Math.floor(t / 60), s = Math.round(t % 60); return `${m}:${String(s).padStart(2, '0')} min`; }

function updateViews() {
  const res = state.result; if (!res) return;
  const fieldDef = FIELDS.find((f) => f.key === state.field);
  const fr = frameAt(state.p);
  const st = stageOf(fr);
  const vals = fieldValues(fr, state.field);
  const range = rangeOf(vals, state.field === 'state' ? 'dry' : state.field);
  const marks = markersOf(fr);
  const hp = res._hp;
  if (state.field === 'diff') {
    $('#legend').innerHTML = `<span class="lg-num" title="Final dry film of this run minus that of reference A: blue = thinner, orange = thicker">vs A ${fmt(range[0])}</span><i class="lg-grad" style="background:${gradientCSS('diverge')}"></i><span class="lg-num">+${fmt(range[1])} µm</span>`;
  } else if (state.field === 'state') {
    $('#legend').innerHTML = `<span class="lg"><i style="background:linear-gradient(90deg,rgb(158,219,255),rgb(26,92,219))"></i>liquid (thin → thick)</span><span class="lg"><i style="background:rgb(230,204,148)"></i>dry</span>${res._coats.some((c) => c.cure.model !== 'none') ? '<span class="lg"><i style="background:rgb(209,128,51)"></i>cured</span>' : ''}${res.layers && res.layers.length ? '<span class="lg"><i style="background:rgb(148,173,158)"></i>base coat</span>' : ''}<span class="lg"><i style="background:#80858f"></i>bare</span>`;
  } else {
    $('#legend').innerHTML = `<span class="lg-num">${state.field !== 'temp' && state.field !== 'theta' ? 'bare · ' : ''}${fmt(range[0])}</span><i class="lg-grad" style="background:${gradientCSS(state.cmap)}"></i><span class="lg-num">${fmt(range[1])} ${fieldDef.unit}</span>`;
  }
  const film = new Float32Array(fr.h.length);
  let hmax = 0; for (let k = 0; k < film.length; k++) { film[k] = Math.max(0, fr.h[k] - hp); if (!(fr.mask && fr.mask[k] === 1)) hmax = Math.max(hmax, film[k]); }
  // Coating thickness magnifier: slider 0 = true scale, 100 = 20× the auto scale (at least
  // ×2000, enough to see a 1 µm dry film). Auto (`autoMagnifier`): thick wet films are drawn
  // well inside the bore (a drained bore must not look full), and drying and draining show at
  // a fixed scale.
  if (res._mag === undefined) res._mag = autoMagnifier(res.geometry, res.frames, hp);
  const eAuto = res._mag.e, eMax = Math.max(20 * eAuto, 2000);
  if (!state.exagTouched) $('#exag').value = Math.round((100 * Math.log(eAuto)) / Math.log(eMax));
  view3d.exag = Math.pow(eMax, Number($('#exag').value) / 100);
  $('#exagVal').textContent = view3d.exag < 1.05 ? 'true scale' : `×${fmt(view3d.exag, 2)}`;
  view3d.cutaway = $('#cutaway').checked;
  const sec = Number($('#section').value), Lmm = res.geometry.L * 1e3;
  view3d.secZ = sec > 0 ? (sec / 100) * res.geometry.L * 0.995 : null;
  $('#sectionVal').textContent = sec > 0 ? `${fmt((sec / 100) * Lmm * 0.995, 3)} mm` : 'off';
  view3d.tilt = st ? st.tilt ?? defaultTilt(st.type, res.spec.geometry) : (res.spec.stages[0]?.tilt ?? defaultTilt(res.spec.stages[0]?.type, res.spec.geometry));
  const liq = liquidOf(fr), body = liq.body;
  let bare = null;
  if (!['theta', 'temp', 'diff'].includes(state.field)) { bare = new Uint8Array(film.length); for (let k = 0; k < film.length; k++) bare[k] = fr.h[k] <= 4 * hp && !(fr.mask && fr.mask[k] === 1) && !(body && body.inBody[k]) && !((state.field === 'state' || state.field === 'base' || state.field === 'stack') && baseDry(fr, k) > 0.02e-6) ? 1 : 0; }
  const act = activityOf(fr, st);
  const fill = liq.fill, dfilm = liq.film;
  const LIQ = { rgb: [0.08, 0.30, 0.80], gloss: 1 };
  const pb = [body && state.field === 'state' ? { ...body, ...LIQ } : body, liq.held ? { ...liq.held, ...LIQ } : null];
  if (state.field === 'state') { const sc = stateColors(fr); view3d.setField(vals, range, state.cmap, dfilm, marks, bare, sc.rgb, sc.gloss, fill, pb, sc.opa); }
  else if (state.field === 'diff') view3d.setField(vals, range, 'diverge', dfilm, marks, null, diffColors(vals, range[1]), null, fill, pb);
  else view3d.setField(vals, range, state.cmap, dfilm, marks, bare, null, null, fill, pb);
  view3d.liquidCheck = { expected: liq.expected, drawn: liq.drawn, held: liq.held ? liq.held.Vheld : 0, heldKind: liq.held ? liq.held.kind : null };
  view3d.setEffects(state.tab === 'v3d' ? act.fx : []);
  $('#v3d').className = 'view' + (state.tab === 'v3d' ? ' active' : '') + (act.bg ? ' ' + act.bg : '');
  let Tm = 0; for (const v of fr.T) Tm += v; Tm = Tm / fr.T.length - 273.15;
  $('#ovl3d').innerHTML = `<div class="ov-stage" style="border-color:${st ? res._stageColor(fr.stage) : '#888'}">${esc(fr.label.replace(/ \(end\)$/, ''))}</div>`
    + `<div>${esc(act.text)}</div>${body && body.Vpool > 1e-11 ? `<div>Pool held at the tip: ${fmt(body.Vpool * 1e9, 2)} µL${body.Vfilm > 0.02 * body.Vpool ? ` (+${fmt(body.Vfilm * 1e9, 2)} µL of film it covers)` : ''}, ${fmt(body.height * 1e3, 2)} mm up from the bevel point</div>` : ''}${liq.held ? `<div>${HELD_TEXT[liq.held.kind] || 'Liquid fills the bore'}: ${fmt(liq.held.Vheld * 1e9, 3)} µL from ${fmt(liq.held.top * 1e3, 3)} to ${fmt(Math.min(liq.held.b, res.geometry.L) * 1e3, 3)} mm</div>` : ''}${liq.expected > 1e-12 ? `<div class="muted" id="liqCheck">Liquid on the part ${fmt(liq.expected * 1e9, 3)} µL · drawn at true scale ${fmt(liq.drawn * 1e9, 3)} µL</div>` : ''}<div class="muted">t = ${fmtTime(fr.t)} · part ${Tm.toFixed(0)} °C</div>`
    + (view3d.radial > 1.01 ? `<div class="muted">Radius drawn ×${fmt(view3d.radial)} for visibility</div>` : '')
    + (view3d.secZ != null ? `<div class="muted">Section at ${fmt(view3d.secZ * 1e3, 3)} mm from the proximal end</div>` : '')
    + (state.field !== 'diff' && view3d.exag >= 1.05 ? `<div class="muted">Coating drawn ×${fmt(view3d.exag, 2)} thicker than true scale</div>` : '');
  if (state.field === 'state') {
    // same liquid / dry / cured colours as the 3D view, so the legend holds for both
    const sc = stateColors(fr), rgb = sc.rgb;
    for (let k = 0; k < bare.length; k++) if (bare[k]) { rgb[3 * k] = 0.50; rgb[3 * k + 1] = 0.52; rgb[3 * k + 2] = 0.56; }
    heatmap.set(res.geometry, vals, range, state.cmap, 'µm dry', marks, { rgb, describe: (k) => stateText(fr, k, bare) });
  } else if (state.field === 'diff') {
    const d = finalDry(res), r = refDry(res), what = isStack(res) || refIsStack() ? 'dry stack' : 'dry film';
    heatmap.set(res.geometry, vals, range, 'diverge', 'µm', marks, { rgb: diffColors(vals, range[1]), describe: (k) => (isFinite(vals[k]) ? `<b>${vals[k] >= 0 ? '+' : ''}${fmt(vals[k])}</b> µm vs A<div class="muted">final ${what}: this run ${fmt(d[k])} µm · A ${fmt(r[k])} µm</div>` : 'No reference data here (outside part A)') });
  } else heatmap.set(res.geometry, vals, range, state.cmap, fieldDef.unit, marks);
  $('#tlInfo').textContent = `${fmtTime(fr.t)} / ${fmtTime(res.frames[res.frames.length - 1].t)}`;
  $('#frame').value = Math.round(state.p * 100);
  if (state.tab === 'charts') updateProfiles(vals, fieldDef, marks, fr.t);
  for (const c of [chThick, chCure, chTemp, chVisc]) { c.cursorX = fr.t; if (state.tab === 'charts') c.draw(); }
}

function updateProfiles(vals, fieldDef, marks, t) {
  const res = state.result;
  const { Ni, Nj } = res.geometry;
  const label = state.field === 'state' ? 'Dry film thickness' : fieldDef.label, unit = state.field === 'state' ? 'µm' : fieldDef.unit;
  const sx = res.geometry.s.map((v) => v * 1e3);
  const mean = [], lo = [], hi = [];
  for (let i = 0; i < Ni; i++) {
    let a = 0, w = 0, mn = Infinity, mx = -Infinity;
    for (let j = 0; j < Nj; j++) { const k = i * Nj + j, ar = res.geometry.area[k], v = vals[k]; if (!isFinite(v)) continue; a += v * ar; w += ar; mn = Math.min(mn, v); mx = Math.max(mx, v); }
    mean.push(w > 0 ? a / w : NaN); lo.push(w > 0 ? mn : NaN); hi.push(w > 0 ? mx : NaN);
  }
  // Thickness profiles: keep the evaluation zone readable when a tip deposit or edge bead is far
  // thicker than the rest (it is clipped and its peak value noted), and grey out what lies outside the zone.
  const Lmm = res.geometry.L * 1e3, zone = res.metrics?.zoneMm || [0, Lmm];
  const shade = [];
  if (zone[0] > 1e-6) shade.push({ x0: 0, x1: zone[0], label: 'outside zone' });
  if (zone[1] < Lmm - 1e-6) shade.push({ x0: zone[1], x1: Lmm, label: 'outside zone' });
  let yMax = null;
  if (['state', 'dry', 'wet'].includes(state.field)) {
    const inZ = []; let all = 0;
    if (state.ref && state.field !== 'wet') for (const v of state.ref.axial.mean) if (isFinite(v)) all = Math.max(all, v);
    for (let i = 0; i < Ni; i++) { if (isFinite(hi[i])) all = Math.max(all, hi[i]); if (sx[i] >= zone[0] && sx[i] <= zone[1] && isFinite(hi[i])) inZ.push(hi[i]); }
    if (state.ref && state.field !== 'wet') state.ref.axial.s.forEach((x, i) => { const v = state.ref.axial.mean[i]; if (x >= zone[0] && x <= zone[1] && isFinite(v) && v !== null) inZ.push(v); });
    inZ.sort((p, q) => p - q);
    if (inZ.length > 3) {
      const cap = 1.3 * inZ[Math.min(inZ.length - 1, Math.floor(0.98 * inZ.length))];
      if (cap > 0 && all > 1.5 * cap) yMax = cap;
    }
  }
  const series = [{ name: state.ref && ['state', 'dry'].includes(state.field) ? (state.p >= res.frames.length - 1.001 ? 'This run (final)' : `This run at ${fmtTime(t ?? 0)}`) : 'Mean around the part', x: sx, y: mean, color: SERIES[0], band: { lo, hi } }];
  if (state.ref && ['state', 'dry'].includes(state.field)) series.push({ name: 'Reference A (final)', x: state.ref.axial.s, y: state.ref.axial.mean, color: SERIES[3], dash: true });
  chAxial.set({ title: `${label} along the part (band = min–max around)`, xlabel: 's (mm)', ylabel: unit, yMax, shade, xfmt: (v) => `s = ${fmt(v)} mm`, series, markers: marks.map((m) => ({ x: m.s * 1e3, label: m.label })) });
  const cm = new Array(Nj).fill(0), cw = new Array(Nj).fill(0);
  for (let i = 0; i < Ni; i++) { if (sx[i] < zone[0] || sx[i] > zone[1]) continue; for (let j = 0; j < Nj; j++) { const k = i * Nj + j, ar = res.geometry.area[k]; if (isFinite(vals[k])) { cm[j] += vals[k] * ar; cw[j] += ar; } } }
  if (cw.some((w) => !(w > 0))) { cm.fill(0); cw.fill(0); for (let i = 0; i < Ni; i++) for (let j = 0; j < Nj; j++) { const k = i * Nj + j, ar = res.geometry.area[k]; if (isFinite(vals[k])) { cm[j] += vals[k] * ar; cw[j] += ar; } } }
  if (!res.geometry.flat) chCirc.set({ title: `${label} around the circumference${shade.length ? ' (evaluation zone)' : ''}`, xlabel: 'angle φ (°)', ylabel: unit, series: [{ name: 'Mean along the part', x: res.geometry.phi.map((p) => (p * 180) / Math.PI), y: cm.map((c, j) => c / cw[j]), color: SERIES[1] }] });
  else { const W = res.spec.geometry.width; chCirc.set({ title: `${label} across the width`, xlabel: 'x (mm)', ylabel: unit, series: [{ name: 'Mean', x: cm.map((_, j) => -W / 2 + ((j + 0.5) * W) / Nj), y: cm.map((c, j) => c / cw[j]), color: SERIES[1] }] }); }
}

function updateHistory() {
  const res = state.result; if (!res) return;
  const H = res.history, t = H.map((h) => h.t);
  const markers = res.stageInfo.map((s) => ({ x: s.tStart, label: s.label }));
  chThick.set({ title: 'Average film thickness', xlabel: 't (s)', ylabel: 'µm', markers, series: [
    { name: 'Wet', x: t, y: H.map((h) => h.wet * 1e6), color: SERIES[0] },
    { name: 'Dry', x: t, y: H.map((h) => h.dry * 1e6), color: SERIES[1] },
    ...(state.ref && state.ref.id !== res._id ? [{ name: 'Dry (A)', x: state.ref.history.t, y: state.ref.history.dry, color: SERIES[3], dash: true }] : [])] });
  chCure.set({ title: 'Degree of cure', xlabel: 't (s)', ylabel: 'α', markers, series: [{ name: 'Cure', x: t, y: H.map((h) => h.alpha), color: SERIES[2] }] });
  chTemp.set({ title: 'Part temperature (average)', xlabel: 't (s)', ylabel: '°C', markers, series: [{ name: 'Part', x: t, y: H.map((h) => h.Tpart ?? h.T), color: SERIES[3] }] });
  chVisc.set({ title: 'Peak viscosity — film setting (log)', xlabel: 't (s)', ylabel: 'cP', logY: true, markers, series: [{ name: 'Viscosity', x: t, y: H.map((h) => h.muMax * 1e3), color: SERIES[6] }] });
}

// ---------------------------------------------------------------- timeline & playback
function updateTimeline() {
  const res = state.result;
  const f = $('#frame');
  f.max = res ? (res.frames.length - 1) * 100 : 0; f.value = Math.round(state.p * 100); f.disabled = !res;
  $('#play').disabled = !res; $('#rec').disabled = !res;
  const bar = $('#stagebar'); bar.innerHTML = '';
  if (!res) { $('#tlInfo').textContent = 'No results yet'; return; }
  const n = res.frames.length - 1;
  let start = 0;
  res.spec.stages.forEach((st, si) => {
    let last = start;
    for (let i = start; i <= n; i++) if (res.frames[i].stage === si) last = i;
    const seg = el('div', { class: 'seg-st', title: `${st.label || STAGE_SCHEMAS[st.type].name} — click to jump` });
    seg.style.width = (((last - start) / n) * 100) + '%'; seg.style.background = res._stageColor(si);
    seg.textContent = st.label || STAGE_SCHEMAS[st.type].name;
    const s0 = start;
    seg.addEventListener('click', () => { setPlaying(false); state.p = s0; updateViews(); });
    bar.append(seg);
    start = last;
  });
}

let raf = null, lastTick = 0;
function setPlaying(on) {
  if (!state.result) { state.playing = false; return; }
  state.playing = on;
  $('#play').innerHTML = on ? '❚❚' : '▶';
  if (on && state.p >= state.result.frames.length - 1.001) state.p = 0;
  cancelAnimationFrame(raf);
  if (!on) return;
  lastTick = performance.now();
  const tick = (now) => {
    if (!state.playing || !state.result) return;
    const dt = Math.min(0.1, (now - lastTick) / 1000); lastTick = now;
    state.p += dt * 8 * state.speed;
    if (state.p >= state.result.frames.length - 1) { state.p = state.result.frames.length - 1; updateViews(); setPlaying(false); if (recorder) stopRecording(); return; }
    updateViews();
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

let recorder = null, chunks = [];
function startRecording() {
  if (!state.result) return;
  const cv = view3d.canvas;
  if (!cv.captureStream || typeof MediaRecorder === 'undefined') { toast('Video recording is not supported in this browser', true); return; }
  document.querySelector('#tabs button[data-tab=v3d]').click();
  const type = ['video/webm;codecs=vp9', 'video/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
  recorder = new MediaRecorder(cv.captureStream(30), type ? { mimeType: type, videoBitsPerSecond: 6e6 } : {});
  chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  recorder.onstop = () => { const a = el('a'); a.href = URL.createObjectURL(new Blob(chunks, { type: 'video/webm' })); a.download = 'coatsim-process.webm'; a.click(); recorder = null; $('#rec').classList.remove('on'); toast('Animation saved (coatsim-process.webm)'); };
  recorder.start();
  $('#rec').classList.add('on');
  state.p = 0; setPlaying(true);
}
function stopRecording() { if (recorder && recorder.state !== 'inactive') recorder.stop(); }

// ---------------------------------------------------------------- A/B comparison
// A reference run ("A") is pinned as a compact snapshot (final dry film, axial profile, history and
// metrics) so it survives changing presets, re-running and reloading the page.
const REF_KEY = 'coatsim.ref';
const r4 = (v) => (isFinite(v) ? +v.toPrecision(4) : null);
function runName(spec) { const p = PRESETS.find((x) => x.id === spec.presetId); return p ? p.name : 'Custom setup'; }
function snapshotOf(res) {
  const geo = res.geometry, fr = res.frames[res.frames.length - 1], dry = fieldValues(fr, 'dry'), { Ni, Nj } = geo;
  const s = [], mean = [];
  for (let i = 0; i < Ni; i++) {
    let a = 0, w = 0;
    for (let j = 0; j < Nj; j++) { const k = i * Nj + j; if (geo.voidMask && geo.voidMask[k]) continue; a += dry[k] * geo.area[k]; w += geo.area[k]; }
    s.push(r4(geo.s[i] * 1e3)); mean.push(w > 0 ? r4(a / w) : null);
  }
  const m = res.metrics, H = res.history;
  return {
    id: res._id, name: runName(res.spec), when: new Date().toISOString(), spec: res.spec,
    geo: { Ni, Nj, L: geo.L, flat: !!geo.flat, s: Array.from(geo.s), voidMask: geo.voidMask ? Array.from(geo.voidMask) : null },
    dry: Array.from(dry, r4), axial: { s, mean },
    // total dry coating for the difference map: the stack (base + top) of a two-coat run
    stack: isStack(res) ? Array.from(finalDry(res), r4) : null,
    history: { t: H.map((h) => r4(h.t)), dry: H.map((h) => r4(h.dry * 1e6)) },
    metrics: { dry: m.dry, stack: m.stack ? { mean: m.stack.mean, p5: m.stack.p5, p95: m.stack.p95, cov: m.stack.cov } : null, coverage: m.coverage, cureMean: m.cureMean, cureOn: res._coat.cure.model !== 'none', zoneMm: m.zoneMm, defects: m.defects.map((d) => ({ severity: d.severity, title: d.title })) },
  };
}
function saveRef() { try { if (state.ref) localStorage.setItem(REF_KEY, JSON.stringify(state.ref)); else localStorage.removeItem(REF_KEY); } catch { /* storage full or unavailable: the reference lasts for this session */ } }
function loadRef() { try { const r = JSON.parse(localStorage.getItem(REF_KEY)); return r && r.geo && r.dry ? r : null; } catch { return null; } }
function setRef(snap) {
  state.ref = snap;
  saveRef(); refreshFieldOptions();
  if (!snap && state.field === 'diff') { state.field = 'dry'; $('#field').value = 'dry'; }
  renderResultsPanel(); updateHistory(); updateViews();
}
// The difference map compares the total dry coating: the dry stack (base + top) for a two-coat run,
// the dry film otherwise. (A snapshot pinned before v0.24.3 has no stack and falls back to its top coat.)
function isStack(res) { return !!(res.layers && res.layers.length); }
function refIsStack() { return !!(state.ref && state.ref.stack); }
function refDry(res) {
  if (!state.ref || !res) return null;
  if (res._refFor !== state.ref.id) { res._refDry = resampleField(state.ref.geo, (state.ref.stack || state.ref.dry).map((v) => (v === null ? NaN : v)), res.geometry); res._refFor = state.ref.id; }
  return res._refDry;
}
function finalDry(res) { if (!res._finalDry) res._finalDry = fieldValues(res.frames[res.frames.length - 1], isStack(res) ? 'stack' : 'dry'); return res._finalDry; }
function refreshFieldOptions() {
  const sel = $('#field'), keep = state.field;
  sel.innerHTML = '';
  const two = !!(state.result && state.result.layers && state.result.layers.length);
  const ok = (f) => (!f.needsRef || state.ref) && (!f.needsLayers || two);
  const lab = (f) => (two && f.key === 'dry' ? 'Top coat dry film' : (two || refIsStack()) && f.key === 'diff' ? 'Final dry stack − reference A' : f.label);
  for (const f of FIELDS) if (ok(f)) sel.append(el('option', { value: f.key }, esc(lab(f))));
  sel.value = FIELDS.some((f) => f.key === keep && ok(f)) ? keep : 'state';
  state.field = sel.value;
}
function diffColors(vals, M) {
  const rgb = new Float32Array(3 * vals.length);
  for (let k = 0; k < vals.length; k++) {
    const v = vals[k];
    if (!isFinite(v)) { rgb[3 * k] = 0.30; rgb[3 * k + 1] = 0.31; rgb[3 * k + 2] = 0.34; continue; }
    const c = colorAt('diverge', 0.5 + 0.5 * clamp(v / M, -1, 1));
    rgb[3 * k] = c[0] / 255; rgb[3 * k + 1] = c[1] / 255; rgb[3 * k + 2] = c[2] / 255;
  }
  return rgb;
}

// Plain-language label and values for one setting difference (A → this run)
const COAT_KEYS = { mu0: ['Viscosity', 'cP', 1e3], solids: ['Solids content', '%', 100], phiMax: ['Max. solids (dry)', '%', 100], evap0: ['Drying rate', 'µm/s', 1], d: ['Surface tension (dispersive)', 'mN/m', 1], p: ['Surface tension (polar)', 'mN/m', 1] };
function describeDiffs(a, b) {
  const out = [], seen = new Set();
  const na = a.stages?.length || 0, nb = b.stages?.length || 0;
  if (na !== nb) out.push({ label: 'Process stages', a: `${na} stages`, b: `${nb} stages` });
  const val = (v, scale = 1, unit = '') => (v === undefined ? 'default' : typeof v === 'number' ? `${fmt(v * scale)}${unit ? ' ' + unit : ''}` : String(v).replace(/_/g, ' '));
  for (const d of diffSpecs(a, b)) {
    let m;
    if ((m = d.path.match(/^stages\[(\d+)\]\.(\w+)/))) {
      const i = +m[1], key = m[2];
      if (i >= Math.min(na, nb)) continue;
      const sa = a.stages[i], sb = b.stages[i], name = sb.label || STAGE_SCHEMAS[sb.type]?.name || sb.type;
      if (key === 'type' || sa.type !== sb.type) { if (!seen.has('t' + i)) out.push({ label: `Stage ${i + 1}`, a: sa.label || STAGE_SCHEMAS[sa.type]?.name, b: name }); seen.add('t' + i); continue; }
      if (key === 'label') continue;
      const f = STAGE_SCHEMAS[sb.type]?.fields.find((x) => x.key === key), defA = withDefaults({ type: sa.type }, a.geometry), defB = withDefaults({ type: sb.type }, b.geometry);
      const va = sa[key] ?? defA[key], vb = sb[key] ?? defB[key];
      if (va === vb || seen.has(i + key)) continue; seen.add(i + key);
      const opt = (v) => f?.options?.find((o) => o[0] === v)?.[1];
      out.push({ label: `${name} — ${f ? f.label : key}`, a: opt(va) ?? val(va, 1, f?.unit), b: opt(vb) ?? val(vb, 1, f?.unit) });
    } else if (d.path.startsWith('geometry.points')) {
      if (!seen.has('pts')) out.push({ label: 'Part — measured profile', a: 'profile A', b: 'changed' }); seen.add('pts');
    } else if ((m = d.path.match(/^geometry\.(\w+)/))) {
      const f = GEOMETRY_SCHEMAS[b.geometry.type]?.fields.find((x) => x.key === m[1]) || GEOMETRY_SCHEMAS[a.geometry.type]?.fields.find((x) => x.key === m[1]);
      out.push({ label: m[1] === 'type' ? 'Part type' : `Part — ${f ? f.label : m[1]}`, a: val(d.a, 1, f?.unit), b: val(d.b, 1, f?.unit) });
    } else if ((m = d.path.match(/^coatingOverrides\.(\w+)/))) {
      if (m[1] === 'cure') { if (!seen.has('cure')) out.push({ label: 'Coating — cure kinetics', a: 'A', b: 'changed' }); seen.add('cure'); continue; }
      const [lab, unit, sc] = COAT_KEYS[m[1]] || [m[1], '', 1];
      const res = (sp) => { try { return resolveCoating(sp)[m[1]]; } catch { return undefined; } };
      out.push({ label: `Coating — ${lab}`, a: val(d.a ?? res(a), sc, unit), b: val(d.b ?? res(b), sc, unit) });
    } else if ((m = d.path.match(/^topcoat\.coatingOverrides\.(\w+)/))) {
      if (m[1] === 'cure') { if (!seen.has('tcure')) out.push({ label: 'Top coat — cure kinetics', a: 'A', b: 'changed' }); seen.add('tcure'); continue; }
      const [lab, unit, sc] = COAT_KEYS[m[1]] || [m[1], '', 1];
      const res = (sp) => { try { return resolveTopcoat(sp)?.[m[1]]; } catch { return undefined; } };
      out.push({ label: `Top coat — ${lab}`, a: val(d.a ?? res(a), sc, unit), b: val(d.b ?? res(b), sc, unit) });
    } else if (d.path === 'topcoat.coating' || d.path === 'topcoat') { if (!seen.has('tc')) out.push({ label: 'Top coat', a: COATINGS[a.topcoat?.coating]?.name || 'none', b: COATINGS[b.topcoat?.coating]?.name || 'none' }); seen.add('tc'); }
    else if (d.path === 'coating') out.push({ label: 'Coating', a: COATINGS[d.a]?.name || d.a, b: COATINGS[d.b]?.name || d.b });
    else if (d.path === 'substrate') out.push({ label: 'Part material', a: SUBSTRATES[d.a]?.name || d.a, b: SUBSTRATES[d.b]?.name || d.b });
    else if (d.path.startsWith('grid')) { if (!seen.has('grid')) out.push({ label: 'Resolution', a: `${a.grid?.ns}×${a.grid?.nphi}`, b: `${b.grid?.ns}×${b.grid?.nphi}` }); seen.add('grid'); }
    else out.push({ label: d.path.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/\./g, ' — '), a: val(d.a), b: val(d.b) });
  }
  return out;
}

function compareHTML(res) {
  const A = state.ref, m = res.metrics, ma = A.metrics;
  const cureOn = res._coat.cure.model !== 'none' || ma.cureOn;
  const delta = (b, a, digits, unit, pct) => { if (!isFinite(a) || !isFinite(b)) return ''; const dv = b - a; const rel = pct && Math.abs(a) > 1e-12 ? `<br><small>${dv >= 0 ? '+' : '−'}${Math.abs((dv / a) * 100).toFixed(0)}%</small>` : ''; const cls = Math.abs(dv) < 1e-9 ? '' : dv > 0 ? 'up' : 'dn'; return `<span class="${cls}">${dv >= 0 ? '+' : '−'}${Math.abs(dv).toFixed(digits)}${unit}</span>${rel}`; };
  const row = (k, a, b, d) => `<tr><td>${k}</td><td>${a}</td><td>${b}</td><td>${d}</td></tr>`;
  const sev = (list, s) => list.filter((d) => d.severity === s).length;
  const fd = (list) => `${sev(list, 'high')} / ${sev(list, 'medium')}`;
  const p = (v) => (v * 100).toFixed(v > 0.995 && v < 1 ? 1 : 0);
  // difference map over this run's evaluation zone
  const fr = res.frames[res.frames.length - 1], d = fieldValues(fr, 'diff'), geo = res.geometry, z = m.zoneMm || [0, geo.L * 1e3];
  const tol = Math.max(0.01, 0.05 * ((ma.stack && A.stack ? ma.stack.mean : ma.dry.mean) || 0));
  const what = isStack(res) || refIsStack() ? 'dry stack' : 'dry film';
  const st = diffStats(d, geo.area, (k) => { const s = geo.s[Math.floor(k / geo.Nj)] * 1e3; return s >= z[0] && s <= z[1]; }, tol);
  const sameGrid = A.geo.Ni === geo.Ni && A.geo.Nj === geo.Nj && Math.abs(A.geo.L - geo.L) < 1e-9;
  const diffs = describeDiffs(A.spec, res.spec);
  const dl = (x) => `<tr><td>${esc(x.label)}</td><td>${esc(x.a ?? '')}</td><td>→ ${esc(x.b ?? '')}</td></tr>`;
  const at = st.kmax >= 0 ? ` at s = ${fmt(geo.s[Math.floor(st.kmax / geo.Nj)] * 1e3)} mm` : '';
  return `<div class="cmp">
    <h4>Compared with reference A</h4>
    <div class="hint cmp-name" title="${esc(A.name)}">A: ${esc(A.name)}</div><div class="hint">pinned ${new Date(A.when).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}</div>
    <table class="data cmp-t"><tr><th></th><th>A</th><th>This run</th><th>Δ</th></tr>
      ${row(m.stack || ma.stack ? 'Top coat dry, µm' : 'Dry film, µm', fmt(ma.dry.mean), fmt(m.dry.mean), delta(m.dry.mean, ma.dry.mean, Math.abs(m.dry.mean - ma.dry.mean) < 0.1 ? 3 : 2, '', true))}
      ${row(m.stack || ma.stack ? 'Top coat P5–P95, µm' : 'P5–P95, µm', `${fmt(ma.dry.p5)}–${fmt(ma.dry.p95)}`, `${fmt(m.dry.p5)}–${fmt(m.dry.p95)}`, '')}
      ${row(m.stack || ma.stack ? 'Top coat CoV' : 'Uniformity (CoV)', (ma.dry.cov * 100).toFixed(0) + '%', (m.dry.cov * 100).toFixed(0) + '%', delta(m.dry.cov * 100, ma.dry.cov * 100, 0, ' pt'))}
      ${m.stack || ma.stack ? row('Dry stack, µm', ma.stack ? fmt(ma.stack.mean) : '—', m.stack ? fmt(m.stack.mean) : '—', m.stack && ma.stack ? delta(m.stack.mean, ma.stack.mean, 2, '', true) : '') + row('<b>Stack CoV</b>', ma.stack ? (ma.stack.cov * 100).toFixed(1) + '%' : '—', m.stack ? (m.stack.cov * 100).toFixed(1) + '%' : '—', m.stack && ma.stack ? delta(m.stack.cov * 100, ma.stack.cov * 100, 1, ' pt') : '') : ''}
      ${row('Coverage', p(ma.coverage) + '%', p(m.coverage) + '%', delta(m.coverage * 100, ma.coverage * 100, 1, ' pt'))}
      ${cureOn ? row('Cured', (ma.cureMean * 100).toFixed(0) + '%', (m.cureMean * 100).toFixed(0) + '%', delta(m.cureMean * 100, ma.cureMean * 100, 0, ' pt')) : ''}
      ${row('Critical / warn', fd(ma.defects), fd(m.defects), '')}
    </table>
    ${isFinite(st.mean) ? `<div class="hint">Difference map of the final ${what} (evaluation zone): on average ${st.mean >= 0 ? '+' : '−'}${fmt(Math.abs(st.mean))} µm, RMS ${fmt(st.rms)} µm; thicker on ${(st.thicker * 100).toFixed(0)}% and thinner on ${(st.thinner * 100).toFixed(0)}% of the area (by more than ${fmt(tol)} µm). Largest change ${st.maxAbs >= 0 ? '+' : '−'}${fmt(Math.abs(st.maxAbs))} µm${at}.${sameGrid ? '' : ' Grids differ: A is compared at the same distance s from the top of the part.'}</div>` : '<div class="hint">The parts do not overlap, so no difference map.</div>'}
    <div class="cmp-btns"><button class="btn small" type="button" data-cmp="map">Show difference map</button><button class="btn small" type="button" data-cmp="pin">Make this run A</button><button class="linkbtn" type="button" data-cmp="clear">Clear A</button></div>
    <h4>Settings changed (A → this run)</h4>
    ${diffs.length ? `<table class="kv diff">${diffs.slice(0, 8).map(dl).join('')}</table>${diffs.length > 8 ? `<details class="adv"><summary>${diffs.length - 8} more</summary><table class="kv diff">${diffs.slice(8).map(dl).join('')}</table></details>` : ''}` : '<div class="hint">Same settings as A.</div>'}
  </div>`;
}

function refBarHTML(res) {
  if (!state.ref) return '<div class="refbar"><button class="btn small" type="button" data-cmp="pin" title="Keep this result as reference A, change settings and run again to compare">📌 Set as reference A</button><span class="hint">then change settings and run again to compare</span></div>';
  if (state.ref.id === res._id) return '<div class="refbar"><span class="badge ok">A</span><span class="hint">This run is reference A. Change settings and run again to compare.</span><button class="linkbtn" type="button" data-cmp="clear">Clear</button></div>';
  return compareHTML(res);
}
function onCompareClick(e) {
  const b = e.target.closest('[data-cmp]'); if (!b || !state.result) return;
  const act = b.dataset.cmp;
  if (act === 'pin') { setRef(snapshotOf(state.result)); toast('Reference A set — change settings and run again to compare'); }
  if (act === 'clear') { setRef(null); toast('Reference A cleared'); }
  if (act === 'map') { state.field = 'diff'; $('#field').value = 'diff'; document.querySelector('#tabs button[data-tab=map]').click(); }
}

// ---------------------------------------------------------------- results panel
function renderResultsPanel() {
  const box = $('#results');
  const res = state.result;
  if (!res) { box.innerHTML = '<div class="empty small">Press <b>Run</b> to simulate the process.<br>Results and findings appear here.</div>'; return; }
  const m = res.metrics;
  const sevOrder = { high: 0, medium: 1, info: 2 };
  const defects = m.defects.slice().sort((a, b) => sevOrder[a.severity] - sevOrder[b.severity]);
  const icon = { high: '⨯', medium: '!', info: 'i' };
  const sevLabel = { high: 'Critical', medium: 'Warning', info: 'Note' };
  const cureOn = res._coat.cure.model !== 'none';
  const card = (k, v, u, s) => `<div class="metric"><div class="k">${k}</div><div class="v">${v}<small>${u}</small></div><div class="s">${s}</div></div>`;
  const def = (d) => `<div class="defect"><div class="t"><span class="badge ${d.severity}">${icon[d.severity]} ${sevLabel[d.severity]}</span>${esc(d.title)}</div><div class="d">${esc(d.detail)}</div>${d.fix ? `<div class="f">→ ${esc(d.fix)}</div>` : ''}</div>`;
  // two-coat run: the part ends up with the cured stack (base + top), so the headline thickness and
  // uniformity are the stack's (what the process optimization targets); each coat is in the table
  const hs = m.stack || m.dry, two = !!(m.layers && m.stack);
  const even = (c) => (c < 0.15 ? 'even' : c < 0.35 ? 'moderate' : 'uneven');
  const pct1 = (c) => (c * 100).toFixed(c < 0.2 ? 1 : 0);
  box.innerHTML = `
    <div class="metric-grid">
      ${card(two ? 'Dry stack (mean)' : m.layers ? 'Top coat dry (mean)' : 'Dry film (mean)', fmt(hs.mean), 'µm', `range ${fmt(hs.p5)}–${fmt(hs.p95)} µm${two ? ' (base + top)' : ''}`)}
      ${card('Coverage', (m.coverage * 100).toFixed(m.coverage > 0.995 ? 0 : 1), '%', 'of the evaluated surface')}
      ${card(two ? 'Stack uniformity' : 'Uniformity', two ? pct1(hs.cov) : (hs.cov * 100).toFixed(0), '% CoV', two ? `${even(hs.cov)} · top coat ${(m.dry.cov * 100).toFixed(0)}%` : even(hs.cov))}
      ${cureOn ? (() => { const cl = two ? m.layers.filter((L) => L.cureOn) : [], c = cl.length > 1 ? Math.min(...cl.map((L) => L.cureMean)) : m.cureMean; return card('Cured', (c * 100).toFixed(0), '%', (c > 0.9 ? 'fully cured' : 'under-cured') + (cl.length > 1 ? ' (both coats)' : '')); })() : card('Wet film (mean)', fmt(m.wet.mean), 'µm', 'non-curing coating')}
    </div>
    ${m.layers ? `<table class="kv layers"><tr><td></td><td>Dry (mean)</td><td>CoV</td><td>Cure</td></tr>${m.layers.map((L) => `<tr><td>${L.role === 'base' ? 'Base coat' : 'Top coat'} <span class="muted">${esc(L.name.replace(/ \(.*\)/, ''))}</span></td><td>${fmt(L.dry.mean)} µm</td><td>${(L.dry.cov * 100).toFixed(0)}%</td><td>${L.cureOn ? (L.cureMean * 100).toFixed(0) + '%' : '—'}</td></tr>`).join('')}<tr><td><b>Total stack</b></td><td><b>${fmt(m.stack ? m.stack.mean : m.totalDryMean)} µm</b></td><td>${m.stack ? `<b>${pct1(m.stack.cov)}%</b>` : ''}</td><td></td></tr></table>${m.stack ? `<div class="hint">Stack along the bore: ${m.stack.axialRatio < 1.005 ? 'flat' : `${m.stack.axialRatio.toFixed(2)}× thicker ${m.stack.bottomThird > m.stack.topThird ? 'toward the tip' : 'toward the proximal end'}`} (top vs bottom third of the zone); deposit at the tip ${m.stack.tipDepositRatio.toFixed(1)}× the zone mean.${m.stack.edgeMm > 0 ? ` The first ${m.stack.edgeMm.toFixed(1)} mm below the proximal opening are thinner (drained from the open edge before the film set): ${(m.stack.edgeVarShare * 100).toFixed(0)}% of the variance; CoV beyond them ${pct1(m.stack.interiorCov)}%.` : ''}</div>` : ''}` : ''}
    ${refBarHTML(res)}
    <h4>Findings</h4>
    ${defects.length ? defects.slice(0, 4).map(def).join('') : '<div class="defect"><div class="t"><span class="badge ok">✓ OK</span>No problems found</div><div class="d">The film is continuous and reasonably even.</div></div>'}
    ${defects.length > 4 ? `<details class="adv"><summary>${defects.length - 4} more finding${defects.length > 5 ? 's' : ''}</summary>${defects.slice(4).map(def).join('')}</details>` : ''}
    <details class="adv"><summary>Details: physics checks, mass balance, stages</summary>
      ${m.predictions.length ? `<h4>Analytic checks</h4>${m.predictions.map((p) => `<div class="hint">• <b>${esc(p.stage)}:</b> ${esc(p.text)}</div>`).join('')}` : ''}
      <h4>Physical groups</h4>
      <table class="kv">
        <tr><td>Contact angle (mean, range)</td><td>${m.groups.contactAngleMean_deg.toFixed(0)}° (${m.groups.contactAngleMin_deg.toFixed(0)}–${m.groups.contactAngleMax_deg.toFixed(0)}°)</td></tr>
        <tr><td>Surface tension / viscosity</td><td>${fmt(m.groups.surfaceTension_mNm)} mN/m · ${fmt(m.groups.viscosity_mPas)} cP</td></tr>
        <tr><td>Capillary length</td><td>${fmt(m.groups.capillaryLength_mm)} mm</td></tr>
        ${m.groups.bond !== null ? `<tr><td>Bond number ρgR²/γ</td><td>${fmt(m.groups.bond)}</td></tr>` : ''}
        ${m.groups.jurinHeight_mm !== undefined ? `<tr><td>Capillary rise in the bore</td><td>${fmt(m.groups.jurinHeight_mm)} mm</td></tr>` : ''}
      </table>
      <h4>Mass balance</h4>
      <table class="kv">
        <tr><td>Dispensed / sprayed</td><td>${fmt(m.massBalance.deposited_uL)} µL</td></tr>
        <tr><td>Solvent evaporated</td><td>${fmt(m.massBalance.evaporated_uL)} µL</td></tr>
        <tr><td>Dripped / blown off / withdrawn</td><td>${fmt(m.massBalance.dripped_uL)} µL</td></tr>
        <tr><td>Left on the part (solids)</td><td>${fmt(m.massBalance.film_uL)} (${fmt(m.massBalance.solids_uL)}) µL</td></tr>
      </table>
      <h4>Stages</h4>
      <table class="kv">${res.stageInfo.map((s) => `<tr><td>${esc(s.label)}</td><td>${fmtTime(s.tStart)} → ${fmtTime(s.tEnd)}</td></tr>`).join('')}</table>
      <div class="hint" style="margin-top:8px">Solved in ${res.stats.wallSeconds.toFixed(1)} s · ${res.stats.steps.toLocaleString()} steps · grid ${res.geometry.Ni}×${res.geometry.Nj}</div>
    </details>`;
}

// ---------------------------------------------------------------- sweep
function sweepParams() {
  const out = [];
  const sp = state.spec;
  sp.stages.forEach((st, i) => {
    for (const d of STAGE_SCHEMAS[st.type].fields) if (d.kind !== 'select' && !d.optional && fieldVisible(st, d)) out.push({ id: `stage:${i}:${d.key}`, label: `${st.label || STAGE_SCHEMAS[st.type].name} — ${d.label}`, unit: d.unit, get: (s) => withDefaults(s.stages[i], s.geometry)[d.key], set: (s, v) => { s.stages[i][d.key] = v; } });
  });
  for (const which of sp.topcoat ? ['base', 'top'] : ['base']) for (const c of coatingSliders(which)) {
    const lab = sp.topcoat ? (which === 'top' ? 'Top coat' : 'Base coat') : 'Coating';
    out.push({ id: `${which === 'top' ? 'top' : 'coat'}:${c.id}`, label: `${lab} — ${c.def.label}`, unit: c.def.unit, get: () => c.get(), set: (s, v) => { const saved = state.spec; state.spec = s; coatingSliders(which).find((x) => x.id === c.id).set(v); state.spec = saved; } });
  }
  for (const d of GEOMETRY_SCHEMAS[sp.geometry.type].fields) out.push({ id: `geo:${d.key}`, label: `Part — ${d.label}`, unit: d.unit, get: (s) => s.geometry[d.key], set: (s, v) => { s.geometry[d.key] = v; } });
  return out;
}

function renderSweepForm() {
  document.querySelectorAll('#sweepMode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === (state.sweepMode || 'range')));
  if (state.sweepMode === 'fit') { renderFitForm(); renderFitResults(); return; }
  $('#fitSummary').innerHTML = '';
  if (state.sweep) renderSweepResults(); else { $('#sweepTable').innerHTML = ''; for (const c of [swA, swB, swC]) c.set({ series: [] }); }
  const box = $('#sweepForm'); box.innerHTML = '';
  const params = sweepParams();
  const ps = el('select'); for (const p of params) ps.append(el('option', { value: p.id }, esc(p.label + (p.unit ? ` (${p.unit})` : ''))));
  if (state.sweepParam && params.some((p) => p.id === state.sweepParam)) ps.value = state.sweepParam;
  const cur = () => params.find((p) => p.id === ps.value);
  const from = el('input', { type: 'number', step: 'any' }), to = el('input', { type: 'number', step: 'any' }), n = el('input', { type: 'number', min: 2, max: 16, step: 1 });
  const setDefaults = () => { const v = Number(cur()?.get(state.spec)) || 1; from.value = +(v * 0.5).toPrecision(3); to.value = +(v * 2).toPrecision(3); };
  setDefaults(); n.value = 6;
  ps.addEventListener('change', () => { state.sweepParam = ps.value; setDefaults(); });
  const lbl = (t, e) => { const l = el('label'); l.append(t, e); return l; };
  const go = el('button', { class: 'btn primary', type: 'button' }, 'Run sweep');
  const logc = el('input', { type: 'checkbox' }); const ll = el('label', { class: 'chk' }); ll.style.flexDirection = 'row'; ll.append(logc, ' log spacing');
  go.addEventListener('click', () => {
    const p = cur(); const a = Number(from.value), b = Number(to.value), k = clamp(Math.round(Number(n.value)), 2, 16);
    if (!(isFinite(a) && isFinite(b))) return toast('Enter a valid range', true);
    if (logc.checked && (a <= 0 || b <= 0)) return toast('Log spacing needs positive values', true);
    const values = Array.from({ length: k }, (_, i) => (logc.checked ? a * Math.pow(b / a, i / (k - 1)) : a + ((b - a) * i) / (k - 1)));
    runSweep(p, values);
  });
  box.append(lbl('Parameter', ps), lbl('From', from), lbl('To', to), lbl('Runs', n), ll, go);
  box.append(el('div', { class: 'hint', style: 'flex-basis:100%' }, 'Each run uses the whole process with one setting changed. Choose "Fast" resolution under Advanced for quick sweeps.'));
}

function runSweep(param, values) {
  if (state.running) return;
  const errs = validate(state.spec); if (errs.length) return toast(errs[0], true);
  const specs = values.map((v) => { const s = JSON.parse(JSON.stringify(state.spec)); param.set(s, v); return s; });
  const id = ++jobId;
  state.sweep = { param, values, items: [] };
  setRunning(true, 'Sweep starting…');
  const w = getWorker();
  w.onmessage = (e) => {
    const d = e.data; if (d.id !== id) return;
    if (d.type === 'progress') { $('#progress .bar i').style.width = (d.f * 100).toFixed(1) + '%'; $('#progress .msg').textContent = d.msg; }
    else if (d.type === 'sweepItem') { state.sweep.items[d.n] = d.item; renderSweepResults(); }
    else if (d.type === 'sweepDone') { setRunning(false); toast('Sweep complete'); }
  };
  w.postMessage({ cmd: 'sweep', id, specs, values });
}

// ---------------------------------------------------------------- calibration (fit one setting to a measurement)
// Each step is a whole-process run in the worker; fitParameter (src/core/calibrate.js)
// chooses the next value (bracket, then Illinois secant in ln–ln).
let fitAbort = null;
function renderFitForm() {
  const box = $('#sweepForm'); box.innerHTML = '';
  const params = sweepParams();
  const ps = el('select'); for (const p of params) ps.append(el('option', { value: p.id }, esc(p.label + (p.unit ? ` (${p.unit})` : ''))));
  const prefer = state.fitParam || state.sweepParam || params.find((p) => p.id === 'coat:mu')?.id;
  if (prefer && params.some((p) => p.id === prefer)) ps.value = prefer;
  const cur = () => params.find((p) => p.id === ps.value);
  const ts = el('select'); for (const [k, t] of Object.entries(CALIBRATION_TARGETS)) ts.append(el('option', { value: k }, esc(`${t.label} (${t.unit})`)));
  ts.value = state.fitTarget || 'dryMean';
  const meas = el('input', { type: 'number', step: 'any', min: 0 });
  const curMetric = () => (state.result ? CALIBRATION_TARGETS[ts.value].pick(state.result.metrics) : null);
  const setMeas = () => { const v = state.fitMeasured?.[ts.value] ?? curMetric(); meas.value = v != null && isFinite(v) ? +v.toPrecision(3) : ''; };
  const from = el('input', { type: 'number', step: 'any' }), to = el('input', { type: 'number', step: 'any' });
  const setRange = () => { const v = Number(cur()?.get(state.spec)) || 1; from.value = +(v / 3).toPrecision(3); to.value = +(v * 3).toPrecision(3); };
  setRange(); setMeas();
  ps.addEventListener('change', () => { state.fitParam = ps.value; setRange(); });
  ts.addEventListener('change', () => { state.fitTarget = ts.value; setMeas(); });
  meas.addEventListener('input', () => { (state.fitMeasured = state.fitMeasured || {})[ts.value] = Number(meas.value); });
  const tol = el('select'); for (const [v, l] of [['0.005', '±0.5%'], ['0.01', '±1%'], ['0.02', '±2%'], ['0.05', '±5%']]) tol.append(el('option', { value: v }, l)); tol.value = state.fitTol || '0.01';
  tol.addEventListener('change', () => { state.fitTol = tol.value; });
  const lbl = (t, e) => { const l = el('label'); l.append(t, e); return l; };
  const go = el('button', { class: 'btn primary', type: 'button' }, 'Fit');
  go.addEventListener('click', () => {
    const p = cur(); const a = Number(from.value), b = Number(to.value), y = Number(meas.value);
    if (!(isFinite(a) && isFinite(b) && a !== b)) return toast('Enter a search range with two different values', true);
    if (!(y > 0)) return toast('Enter the measured value', true);
    runFit(p, ts.value, y, a, b, Number(tol.value));
  });
  box.append(lbl('Measured', ts), lbl('Value', meas), lbl('Setting to fit', ps), lbl('Search from', from), lbl('to', to), lbl('Match within', tol), go);
  box.append(el('div', { class: 'hint', style: 'flex-basis:100%' }, 'Enter a measured result (e.g. the mean dry film of a coated SAICCS cartridge over the evaluation zone) and the setting that is least certain (viscosity, drying rate, …). Each step is a whole-process run; most fits need 3–6 runs. The fitted value can then be applied to the setup.'));
}

function runFit(param, targetKey, target, lo, hi, tol) {
  if (state.running) return;
  const errs = validate(state.spec); if (errs.length) return toast(errs[0], true);
  const base = JSON.parse(JSON.stringify(state.spec));
  const id = ++jobId;
  const T = CALIBRATION_TARGETS[targetKey];
  const fit = (state.fit = { param, targetKey, target, lo, hi, tol, items: [], result: null, id, base });
  setRunning(true, 'Fit starting…');
  renderFitResults();
  const w = getWorker();
  let pending = null;
  w.onmessage = (e) => {
    const d = e.data; if (d.id !== id || !pending) return;
    if (d.type === 'progress') { $('#progress .bar i').style.width = (d.f * 100).toFixed(1) + '%'; $('#progress .msg').textContent = `Fit run ${fit.items.length + 1} (${fmt(pending.x)} ${param.unit || ''}) — ${d.msg}`; }
    else if (d.type === 'metrics') { const p = pending; pending = null; fit.items.push({ x: p.x, ...d.item }); p.resolve(T.pick(d.item)); }
    else if (d.type === 'error') { const p = pending; pending = null; p.reject(new Error(d.message)); }
  };
  w.onerror = (e) => { if (pending) { pending.reject(new Error(e.message)); pending = null; } stopWorker(); };
  fitAbort = () => { if (pending) { pending.reject(new Error('Stopped')); pending = null; } };
  const evaluate = (x) => new Promise((resolve, reject) => {
    if (state.fit !== fit) return reject(new Error('Stopped'));
    pending = { x, resolve, reject };
    const s = JSON.parse(JSON.stringify(base)); param.set(s, x);
    getWorker().onmessage = w.onmessage; getWorker().onerror = w.onerror;
    getWorker().postMessage({ cmd: 'metrics', id, spec: s });
  });
  fitParameter({ lo, hi, target, evaluate, tol, maxRuns: 10, onStep: () => renderFitResults() }).then((r) => {
    if (state.fit !== fit) return;
    fit.result = r; fitAbort = null; setRunning(false); renderFitResults();
    toast(r.status === 'converged' ? `Fit: ${param.label.replace(/^.*— /, '')} = ${fmt(r.x)} ${param.unit || ''}` : r.message, r.status !== 'converged');
  }, (err) => { fitAbort = null; setRunning(false); toast('Fit failed: ' + err.message, true); });
}

function renderFitResults() {
  const fit = state.fit;
  if (!fit) { $('#fitSummary').innerHTML = ''; $('#sweepTable').innerHTML = ''; for (const c of [swA, swB, swC]) c.set({ series: [] }); return; }
  const T = CALIBRATION_TARGETS[fit.targetKey], name = fit.param.label.replace(/^.*— /, ''), unit = fit.param.unit ? ' ' + fit.param.unit : '';
  const xl = `${name}${fit.param.unit ? ' (' + fit.param.unit + ')' : ''}`, yl = `${T.label} (${T.unit})`;
  const ok = fit.items.filter((i) => i.ok);
  const order = ok.map((_, n) => n).sort((a, b) => ok[a].x - ok[b].x);
  const ys = ok.map((i) => T.pick(i));
  const xs = ok.map((i) => i.x);
  const xr = xs.length ? [Math.min(fit.lo, fit.hi, ...xs), Math.max(fit.lo, fit.hi, ...xs)] : [fit.lo, fit.hi];
  swA.set({ title: `${T.label} vs ${name.toLowerCase()}`, xlabel: xl, ylabel: T.unit, series: [
    { name: 'Run', x: order.map((n) => xs[n]), y: order.map((n) => ys[n]), color: SERIES[0], points: true },
    { name: 'Measured', x: xr, y: [fit.target, fit.target], color: SERIES[3], dash: true }] });
  swB.set({ title: 'Distance from the measurement', xlabel: 'Run', ylabel: '%', series: [{ name: '|Δ|', x: ys.map((_, n) => n + 1), y: ys.map((y) => Math.abs(y / fit.target - 1) * 100), color: SERIES[1], points: true }] });
  swC.set({ title: 'Coverage', xlabel: xl, ylabel: '%', series: [{ name: 'Coverage', x: order.map((n) => xs[n]), y: order.map((n) => ok[n].coverage * 100), color: SERIES[2], points: true }] });
  const r = fit.result;
  let card = '';
  if (r) {
    const good = r.status === 'converged';
    const sens = r.slope == null ? '' : r.log
      ? `Near the fit, ${T.label.toLowerCase()} ∝ ${name.toLowerCase()}^${r.slope.toFixed(2)} (+10% ${name.toLowerCase()} → ${((Math.pow(1.1, r.slope) - 1) * 100).toFixed(1)}%).`
      : `Near the fit, ${T.label.toLowerCase()} changes ${(r.slope * 100).toFixed(1)}% per ${fit.param.unit || 'unit'}.`;
    card = `<div class="fit-card${good ? '' : ' warn'}"><div class="fit-main">${good ? 'Fitted' : 'Closest run'}: ${esc(name)} = <b>${fmt(r.x)}${esc(unit)}</b> → ${esc(T.label.toLowerCase())} ${fmt(r.y)} ${esc(T.unit)} (measured ${fmt(fit.target)}, ${(r.relErr * 100 >= 0 ? '+' : '') + (r.relErr * 100).toFixed(1)}%)</div>`
      + `${isFinite(r.x) ? `<button class="btn small" id="fitApply" type="button">Apply to the setup</button>` : ''}`
      + `<div class="fit-msg">${esc(r.message)} ${esc(sens)}</div></div>`;
  } else card = `<div class="fit-card"><div class="fit-main">Fitting ${esc(name.toLowerCase())} to ${esc(T.label.toLowerCase())} = ${fmt(fit.target)} ${esc(T.unit)}…</div><div class="fit-msg">${fit.items.length} run${fit.items.length === 1 ? '' : 's'} done.</div></div>`;
  $('#fitSummary').innerHTML = card;
  $('#fitApply')?.addEventListener('click', () => {
    fit.param.set(state.spec, +r.x.toPrecision(4));
    renderAll(); changed(); toast(`${name} set to ${fmt(r.x)}${unit}. Press ▶ Run to see the calibrated process.`);
  });
  $('#sweepTable').innerHTML = `<table class="data"><tr><th>Run</th><th>${esc(xl)}</th><th>${esc(yl)}</th><th>vs measured</th>${fit.targetKey === 'dryMean' ? '' : '<th>Mean dry (µm)</th>'}<th>CoV</th><th>Coverage</th><th>Cure</th></tr>${fit.items.map((i, n) => (i.ok
    ? `<tr${r && i.x === r.x ? ' class="best"' : ''}><td>${n + 1}</td><td>${fmt(i.x)}</td><td>${fmt(T.pick(i))}</td><td>${((T.pick(i) / fit.target - 1) * 100).toFixed(1)}%</td>${fit.targetKey === 'dryMean' ? '' : `<td>${fmt(i.dry.mean)}</td>`}<td>${(i.dry.cov * 100).toFixed(0)}%</td><td>${(i.coverage * 100).toFixed(1)}%</td><td>${(i.cureMean * 100).toFixed(0)}%</td></tr>`
    : '')).join('')}</table>`;
}

function renderSweepResults() {
  const sw = state.sweep; if (!sw) return;
  const ok = sw.items.filter((x) => x && x.ok);
  const x = ok.map((i) => i.value);
  const xl = `${sw.param.label.replace(/^.*— /, '')}${sw.param.unit ? ' (' + sw.param.unit + ')' : ''}`;
  swA.set({ title: 'Mean dry film thickness', xlabel: xl, ylabel: 'µm', series: [{ name: 'Mean', x, y: ok.map((i) => i.dry.mean), color: SERIES[0], points: true, band: { lo: ok.map((i) => i.dry.p5), hi: ok.map((i) => i.dry.p95) } }] });
  swB.set({ title: 'Non-uniformity (CoV)', xlabel: xl, ylabel: '%', series: [{ name: 'CoV', x, y: ok.map((i) => i.dry.cov * 100), color: SERIES[1], points: true }] });
  swC.set({ title: 'Coverage', xlabel: xl, ylabel: '%', series: [{ name: 'Coverage', x, y: ok.map((i) => i.coverage * 100), color: SERIES[2], points: true }] });
  $('#sweepTable').innerHTML = `<table class="data"><tr><th>${esc(xl)}</th><th>Mean dry (µm)</th><th>P5–P95 (µm)</th><th>CoV</th><th>Coverage</th><th>Cure</th><th>Findings</th></tr>${sw.items.map((i) => (!i ? '' : i.ok ? `<tr><td>${fmt(i.value)}</td><td>${fmt(i.dry.mean)}</td><td>${fmt(i.dry.p5)}–${fmt(i.dry.p95)}</td><td>${(i.dry.cov * 100).toFixed(0)}%</td><td>${(i.coverage * 100).toFixed(1)}%</td><td>${(i.cure * 100).toFixed(0)}%</td><td style="text-align:left">${esc(i.defects.filter((d) => d !== 'Process note').join(', ') || '—')}</td></tr>` : `<tr><td>${fmt(i.value)}</td><td colspan="6" style="text-align:left">Failed: ${esc(i.error)}</td></tr>`)).join('')}</table>`;
}

// ---------------------------------------------------------------- exports
function download(name, text, type = 'application/json') {
  const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function menuAction(act) {
  const res = state.result;
  const need = () => { if (!res) { toast('Run a simulation first', true); return false; } return true; };
  if (act === 'save') download('coatsim-setup.json', JSON.stringify(state.spec, null, 2));
  if (act === 'load') $('#fileIn').click();
  if (act === 'link') {
    const url = location.href.split('#')[0] + '#setup=' + btoa(unescape(encodeURIComponent(JSON.stringify(state.spec))));
    navigator.clipboard?.writeText(url).then(() => toast('Link copied to clipboard'), () => { prompt('Copy this link:', url); });
  }
  if (act === 'results' && need()) { const m = { ...res.metrics }; delete m.dryField; download('coatsim-results.json', JSON.stringify({ version: VERSION, spec: res.spec, metrics: m, history: res.history, stages: res.stageInfo, warnings: res.warnings }, null, 2)); }
  if (act === 'csv' && need()) {
    const fr = res.frames[res.frames.length - 1];
    const wet = fieldValues(fr, 'wet'), dry = fieldValues(fr, 'dry'), al = fieldValues(fr, 'alpha'), th = fieldValues(fr, 'theta');
    const g = res.geometry; const rows = ['s_mm,phi_deg,x_mm,y_mm,wet_um,dry_um,cure,contact_angle_deg'];
    for (let i = 0; i < g.Ni; i++) for (let j = 0; j < g.Nj; j++) { const k = i * g.Nj + j; rows.push([g.s[i] * 1e3, (g.phi[j] * 180) / Math.PI, g.pos[3 * k] * 1e3, g.pos[3 * k + 1] * 1e3, wet[k], dry[k], al[k], th[k]].map((v) => +v.toPrecision(6)).join(',')); }
    download('coatsim-field.csv', rows.join('\n'), 'text/csv');
  }
  if (act === 'profile' && need()) {
    const a = res.metrics.axial; const rows = ['s_mm,dry_mean_um,dry_min_um,dry_max_um,wet_mean_um'];
    for (let i = 0; i < a.s.length; i++) rows.push([a.s[i], a.mean[i], a.min[i], a.max[i], a.wetMean[i]].map((v) => +v.toPrecision(6)).join(','));
    download('coatsim-axial-profile.csv', rows.join('\n'), 'text/csv');
  }
  if (act === 'png' && need()) { const a = el('a'); a.href = view3d.snapshot(); a.download = 'coatsim-3d.png'; a.click(); }
  if (act === 'video' && need()) startRecording();
  if (act === 'help') $('#help').showModal();
}

// ---------------------------------------------------------------- init
let view3d, heatmap, chAxial, chCirc, chThick, chCure, chTemp, chVisc, swA, swB, swC;

// Setups saved before v0.9 used the old bevel convention (angle from a square cut) and
// cartridges saved before the bevel existed have none. Bring them up to date: a cartridge
// gets the standard 35° bevel (face to axis) with its long side on the floor, and any other
// bevel is converted to the face-to-axis angle.
function migrateSpec(spec) {
  // fill-stage pump rates: µL/s before v0.19, mL/min (the SAICCS pump setting) since
  for (const st of spec.stages || []) if (st.type === 'fill') for (const [ml, ul] of [['fillMlMin', 'fillUlS'], ['withdrawMlMin', 'withdrawUlS']]) {
    if (st[ml] == null && st[ul] != null) st[ml] = +((st[ul] * 60) / 1000).toPrecision(4);
    delete st[ul];
  }
  if (spec.bevelConv === 2 || !spec.geometry) return;
  const g = spec.geometry;
  if (g.type === 'iol_cartridge') { g.tipBevelDeg = 35; g.bevelClockDeg = g.bevelClockDeg ?? 270; }
  else if (g.tipBevelDeg > 0 && g.tipBevelDeg < 90) g.tipBevelDeg = 90 - g.tipBevelDeg;
  spec.bevelConv = 2;
}

function setSpec(spec) {
  setPlaying(false);
  spec.bevelConv = 2;
  state.spec = spec;
  state.spec.stages = state.spec.stages || [];
  state.openStage = -1;
  state.result = null; state.sweep = null; state.fit = null; state.fitMeasured = null;
  renderAll(); renderResultsPanel(); updateTimeline(); previewGeometry(); renderSweepForm();
  $('#sweepTable').innerHTML = ''; for (const c of [swA, swB, swC]) c.set({ series: [] });
  saveLocal();
}

function init() {
  $('#ver').textContent = VERSION;
  view3d = new View3D($('#v3d'));
  window.coatsimView = view3d; // handle for headless camera checks
  window.coatsimState = state; // and for drawn-volume checks against the frames
  heatmap = new Heatmap($('#mapInner'));
  chAxial = new LineChart($('#chAxial')); chCirc = new LineChart($('#chCirc'));
  chThick = new LineChart($('#chThick')); chCure = new LineChart($('#chCure')); chTemp = new LineChart($('#chTemp')); chVisc = new LineChart($('#chVisc'));
  swA = new LineChart($('#swA')); swB = new LineChart($('#swB')); swC = new LineChart($('#swC'));
  const ps = $('#preset');
  ps.append(el('option', { value: '' }, '— custom setup —'));
  for (const p of PRESETS) ps.append(el('option', { value: p.id, title: p.description }, esc(p.name)));
  ps.addEventListener('change', () => { if (!ps.value) return; const s = getPreset(ps.value); s.presetId = ps.value; setSpec(s); toast(PRESETS.find((p) => p.id === ps.value).description); });
  state.ref = loadRef(); refreshFieldOptions();
  $('#results').addEventListener('click', onCompareClick);
  for (const c of COLORMAPS) $('#cmap').append(el('option', { value: c }, { blue: 'Blue', viridis: 'Viridis', cure: 'Copper' }[c] || c));
  $('#field').addEventListener('change', (e) => { state.field = e.target.value; updateViews(); });
  $('#cmap').addEventListener('change', (e) => { state.cmap = e.target.value; updateViews(); });
  $('#exag').addEventListener('input', () => { state.exagTouched = true; updateViews(); });
  $('#section').addEventListener('input', () => { if (state.result) updateViews(); });
  $('#cutaway').addEventListener('change', () => { view3d.cutaway = $('#cutaway').checked; view3d.render(); });
  $('#shadows').addEventListener('change', () => { view3d.shadows = $('#shadows').checked; view3d.render(); });
  $('#radial').addEventListener('change', () => { view3d.radialMode = $('#radial').value; if (state.result) { view3d.setGeometry(state.result.geometry); updateViews(); } else previewGeometry(true); });
  $('#resetView').addEventListener('click', () => view3d.resetView());
  $('#navHome').addEventListener('click', () => view3d.resetView());
  $('#navFit').addEventListener('click', () => view3d.fitView());
  $('#navTip').addEventListener('click', () => view3d.tipView());
  // the help panel starts open once, then remembers whether the user collapsed it
  try { const d = $('#navhelp details'); if (localStorage.getItem('coatsim.navhelp') === 'closed') d.open = false; d.addEventListener('toggle', () => localStorage.setItem('coatsim.navhelp', d.open ? 'open' : 'closed')); } catch (e) { /* storage unavailable */ }
  $('#viewOpts').addEventListener('click', (e) => { e.stopPropagation(); $('#viewPanel').hidden = !$('#viewPanel').hidden; });
  $('#viewPanel').addEventListener('click', (e) => e.stopPropagation());
  $('#frame').addEventListener('input', (e) => { setPlaying(false); state.p = Number(e.target.value) / 100; updateViews(); });
  $('#play').addEventListener('click', () => setPlaying(!state.playing));
  $('#speed').addEventListener('change', (e) => { state.speed = Number(e.target.value); });
  $('#rec').addEventListener('click', () => (recorder ? (setPlaying(false), stopRecording()) : startRecording()));
  $('#run').addEventListener('click', () => run());
  $('#live').addEventListener('change', (e) => { state.live = e.target.checked; if (state.live) { toast('Live mode: changes re-run automatically on a fast grid'); scheduleLive(); } });
  $('#stop').addEventListener('click', () => { stopWorker(); if (fitAbort) fitAbort(); setRunning(false); toast('Stopped'); });
  document.querySelectorAll('#sweepMode button').forEach((b) => b.addEventListener('click', () => { if (state.running) return; state.sweepMode = b.dataset.mode; renderSweepForm(); }));
  const typeSel = $('#addStageType');
  for (const [k, v] of Object.entries(STAGE_SCHEMAS)) typeSel.append(el('option', { value: k }, esc(v.name)));
  $('#addStage').addEventListener('click', () => {
    const t = typeSel.value; const prev = state.spec.stages[state.spec.stages.length - 1];
    const st = { type: t };
    if (state.spec.geometry.type === 'iol_cartridge') st.tilt = 0;
    else if (prev && prev.tilt !== undefined) st.tilt = prev.tilt;
    state.spec.stages.push(st); state.openStage = state.spec.stages.length - 1; renderStages(); changed(); renderSweepForm();
  });
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('active', x === b));
    state.tab = b.dataset.tab;
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === state.tab));
    document.querySelectorAll('.v3only').forEach((x) => (x.style.display = state.tab === 'v3d' ? '' : 'none'));
    $('#viewbar').style.display = state.tab === 'sweep' ? 'none' : '';
    $('#timeline').style.display = state.tab === 'sweep' ? 'none' : '';
    if (state.tab === 'sweep') renderSweepForm();
    if (state.result) updateViews(); else view3d.setEffects([]);
    requestAnimationFrame(() => { view3d.render(); heatmap.draw(); [chAxial, chCirc, chThick, chCure, chTemp, chVisc, swA, swB, swC].forEach((c) => c.draw()); });
  });
  $('#menuBtn').addEventListener('click', (e) => { e.stopPropagation(); $('#menuList').hidden = !$('#menuList').hidden; });
  document.addEventListener('click', () => { $('#menuList').hidden = true; $('#viewPanel').hidden = true; });
  $('#menuList').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) menuAction(b.dataset.act); });
  $('#fileIn').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const s = JSON.parse(await f.text()); const sp = s.spec && s.metrics ? s.spec : s; if (!sp.geometry || !sp.stages) throw new Error('not a CoatSim setup'); setSpec(sp); toast('Setup loaded'); } catch (err) { toast('Could not load: ' + err.message, true); }
    e.target.value = '';
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); }
    if (e.key === ' ' && !['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement.tagName)) { e.preventDefault(); setPlaying(!state.playing); }
  });
  const fromHash = specFromHash();
  let initial = fromHash || loadLocal();
  if (initial && initial.stages && initial.stages.some((s) => !STAGE_SCHEMAS[s.type])) initial = null;
  if (initial) migrateSpec(initial);
  setSpec(initial || Object.assign(getPreset(PRESETS[0].id), { presetId: PRESETS[0].id }));
  if (fromHash) history.replaceState(null, '', location.pathname);
}

window.addEventListener('DOMContentLoaded', init);
