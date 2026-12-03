# Optimization log — two-coat SAICCS preset (`saiccs_pud_ha`)

Owner priority (2026-11-30): the most uniform **cured** coating stack (PUD basecoat + HA topcoat) from the SAICCS two-coat process, by adjusting the coating viscosities, HACS cure temperature/time, heated air and tip jets (SCFH) and the fill/withdraw pumps.

## How to continue
- Since v0.22.0 `saiccs_pud_ha` holds the optimized settings and `saiccs_pud_ha_baseline` the original ones; `--preset saiccs_pud_ha_baseline` evaluates against the original. The default cycle-time cap is 1.5 × the current preset's cycle (16.6 min → 25 min); tonight's searches used `--cycle-cap 1200`.
- `node tools/optimize.mjs baseline | scan | search | verify | eval` (see the header of `tools/optimize.mjs`). Physics-free bookkeeping (levers, ranges, score, searches) is in `src/core/optimize.js`.
- Every run is appended to `docs/optimization/runs.jsonl` (settings, all metrics, grid, constraint set). The best feasible point at the normal grid (ns = 120) is kept in `docs/optimization/best.json` (no thickness target) and `best-stack<µm>um.json` (with `--min-stack`); a search starts from it by default, so later nights continue instead of starting over. `key=value` arguments move the start point.
- Objective: area-weighted CoV of the total dry stack (base + top) over the evaluation zone (s = 1–34 mm). Constraints (penalised; "feasible" = all met): both coats ≥ 90% cured at the end (base: at the moment the top coat goes on), coverage ≥ 99.9% for both coats, base coat solvent left ≤ 25% of its solids when the top coat goes on, no tip pool > 0.3 µL at either settle point, and an optional minimum mean stack (`--min-stack`). Soft cycle-time cap at 1.5 × the preset's cycle (1600 s). Also tracked: top-coat CoV, axial ratio of the stack (top third vs bottom third of the zone), tip deposit (largest row mean below the zone ÷ zone mean) and cycle time.
- Ranges: pumps 0.1–10 mL/min, heated air 20–60 SCFH at 60–80 °C (owner's machine limits); base 1–20 cP, top 200–1000 cP; base cure 60–900 s, top cure 120–1800 s; tip jets 0–20 SCFH.

## Applied to the preset (v0.22.0, 2026-12-02)
`saiccs_pud_ha` now uses the best point found **at the original film build** (dry stack ≈ 2.2 µm, so no thickness decision was needed); the original settings are kept as `saiccs_pud_ha_baseline`. A test (`test/process.test.mjs`) checks that the preset meets every constraint and beats the baseline at the same build.

| Setting | Original (`saiccs_pud_ha_baseline`) | Optimized (`saiccs_pud_ha`) |
|---|---|---|
| Base coat (PUD) viscosity | 5 cP | **10 cP** |
| Top coat (HA) viscosity | 500 cP | **270 cP** |
| Base coat fill / withdraw pump | 1.2 / 1.2 mL/min | 1.2 / **1.0** mL/min |
| Top coat fill / withdraw pump | 1.2 / 1.2 mL/min | 1.2 / **7.0** mL/min |
| HACS base coat cure | 30 SCFH at 60 °C, 240 s | **42 SCFH at 80 °C, 180 s** |
| HACS top coat cure | 30 SCFH at 60 °C, 600 s | **27 SCFH at 80 °C**, 600 s |
| Tip jets (both cures) | 5 SCFH | 5 SCFH → **15 SCFH** (v0.22.1, night 3) |

| Result | Original | Optimized | ns = 200 check |
|---|---|---|---|
| Dry stack mean | 2.28 µm | 2.23 µm | 2.23 µm |
| **Stack CoV** | **23.7%** | **18.7%** | 18.8% (original 23.9%) |
| Top coat CoV | 33.3% | 29.6% | 29.6% |
| Axial ratio (bottom/top third) | 1.63× | 1.30× | 1.30× |
| Tip deposit (÷ zone mean) | 9.7× | 9.4× → **3.1×** with 15 SCFH jets | 11.6× → **3.7×** |
| Cure base / top | 86 / 68% ✗ | 97 / 99% | 97 / 99% |
| Tip pool at the settle points | 0 | 0 | 0 |
| Cycle time | 17.8 min | **16.6 min** | |

Why it works: the HA top coat cannot be made thick *and* flat with a pump-set film; at ~1.4 µm dry it is in the drainage-limited regime either way. A fast withdraw (7 mL/min) of a thinner HA (270 cP) deposits more than drains before it sets, so the film it leaves is the gravity-drainage film (Jeffreys, h ≈ √(μx/ρgt)), which depends less on the meniscus speed Q/A(s) that made the original top coat 1.6× thicker through the taper. The 10 cP PUD withdrawn slightly slower thickens the base (0.72 → 0.96 µm, CoV 15 → 20%), which fills in the thinner top coat at the proximal end and keeps the stack at the original build. 80 °C on both cures fixes the under-cure and lets the base cure be 60 s shorter. Watch: during the fast top withdraw the HA briefly bridges the taper (a plug near s ≈ 24 mm) and up to ~0.8 µL gathers at the tip before the jets clear it; nothing is left at the end of either cure.

Points not applied (they need a decision from the owner):
| Point | Stack mean | Stack CoV | Top CoV | Axial | Cure base/top | Cycle | Settings (differences from the optimized preset) |
|---|---|---|---|---|---|---|---|
| Thinner stack, ≥ 1.5 µm (`best-stack1.5um.json`) | 1.50 µm | **9.5%** (ns 200: 8.5%) | 11.0% | 1.05× | 100 / 100% | 19.2 min | top withdraw 0.168 mL/min (slow: pump-set film below the drainage limit), top 445 cP, base 9.1 cP, base withdraw 0.66, base air 23.6 SCFH, top air 27.7 SCFH, top cure 565 s, base cure 235 s, top fill 1.32 |
| Same build with base 19.8 cP (`best-stack2.2um.json`) | 2.24 µm | 16.5% | 29.7% | 1.27× | 94 / 100% | 19.1 min | base 19.8 cP, top 239 cP, top withdraw 5.5, base withdraw 0.55, base air 45.5 SCFH, base cure 150 s, top cure 760 s, top cure 78.5 °C |
| Thinnest, no target (`best.json`, night 1) | 0.77 µm | 6.2% (ns 200: 7.2%) | 6.7% | 1.01× | 97 / 99% | 21.6 min | see night 1 |

The PUD was described as "a little above water"; 10 cP was kept for the applied point (19.8 cP buys another 2 points of CoV but is far from water-thin). If a ~1.5 µm stack is acceptable, the slow top withdraw halves the CoV (18.7 → 9.5%) for 2.6 min more cycle: **the owner should say what dry thickness the HA top coat (or the stack) needs**.

## 2026-12-03 — night 3: tip deposit and the taper "plug" (16 whole-process runs, ≈ 4 CPU-minutes)

Study of the applied preset (v0.22.0) at the tip: dry film by distance from the tip edge (base / top, µm) and tip deposit = largest row mean below the zone ÷ zone mean. Zone mean stack 2.23 µm.

| Tip jets base / top (SCFH) | 0–0.3 mm | 0.3–1 mm | 1–2 mm | 2–3 mm | Tip deposit | Stack CoV | Top CoV |
|---|---|---|---|---|---|---|---|
| 5 / 5 (v0.22.0) | 10.3 / 10.8 | 6.2 / 8.4 | 0.96 / 2.19 | 0.71 / 1.76 | 9.4× | 18.7% | 29.6% |
| 5 / 10 | 10.3 / 6.5 | 6.2 / 4.0 | 0.96 / 2.14 | 0.71 / 1.75 | 7.5× | 18.8% | 29.7% |
| 5 / 20 | 10.3 / 0.75 | 6.2 / 3.7 | 0.96 / 2.19 | 0.71 / 2.10 | 5.7× | 19.5% | 30.9% |
| 10 / 10 | — | — | — | — | 4.7× | 19.0% | 29.7% |
| 15 / 12 | 2.6 / 4.8 | 1.35 / 2.9 | 0.94 / 2.10 | 0.64 / 1.71 | 3.3× | 18.8% | 29.5% |
| **15 / 15 (applied)** | 2.6 / 4.4 | 1.35 / 2.9 | 0.94 / 2.18 | 0.64 / 1.77 | **3.1×** | **18.7%** | 29.5% |
| 20 / 15 | 1.9 / 4.3 | 1.0 / 2.9 | 0.83 / 2.18 | 0.61 / 1.77 | 2.8× | 18.8% | 29.5% |
| 20 / 20 | 1.9 / 0.75 | 1.0 / 3.6 | 0.83 / 2.20 | 0.61 / 2.10 | 2.2× | 19.3% | 30.8% |

Checks of the applied 15 / 15 SCFH point: ns = 200: tip deposit 11.6× → 3.7×, stack CoV 18.8 → 19.0%; tip rows refined ×2 (`grid.tipRefine: 2`): 12.9× → 3.8×, stack CoV 18.7 → 19.1%; so the gain is not a grid artefact. Cure 97 / 99%, coverage 100%, no tip pool, cycle 16.6 min, all unchanged; the run is also faster (11 s vs 15 s: the thick tip film made the time steps small). On the ~1.5 µm candidate (`best-stack1.5um.json`) the same jets give tip 10.2× → 3.1×, stack CoV 9.5 → 9.2% (stack 1.499 µm, a hair under that search's 1.5 µm floor).

Findings:
- The deposit is in **both** coats and only in the last ~1 mm (the bevel edge): at 5 SCFH the base coat leaves 10 µm and the top coat 11 µm there, vs 0.6 / 1.7 µm in the zone. The base-coat jets matter as much as the top-coat jets, because the top coat lays its own film over the base coat's edge bead.
- Up to 15 SCFH the stronger jets only strip the edge bead. At 20 SCFH on the top cure the jet starts to push HA back up the bore (2–3 mm from the edge 1.76 → 2.10 µm, and 0.3–1 mm thickens while 0–0.3 mm is bare-thin at 0.75 µm), so the top CoV rises to ~31%. 15 SCFH on both cures is the sweet spot; at 15 SCFH through 1.5 mm nozzles the jet speed is ~67 m/s (5 SCFH: ~22 m/s).
- Bevel face: the last 0.3 mm still carries 7 µm of stack (3× the zone), so the jets do not strip the bevel face bare.
- **Taper "plug" during the fast top withdraw (night 2 item) — resolved, not an artefact:** it is the end of the withdrawn column itself. The bore stays full until the withdraw pump has pulled the column's top meniscus down (t = 330 s); the column then leaves through the tip in 2.5 s (318 → 25 µL, rear meniscus 3 → 25 mm), is reported as a "plug" because both ends are menisci, and the last ~0.8 µL gathers at the tip, which the jets clear within 17 s of the cure starting. Same position and volume at ns = 200 and with tip refinement ×2 (24.6–35.3 mm, 24.9 µL; 24.7–36.0 mm, 24.8 µL). At 5 mL/min it is the same, just later and smaller at the last frame (30–36 mm, 10.7 µL), with CoV 18.8% (no gain over 7 mL/min).

Applied to `saiccs_pud_ha` (v0.22.1): tip jets 5 → 15 SCFH on both HACS cures. Stack CoV unchanged (18.7%), tip deposit 9.4× → 3.1×. The test now also requires the tip deposit < 4.5× and less than half the original's. **Owner: what flow can the SAICCS tip-jet nozzles deliver?** 15 SCFH per jet was assumed to be available (the heated air runs 20–60 SCFH); if the limit is lower, 10 SCFH still halves the deposit (4.7×).

### Next
- Owner: required dry thickness of the HA top coat / the stack (the ~1.5 µm point halves the CoV), and the tip-jet flow limit.
- Optimizer: jets are now 15 SCFH in the preset but 5 SCFH in `best*.json`; pass `baseJetScfh=15 topJetScfh=15` (or re-verify) when continuing from those points. Consider the tip deposit as a tracked constraint (≤ 4×) in searches.
- Remaining uniformity at the same build is the top coat's axial profile (top CoV ~30%); a short top-cure delay or lower heated air for the first minute could let the upper HA film level before it sets — needs a staged-air option in the airflow stage.

## 2026-12-02 — night 2: Nelder–Mead refinement at two film builds, applied to the preset (≈ 250 whole-process runs, 43 CPU-minutes ≈ 25 min on 2 workers)

Cycle-time soft cap 1200 s (20 min) for all searches tonight; fixed 80 °C cures unless listed.
1. Same build (stack ≥ 2.2 µm). First, from night 1's best: the 1030 s top cure was unnecessary — 600 s at 80 °C gives 99% cure and the same CoV (20.8%, cycle 24.7 → 16.5 min). Nelder–Mead on top/base withdraw, top/base viscosity, top/base air and top cure temperature (60 runs): **17.4%** at 2.35 µm (base 18.8 cP, top 339 cP, top withdraw 8.6, base withdraw 0.51, base air 40 SCFH). A second pass adding both cure times (40 runs): 16.5% at 2.24 µm, base 19.8 cP, cycle 19.1 min. Dropping the base back to 5 cP loses the film build (1.80 µm, CoV 21.6%), because the slow base withdraw then lays down too little PUD.
2. Same build with the base viscosity held at 10 cP (30 runs): **18.7%** at 2.22 µm, cycle 16.6 min → rounded to dialable settings and verified (ns 120: 18.7%, ns 200: 18.8%) → **applied to the preset**.
3. Stack ≥ 1.5 µm, Nelder–Mead on top/base withdraw, top/base viscosity, top/base air (60 runs): 13.7 → 10.1%; a second pass adding both cure times and the top fill pump (50 runs): **9.5%** at 1.50 µm (ns 200: 8.5% — converged within a point). The slow-withdraw optimum sits at 0.16–0.17 mL/min with a 400–450 cP HA; base withdraw 0.65–0.8 mL/min; top air 25–28 SCFH.

Levers that mattered tonight: top withdraw rate and top viscosity (the regime: slow pump-set film vs fast drainage-set film), base viscosity × base withdraw (base film build), base heated air (40–45 SCFH sets the base film sooner near the inlet, which flattens the base). Fill pumps and tip jets (≥ 5 SCFH) still do not matter.

### Next
- Owner: required dry thickness of the HA top coat / the stack (decides between the applied ~2.2 µm point and the ~1.5 µm, 9.5% point).
- Tip deposit (≈ 9–13× the zone mean in the last 2 mm, larger on the finer grid): try stronger tip jets during the first minute of each cure and a short cool-air purge before the cure.
- The transient taper plug during the fast top withdraw: check that it is not a grid artefact (tip refinement ×2) and whether a 5 mL/min withdraw avoids it at the same CoV.

## 2026-12-01 — night 1: tool, baseline, sensitivity, first searches (208 whole-process runs, 40 CPU-minutes ≈ 20 min on 2 workers)

### Baseline
Preset as shipped: base 0.72 µm (CoV 15%), top 1.56 µm (CoV 33%), stack 2.28 µm, **stack CoV 23.7%**, axial ratio 1.63× (thicker toward the tip), tip deposit 9.7× the zone mean, coverage 100%, no tip pool, cycle 17.8 min. **Infeasible**: base 86% and top 68% cured (both need ≥ 90%).

### One-at-a-time sensitivity (4 points across each range, everything else at the preset)
|---|---|---|---|---|---|---|---|---|---|
| start | — | 23.7% | — | 33.3% | 1.63× | 86/68% | 0.00 | 17.8 | no |
| baseMuCp | 1 cP | 28.5% | 4.7 | 33.3% | 1.87× | 88/68% | 0.00 | 17.8 | no |
| baseMuCp | 2.71 cP | 25.2% | 1.4 | 33.3% | 1.70× | 87/68% | 0.00 | 17.8 | no |
| baseMuCp | 7.37 cP | 23.6% | -0.1 | 33.3% | 1.61× | 86/68% | 0.00 | 17.8 | no |
| baseMuCp | 20 cP | 25.2% | 1.5 | 33.3% | 1.62× | 82/68% | 0.00 | 17.8 | no |
| topMuCp | 200 cP | 22.7% | -1.1 | 35.5% | 1.56× | 86/74% | 0.00 | 17.8 | no |
| topMuCp | 342 cP | 23.1% | -0.6 | 33.7% | 1.59× | 86/71% | 0.00 | 17.8 | no |
| topMuCp | 585 cP | 24.1% | 0.3 | 33.3% | 1.65× | 86/67% | 0.00 | 17.8 | no |
| topMuCp | 1000 cP | 25.4% | 1.7 | 33.5% | 1.72× | 86/62% | 0.00 | 17.8 | no |
| baseFill | 0.1 mL/min | 23.8% | 0.0 | 33.3% | 1.63× | 86/68% | 0.00 | 21.1 | no |
| baseFill | 0.464 mL/min | 23.7% | -0.0 | 33.3% | 1.63× | 86/68% | 0.00 | 18.3 | no |
| baseFill | 2.15 mL/min | 23.8% | 0.1 | 33.3% | 1.63× | 86/68% | 0.00 | 17.7 | no |
| baseFill | 10 mL/min | 23.8% | 0.0 | 33.3% | 1.63× | 86/68% | 0.00 | 17.5 | no |
| baseWithdraw | 0.1 mL/min | 36.3% | 12.5 | 33.3% | 2.24× | 84/68% | 0.00 | 21.1 | no |
| baseWithdraw | 0.464 mL/min | 26.5% | 2.8 | 33.3% | 1.79× | 88/68% | 0.00 | 18.3 | no |
| baseWithdraw | 2.15 mL/min | 27.3% | 3.6 | 33.3% | 1.74× | 86/68% | 0.00 | 17.6 | no |
| baseWithdraw | 10 mL/min | 31.8% | 8.1 | 33.3% | 2.03× | 84/68% | 0.00 | 17.5 | no |
| topFill | 0.1 mL/min | 23.6% | -0.1 | 33.1% | 1.62× | 86/68% | 0.00 | 21.1 | no |
| topFill | 0.464 mL/min | 23.6% | -0.1 | 33.1% | 1.63× | 86/68% | 0.00 | 18.3 | no |
| topFill | 2.15 mL/min | 23.8% | 0.0 | 33.4% | 1.63× | 86/69% | 0.00 | 17.6 | no |
| topFill | 10 mL/min | 23.9% | 0.1 | 33.5% | 1.64× | 86/69% | 0.00 | 17.5 | no |
| topWithdraw | 0.1 mL/min | 10.6% | -13.1 | 10.1% | 1.01× | 86/79% | 0.00 | 21.1 | no |
| topWithdraw | 0.464 mL/min | 21.8% | -1.9 | 30.0% | 1.34× | 86/72% | 0.00 | 18.3 | no |
| topWithdraw | 2.15 mL/min | 23.3% | -0.4 | 32.6% | 1.61× | 86/68% | 0.00 | 17.6 | no |
| topWithdraw | 10 mL/min | 23.1% | -0.7 | 32.1% | 1.60× | 86/67% | 0.00 | 17.5 | no |
| baseCureC | 66.5 °C | 23.6% | -0.2 | 33.3% | 1.63× | 94/69% | 0.00 | 17.8 | no |
| baseCureC | 73.5 °C | 23.4% | -0.3 | 33.4% | 1.62× | 98/69% | 0.00 | 17.8 | no |
| baseCureC | 80 °C | 23.3% | -0.4 | 33.4% | 1.61× | 99/69% | 0.00 | 17.8 | no |
| baseCureS | 60 s | 23.6% | -0.2 | 33.2% | 1.62× | 17/68% | 0.00 | 14.8 | no |
| baseCureS | 150 s | 23.7% | -0.0 | 33.3% | 1.63× | 65/68% | 0.00 | 16.3 | no |
| baseCureS | 365 s | 23.7% | -0.0 | 33.3% | 1.63× | 96/68% | 0.00 | 19.9 | no |
| baseCureS | 900 s | 23.7% | -0.0 | 33.3% | 1.63× | 100/68% | 0.00 | 28.8 | no |
| baseAirScfh | 20 SCFH | 24.2% | 0.5 | 33.3% | 1.67× | 85/68% | 0.00 | 17.8 | no |
| baseAirScfh | 33.3 SCFH | 23.5% | -0.2 | 33.3% | 1.62× | 86/68% | 0.00 | 17.8 | no |
| baseAirScfh | 46.7 SCFH | 23.1% | -0.7 | 33.3% | 1.57× | 86/68% | 0.00 | 17.8 | no |
| baseAirScfh | 60 SCFH | 23.1% | -0.7 | 33.3% | 1.58× | 87/68% | 0.00 | 17.8 | no |
| baseJetScfh | 0 SCFH | 34.1% | 10.4 | 33.3% | 1.87× | 86/68% | 0.04 | 17.8 | no |
| baseJetScfh | 6.67 SCFH | 23.7% | -0.0 | 33.3% | 1.63× | 86/68% | 0.00 | 17.8 | no |
| baseJetScfh | 13.3 SCFH | 23.9% | 0.1 | 33.3% | 1.64× | 86/68% | 0.00 | 17.8 | no |
| baseJetScfh | 20 SCFH | 23.7% | 0.0 | 33.3% | 1.63× | 86/68% | 0.00 | 17.8 | no |
| topCureC | 66.5 °C | 23.7% | 0.0 | 33.3% | 1.63× | 86/84% | 0.00 | 17.8 | no |
| topCureC | 73.5 °C | 23.6% | -0.1 | 33.0% | 1.62× | 86/95% | 0.00 | 17.8 | no |
| topCureC | 80 °C | 23.6% | -0.2 | 32.8% | 1.62× | 86/98% | 0.00 | 17.8 | no |
| topCureS | 120 s | 24.0% | 0.2 | 32.0% | 1.54× | 86/5% | 0.00 | 9.8 | no |
| topCureS | 295 s | 23.8% | 0.1 | 32.9% | 1.63× | 86/21% | 0.00 | 12.7 | no |
| topCureS | 730 s | 23.6% | -0.1 | 33.3% | 1.63× | 86/79% | 0.00 | 19.9 | no |
| topCureS | 1800 s | 23.2% | -0.6 | 32.8% | 1.61× | 86/99% | 0.00 | 37.8 | no |
| topAirScfh | 20 SCFH | 24.4% | 0.6 | 34.5% | 1.70× | 86/65% | 0.00 | 17.8 | no |
| topAirScfh | 33.3 SCFH | 25.4% | 1.7 | 36.1% | 1.75× | 86/68% | 0.00 | 17.8 | no |
| topAirScfh | 46.7 SCFH | 27.2% | 3.5 | 38.5% | 1.82× | 86/70% | 0.00 | 17.8 | no |
| topAirScfh | 60 SCFH | 27.8% | 4.1 | 39.2% | 1.80× | 86/72% | 0.00 | 17.8 | no |
| topJetScfh | 0 SCFH | 161.9% | 138.2 | 214.0% | 4.12× | 86/68% | 9.94 | 17.8 | no |
| topJetScfh | 6.67 SCFH | 23.8% | 0.1 | 33.4% | 1.64× | 86/68% | 0.00 | 17.8 | no |
| topJetScfh | 13.3 SCFH | 23.7% | -0.1 | 33.3% | 1.63× | 86/68% | 0.00 | 17.8 | no |
| topJetScfh | 20 SCFH | 24.2% | 0.4 | 34.4% | 1.64× | 86/68% | 0.00 | 17.8 | no |


Findings:
- **Top-coat withdraw rate is the uniformity lever** (0.1 mL/min: stack CoV 23.7 → 10.6%, top CoV 33 → 10%, axial 1.63 → 1.01×). As in v0.19 for the one-coat preset: above ~1 mL/min the deposited wet HA film is thicker than gravity drainage leaves before it sets (Jeffreys, h ≈ √(μx/ρgt)), so the film drains toward the tip and the stack is thick at the bottom. A slow withdraw lays down less than that limit, so nothing drains and the film is flat — but thinner (top 1.56 → 0.61 µm).
- Base-coat withdraw is U-shaped around the preset's 1.2 mL/min (0.1 and 10 mL/min both raise the stack CoV to 32–36%).
- **Cure is the only constraint the preset misses**: base cure 66.5 °C or ≥ 365 s reaches ≥ 90%; top cure needs ~73.5 °C (95%) at 600 s, or 1800 s at 60 °C. Neither changes uniformity much (≤ 0.6 point).
- Top-coat viscosity: lower is slightly more uniform (200 cP: 22.7%), higher thicker and less cured. Base viscosity, fill rates and base air hardly matter.
- Top heated air: more air makes it *less* uniform (60 SCFH: 27.8%): faster drying near the inlet sets the upper film thinner while the lower film still drains.
- **Tip jets must be on**: 0 SCFH on the top cure leaves a 9.9 µL tip pool (stack CoV 162%); 0 on the base cure raises the CoV to 34% with a 0.04 µL pool. Anything ≥ 5 SCFH clears it; more does not change the film.

### Searches (compass/pattern search, both directions per coordinate in parallel)
1. No thickness target, levers top/base withdraw, top viscosity, both cure temperatures, top air, top cure time, from top withdraw 0.15 mL/min with 75 / 70 °C cures (42 runs): best **stack CoV 6.2%**, stack 0.77 µm, top withdraw at the 0.1 mL/min bound, top viscosity 224 cP (near the 200 cP bound): the search buys uniformity with thickness.
2. Stack ≥ 2.2 µm (≈ the preset's thickness), adding base viscosity (51 runs): best 20.6%. Keeping a thick top coat forces the drainage-limited regime, where the best one can do is a fast withdraw (10 mL/min) of a thinner HA (263 cP) and a hot cure; the axial ratio only drops 1.63 → 1.43×.
3. Stack ≥ 1.5 µm (52 runs): best 13.6–13.7% at top withdraw 0.3 mL/min, 362 cP, both cures at 80 °C, top air 22 SCFH. The 1030 s and 600 s top cures give the same CoV (13.6 vs 13.7%), so the 600 s point (cycle 18.7 min, about the preset's) is kept as the best.

Uniformity versus film build (best found per target): 0.77 µm → 6.2%, 1.64 µm → 13.7%, 2.29 µm → 20.6%, preset 2.28 µm → 23.7% (and under-cured).

### Grid check (ns = 200 vs 120)
- Preset: stack CoV 23.9% vs 23.7%.
- Stack ≥ 1.5 µm best: 13.6% vs 13.6–13.7% — converged.
- No-target best: stack CoV 7.2% vs 6.2%, but the 0.36 µm top coat's own CoV is 12.4% vs 6.7%: a very thin top coat is not grid-converged; check it at ns = 320 before relying on it.

### Next
- Ask the owner for the required dry thickness of the HA top coat (or the stack), then pick the matching point and apply it to the preset (keep the current one as a "baseline" preset, add a constraints test).
- Refine around the 1.5 µm point: top withdraw 0.2–0.5 mL/min with top viscosity 300–600 cP (same film build, which is more uniform?), top air 20–30 SCFH; try Nelder–Mead from there.
- Check the tip deposit (9–17× the zone mean below s = 34 mm, larger for the thin films) and whether stronger or longer tip jets reduce it.
