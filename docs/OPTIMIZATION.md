# Optimization log — two-coat SAICCS preset (`saiccs_pud_ha`)

Owner priority (2026-11-30): the most uniform **cured** coating stack (PUD basecoat + HA topcoat) from the SAICCS two-coat process, by adjusting the coating viscosities, HACS cure temperature/time, heated air and tip jets (SCFH) and the fill/withdraw pumps.

## How to continue
- `saiccs_pud_ha` holds the optimized settings (v0.24.0, night 6: tolerance-aware; unchanged on nights 8–9) and `saiccs_pud_ha_baseline` the original ones; `--preset saiccs_pud_ha_baseline` evaluates against the original. Searches since night 2 use `--cycle-cap 1200` (20 min).
- `node tools/optimize.mjs baseline | scan | search | verify | eval | robust | robust-search` (see the header of `tools/optimize.mjs`). Physics-free bookkeeping (levers, ranges, score, searches) is in `src/core/optimize.js`.
- Every run is appended to `docs/optimization/runs.jsonl` (settings, all metrics, grid, constraint set). The best feasible point at the normal grid (ns = 120) is kept in `docs/optimization/best.json` (no thickness target) and `best-stack<µm>um.json` (with `--min-stack`); a search starts from it with `--from best`, so later nights continue instead of starting over. `key=value` arguments move the start point.
- Files from night 4 (tip jets 15 SCFH already in them): `best-stack1.8um.json`, `best-stack2um.json`, `best-stack2.2um.json` (all levers, base up to 20 cP) and `best-stack2.21um.json` (= the 2.2 µm track **with the base held at 10 cP**; `--min-stack 2.21` only keeps it apart). `best.json` and `best-stack1.5um.json` are from nights 1–2 and still have 5 SCFH jets: pass `baseJetScfh=15 topJetScfh=15`.
- Objective: area-weighted CoV of the total dry stack (base + top) over the evaluation zone (s = 1–34 mm). Constraints (penalised; "feasible" = all met): both coats ≥ 90% cured at the end (base: at the moment the top coat goes on), coverage ≥ 99.9% for both coats, base coat solvent left ≤ 25% of its solids when the top coat goes on, no tip pool > 0.3 µL at either settle point, and an optional minimum mean stack (`--min-stack`). Soft cycle-time cap. Also tracked: top-coat CoV, axial ratio of the stack (top third vs bottom third of the zone), tip deposit (largest row mean below the zone ÷ zone mean), cycle time.
- Tolerance-aware search (night 6): `robust-search --min-stack 2.2 --levers …` scores each point by the **worst** stack CoV over the nominal run and the four pump+lot corners (`ROBUST_CORNERS`: each coat's withdraw pump ±10% with its lot ±20%; 5 runs per point); the build target applies to the nominal run only. Its best point is in `best-robust-stack2.2um.json` (since night 8 the 1000 cP HA point, not the preset; night 6's point is the preset itself). `--runs 0` just scores the start point. `--track <name>` keeps a separate best file (`best-robust-<name>-stack…json`) for a lever set the owner has not accepted yet (night 9: `--track pud20`, the 20 cP PUD with a viscous HA).
- Since night 8 every run also reports the **proximal edge zone** of the stack (`edge` = rows from the top of the zone whose mean is < 90% of the zone's median row, drained from the open upper end before the film set; its share of the stack variance; and the CoV of the rest of the zone, `stackEdgeMm`, `stackEdgeShare`, `stackInteriorCov`). The objective is unchanged (whole zone, 1–34 mm).
- Ranges: pumps 0.1–10 mL/min, heated air 20–60 SCFH at 60–80 °C (owner's machine limits); base 1–20 cP, top 200–1000 cP; base cure 60–900 s, top cure 120–1800 s; tip jets 0–20 SCFH.

## Applied to the preset (v0.24.0, 2026-12-07; earlier v0.22.0/v0.22.1/v0.23.0)
`saiccs_pud_ha` uses the best **tolerance-aware** point found at the original film build (dry stack ≈ 2.2 µm) **with the PUD basecoat kept at 10 cP** ("a little above water"); the original settings are kept as `saiccs_pud_ha_baseline`. Tests (`test/process.test.mjs`) check that the preset meets every constraint, has a stack CoV < 16%, beats the baseline by > 5 points at the same build (±10%), keeps the axial ratio < 1.2×, the tip deposit < 4.5× and the cycle within 5% of the original, and that all four pump+lot corners stay feasible with stack CoV < 18%.

| Setting | Original (`saiccs_pud_ha_baseline`) | v0.22.1 (nights 2–3) | v0.23.0 (night 4) | **v0.24.0 (night 6)** |
|---|---|---|---|---|
| Base coat (PUD) viscosity | 5 cP | 10 cP | 10 cP | 10 cP |
| Top coat (HA) viscosity | 500 cP | 270 cP | 520 cP | **611 cP** |
| Base coat fill / withdraw pump | 1.2 / 1.2 mL/min | 1.2 / 1.0 mL/min | 1.2 / 0.95 mL/min | 1.2 / **0.982** mL/min |
| Top coat fill / withdraw pump | 1.2 / 1.2 mL/min | 1.2 / 7.0 mL/min | 1.2 / 0.38 mL/min | 1.2 / **0.285** mL/min |
| HACS base coat cure | 30 SCFH at 60 °C, 240 s | 42 SCFH at 80 °C, 180 s | 20 SCFH at 80 °C, 240 s | **20.3** SCFH at 80 °C, 240 s |
| HACS top coat cure | 30 SCFH at 60 °C, 600 s | 27 SCFH at 80 °C, 600 s | 31 SCFH at 80 °C, 570 s | **30.6** SCFH at 80 °C, 570 s |
| Tip jets (both cures) | 5 SCFH | 15 SCFH | 15 SCFH | 15 SCFH |

| Result | Original | v0.22.1 | v0.23.0 | **v0.24.0** | v0.24.0, ns = 200 | v0.24.0, tip rows ×2 |
|---|---|---|---|---|---|---|
| Dry stack mean | 2.28 µm | 2.23 µm | 2.23 µm | 2.20 µm | 2.21 µm | 2.21 µm |
| **Stack CoV** | **23.7%** | **18.7%** | **16.9%** | **14.8%** | 14.9% (v0.23.0: 16.8%) | 14.9% (v0.23.0: 17.0%) |
| **Worst pump+lot corner** (stack CoV) | — | — | 19.1% | **16.5%** | 16.4% (v0.23.0: 19.0%) | |
| Base / top coat CoV | 15 / 33% | 19 / 30% | 12 / 22% | 12 / 18.5% | 12 / 18.5% | 12 / 18.8% |
| Axial ratio (stack) | 1.63× | 1.31× | 1.15× | **1.07×** | 1.08× | 1.04× |
| Tip deposit (÷ zone mean) | 9.7× | 3.1× | 2.4× | 2.6× | 3.1× | 3.0× |
| Cure base / top | 86 / 68% ✗ | 97 / 99% | 100 / 98% | 100 / 99% | 100 / 99% | 100 / 99% |
| Tip pool at the settle points | 0 | 0 | 0 | 0 | 0 | 0 |
| Cycle time | 17.8 min | 16.6 min | 18.0 min | 18.3 min | | |

Why the night-6 point is better (and more robust): the top coat is withdrawn even more slowly (0.285 mL/min) and the lost build is made up with a more viscous HA (611 cP). A slower meniscus lays down a film further below the thickness gravity drainage can hold before the heated air sets it, so the HA film is pump-set over the whole bore (top coat 22 → 18.5% CoV, axial 1.15 → 1.07×), and a +10% pump with a +20% lot no longer tips it into the drainage regime (worst corner 19.1 → 16.5%). The base withdraw is a touch faster (0.95 → 0.98 mL/min) to carry a little more of the build in the flat PUD layer. The air flows moved by < 0.5 SCFH (no practical change). The search's 640 s top cure gives the same result at 570 s (both 99% cured), so the cure time is unchanged and the cycle grows only 0.3 min (slower withdraw).

Why the v0.23.0 point worked (night 4): a slow top withdraw (0.38 mL/min, meniscus ~1 mm/s in the nozzle) lays down a pump-set HA film that is about as thick as gravity drainage can hold before the heated air sets it, so it no longer drains toward the tip (top coat 1.6× → 1.15× thicker at the bottom of the zone); the more viscous HA (520 cP, close to the owner's original ~500 cP) keeps the film build at ~1.24 µm despite the slow meniscus. The faster v0.22 withdraw (7 mL/min of a 270 cP HA) made the drainage film, which is inherently √x-shaped. The base coat is withdrawn a little slower and cured with gentle air (20 SCFH), which keeps it flat (CoV 19 → 12%). Price: +1.4 min of cycle (the slow withdraw takes ~1 min longer).

Points not applied (they need a decision from the owner):
| Point | Stack mean | Stack CoV | Top CoV | Axial | Cure base/top | Cycle | Settings (differences from the v0.23.0 preset) |
|---|---|---|---|---|---|---|---|
| Same build, base 20 cP (`best-stack2.2um.json`, rounded) | 2.23 µm | **12.8%** (ns 200: 12.7%, tip ×2: 13.1%) | 15.1% | 1.03× | 100 / 98% | 18.8 min | base 20 cP, top 540 cP, base withdraw 0.68, top withdraw 0.23, base air 22 SCFH, top air 36 SCFH |
| Thinner stack, 2.0 µm (`best-stack2um.json`) | 2.01 µm | 11.7% | 15.2% | 1.06× | 100 / 99% | 18.5 min | base 18.9 cP, top 418 cP, base withdraw 0.57, top withdraw 0.27, base air 22, top air 31 SCFH, base cure 235 s, top cure 565 s |
| Thinner stack, 1.8 µm, base 10 cP (night-4 scan) | 1.78 µm | 11.7% | 15.2% | 1.02× | 100 / 98% | 18.6 min | the 20 cP point above with the base at 10 cP |
| Thinner stack, 1.8 µm (`best-stack1.8um.json`) | 1.81 µm | 9.9% | 13.5% | 1.08× | 100 / 99% | 19.1 min | base 17.1 cP, top 521 cP, base withdraw 0.44, top withdraw 0.21, top air 31.5 SCFH |
| Same build, base 10 cP, **HA 1000 cP** (`best-robust-stack2.2um.json`, night 8) | 2.21 µm | **12.9%** (ns 200: 12.6%), worst corner 14.3% | 14.6% | 1.04× | 100 / 98% | 19.2 min | HA 1000 cP, top withdraw 0.166, base withdraw 0.974, top air 33.6, base air 20 SCFH |
| Same build, **PUD 20 cP and HA 895 cP** (`best-robust-pud20-stack2.2um.json`, night 9) | 2.22 µm | **11.1%** (ns 200: 11.0%), worst corner **12.2%** (ns 200: 12.0%) | 12.8% | 1.05× | 100 / 98% | 19.7 min | base 19.5 cP, HA 895 cP, base withdraw 0.598, top withdraw 0.153, base air 20, top air 39.6 SCFH |
| Thinner stack, 1.5 µm (`best-stack1.5um.json`, night 2; 15 SCFH jets) | 1.50 µm | 9.2% | 11% | 1.05× | 100 / 100% | 19.2 min | top withdraw 0.168, top 445 cP, base 9.1 cP, base withdraw 0.66 |

**Owner decisions:** (0, night 8) about two thirds of the remaining stack variance is the first ~4 mm below the proximal opening (the film drains from the open upper edge before it sets; beyond it the applied stack's CoV is 7.7%): is that end of the loading chamber part of the surface that matters, or should the evaluation zone start lower? And is a ~1000 cP HA lot practical (12.9% / worst 14.3% at the same 10 cP PUD and build, vs 14.8% / 16.5%)? (Night 9: with **both** a ~20 cP PUD and a ~900 cP HA, 11.1% / worst 12.2%.) (1) a thicker PUD basecoat (20 cP, still in the stated 1–20 cP range) gives the same stack build at 12.8% instead of 16.9%: the base viscosity only sets the base film build (at fixed other settings, 10 → 20 cP takes the stack 1.78 → 2.23 µm while its CoV stays 11.7–12.8%); is a ~20 cP PUD acceptable? (2) What dry thickness does the stack need? About 1.8 µm with the 10 cP PUD gives ~12%.

## 2026-12-11 — night 10: mass balance closed; candidate points re-scored (15 whole-process runs, ≈ 1 min on 2 workers)

Health check green (core 27/27, process 25/25, every preset < 60 s; `saiccs_pud_ha` 2.20 µm at 14.8%). Still no owner decisions, so tonight traced the ~2 µL that had been missing from the SAICCS mass balance since night 4 (463.6 pumped − 23.9 evaporated − 437.0 dripped − 0.55 left = 2.08 µL), since the optimizer's drip and tip-pool bookkeeping rests on it.

Cause (found by checking the balance every step, including the liquid column still in the bore): film behind the withdrawing meniscus drains back into the column (physically right: the Bretherton film relaxes into the meniscus), and the solver collected that flow in `fs.maskInflow`, but only bridged plugs ever added it to their volume; the fill-stage and vacuum columns did not, so ~0.14 µL/s simply vanished during the 18 s pumped withdraw. Three smaller items: the primed wall film above the rising level during filling was created from the held state without being booked (its evaporation was over-counted), the last rows of the bevelled tip received more film than the column still held (the last row kept the held 20 µm placeholder film), and the vacuum stage booked neither its column nor what it pumped out.

| Preset | Gap before | Gap now | Films |
|---|---|---|---|
| `saiccs_ha_heated` | 2.08 µL | 0.005 µL (worst during the run 0.07) | unchanged (max 4.01 → 4.00 µm) |
| `saiccs_pud_ha` (top-coat books) | 0.85 µL | 0.02 µL | stack CoV 14.8 → 14.9% |
| `cartridge_vacuum` | not booked (deposited 0) | 0.0002 µL | CoV 52 → 45%: no 13 µm tip-row film from nothing |
| `catheter_lumen_dip` | — | — | CoV 14 → 13%: the held column no longer loses 0.6 µL of stale bath inflow |

Re-scored with `robust-search --runs 0` (nominal + four pump+lot corners, ns = 120): applied preset 14.9% / worst 16.5%; PUD 10 cP + HA 1000 cP 12.9% / 14.4%; PUD 19.5 cP + HA 895 cP 11.1% / 12.2%. The ranking and the numbers in the owner's menu above stand.

### Next
- Owner: (a) does the first ~3–4 mm below the proximal opening matter? (b) a ~20 cP PUD, (c) a more viscous HA (~900–1000 cP, with its real solids), (d) the required dry stack and the tip-jet flow limit. Each accepted option has its point ready: (b) 12.8%, (c) 12.9%, (b)+(c) 11.1%.
- Small: a 0.16 µL (0.04%) transient in the middle of the vacuum pull that closes by its end.

## 2026-12-10 — night 9: both owner options together (20 cP PUD + viscous HA); stack difference map (≈ 205 whole-process runs, ≈ 8 min on 2 workers)

Health check green (core 27/27, process 25/25, every preset < 60 s; `saiccs_pud_ha` 2.20 µm at 14.8%, unchanged). No owner decisions yet, so tonight answered "what if the owner accepts **both** open options" — a ~20 cP PUD (night 4) and a more viscous HA (night 8) — so the menu the owner chooses from is complete.

### Tolerance-aware search with both (stack ≥ 2.2 µm)
`robust-search --track pud20` (new option: its own best file, so the 10 cP-PUD track in `best-robust-stack2.2um.json` is untouched); Nelder–Mead, step 0.06, levers top withdraw, HA viscosity, base withdraw, PUD viscosity (≤ 20 cP), top and base air; 40 points × 5 runs. Start: the night-4 20 cP point with the HA raised to 800 cP and the top withdraw scaled to keep the HA build (U ∝ 1/μ: 0.23 → 0.154 mL/min).

| Point | Nominal stack | Nominal CoV | Worst corner | Top / base CoV | Axial | Edge (var share; CoV beyond) | Tip | Cure | Cycle |
|---|---|---|---|---|---|---|---|---|---|
| applied preset (v0.24.0; PUD 10, HA 611 cP) | 2.20 µm | 14.8% | 16.5% | 18.5 / 12% | 1.07× | 4.4 mm (64%; 7.7%) | 2.6× | 100/99% | 18.3 min |
| PUD 10, HA 1000 cP (night 8) | 2.21 µm | 12.9% | 14.3% | 14.6% / — | 1.04× | — | 1.9× | 100/98% | 19.2 min |
| PUD 20, HA 535 cP (night 4) | 2.20 µm | 12.8% | 14.1% (night 5) | 15.2 / 11.6% | 1.03× | 3.8 mm (67%; 6.2%) | 2.4× | 100/98% | 18.6 min |
| start: PUD 19.6, HA 800 cP, top withdraw 0.154 | 2.23 µm | 11.7% | 12.9% (base thick) | 12.3% / — | 1.05× | 3.5 mm (72%; 5.1%) | 2.6× | 100/98% | 19.6 min |
| **best: PUD 19.5 cP, HA 895 cP, top withdraw 0.153, base withdraw 0.598, top air 39.6, base air 20 SCFH** | 2.22 µm | **11.1%** (ns 200: **11.0%**) | **12.2%** top thick (ns 200: 12.0%) | 12.8 / 10.3% | 1.05× | 3.2 mm (71%; **5.0%**) | 2.7× (ns 200: 3.0×) | 100/98% | 19.7 min |

Findings:
- The two options add up: each alone gives ~12.8–12.9% (worst corner 14.1–14.3%); together 11.1% (worst 12.2%), against 14.8% / 16.5% for the applied preset. Converged on the grid (ns 200: 11.0 / 12.0%).
- With both, the stack beyond the proximal edge zone is at 5.0% CoV; the edge zone (first 3.2 mm below the opening) is now ~71% of what is left. Shorter than with the 10 cP PUD (4.4 mm), as x_e ∝ h0² t / μ predicts for a thicker, more viscous base film laid down more slowly.
- The search moved the base withdraw down (0.675 → 0.598 mL/min, a thinner but flatter PUD layer: base CoV 10.3%) and made up the build with the HA (895 cP, 1.05 µm); more top air (39.6 SCFH) sets the upper HA film sooner. Cycle +1.4 min over the preset (slow withdraws), inside the 20 min cap.
- **Not applied**: both a ~20 cP PUD and a ~900 cP HA need the owner's OK (and an HA that viscous will in practice also change its solids, which the model holds fixed).

### Two-coat A/B difference map now maps the dry stack (v0.24.3)
The comparison card's difference map (and the "Show difference map" view, its hover and summary) compared only the top coat's dry film, so a base-coat change showed ~0 difference although the stack row said −11%. It now compares the total dry coating: the stack (base + top) for a two-coat run, the dry film otherwise; the reference snapshot keeps the stack field. Example (`ui-compare-test saiccs_pud_ha`, PUD 10 → 6.3 cP): map average −0.253 µm (thinner on 99% of the zone), matching the stack row (−0.25 µm); before, ~0. The test now requires this.

### Next
- Owner: (a) does the first ~3–4 mm below the proximal opening matter? (b) a ~20 cP PUD, (c) a more viscous HA (~900–1000 cP, with its real solids), (d) the required dry stack and the tip-jet flow limit. Each accepted option has its point ready: (b) 12.8%, (c) 12.9%, (b)+(c) 11.1%.
- Trace the ~2 µL left unaccounted in the `saiccs_ha_heated` mass balance.

## 2026-12-09 — night 8: where the remaining non-uniformity is, and a more viscous HA (≈ 200 whole-process runs, ≈ 6 min on 2 workers)

Health check green (all tests; every preset < 60 s; `saiccs_pud_ha` 3.3 s, 2.20 µm at 14.8%, unchanged).

### 1. Decomposing the applied preset's stack CoV (14.8%)
Row means along the bore (dry µm, base / top): 0.57 / 0.60 at 1 mm, 0.89 / 0.92 at 4 mm, 1.08 / 1.25 at 10 mm, 1.08 / 1.45 at 21 mm, 0.97 / 1.11–1.24 in the nozzle; around the bore only ±4% (within-row CoV 4.4%). Stack CoV over sub-zones: 1–34 mm 14.8%, 3–34 mm 9.8%, **6–34 mm 7.5%**, 6–23 mm 5.4%, 23–34 mm (taper and nozzle) 9.9%.

So most of what is left is the **proximal edge zone**: the first ~4 mm below the open upper end are thinner in both coats. Cause (checked against the frames of the top coat): the withdrawn film (Bretherton, h0 ≈ 57 µm wet for the HA in the 2.8 mm chamber at 0.19 mm/s) has no liquid above it, so it drains to the Jeffreys profile h = √(μx/ρgt) wherever that is thinner than h0, i.e. over x < x_e = h0² ρ g t / μ. With t ≈ 100 s (the rest of the withdraw plus the time until the heated air sets it) x_e ≈ 5 mm, as simulated (4.4 mm). It is the same for the PUD. New: `drainageEdgeLength` (`src/core/physics.js`) with a solver test (a uniform 50 µm film below a dry edge: Jeffreys within 4% above x_e = 7.1 mm, untouched h0 below it), and the zone statistics report the edge (`edgeMm`, its share of the variance, the CoV beyond it); the optimizer prints them and the app's results panel says it (v0.24.2). Applied preset: **edge 4.4 mm = 64% of the stack variance; CoV beyond it 7.7%**.

x_e ∝ h0² t / μ: at a fixed film build, a more viscous coating withdrawn more slowly lays down the same h0 but holds it better, which is why the searches kept moving the HA up in viscosity. Air, jets and temperature can only shorten t after the withdraw, and more air shears the film at the taper (below).

### 2. Local scan around the applied preset (ns = 120)
| Change | Stack | Stack CoV | Top CoV | Axial | Edge (var share) | CoV beyond edge | Cycle |
|---|---|---|---|---|---|---|---|
| applied preset | 2.20 µm | 14.8% | 18.5% | 1.07× | 4.4 mm (64%) | 7.7% | 18.3 min |
| HA 450 cP | 2.00 µm | 13.7% | 16.5% | 1.04× | 4.1 mm (66%) | 6.9% | 18.3 min |
| HA 800 cP | 2.41 µm | 16.1% | 20.6% | 1.12× | 5.0 mm (61%) | 8.6% | 18.3 min |
| HA 450 cP, top withdraw 0.387 (same build) | 2.17 µm | 16.0% | 21.3% | 1.11× | 4.7 mm (62%) | 8.5% | 18.0 min |
| HA 800 cP, top withdraw 0.218 (same build) | 2.23 µm | 14.0% | 16.6% | 1.06× | 4.1 mm (65%) | 7.0% | 18.7 min |
| **HA 1000 cP, top withdraw 0.174 (same build)** | 2.25 µm | **13.2%** | 15.2% | 1.06× | 4.1 mm (68%) | 6.3% | 19.2 min |
| top air 20 / 45 / 60 SCFH | 2.25 / 2.16 / 2.13 µm | 15.2 / 15.2 / 14.9% | 20.2 / 19.1 / 18.6% | 1.18 / 1.03 / 1.04× | 5.0 / 4.1 / 3.5 mm | 7.1 / 9.3 / 9.3% | 18.3 min |
| base air 35 / 50 SCFH | 2.15 / 2.11 µm | 16.3 / 16.9% | 18.5% | 1.03 / 1.09× | 4.4 / 4.1 mm | 10.4 / 11.6% | 18.3 min |
| base withdraw 0.7 / 1.4 mL/min | 2.02 / 2.40 µm | 13.9 / 17.9% | 18.5% | 1.10 / 1.14× | 4.4 / 5.9 mm | 7.5 / 8.8% | 18.5 / 18.2 min |
| 20 cP PUD candidate (`best-stack2.2um.json`) | 2.20 µm | 12.8% | 15.2% | 1.03× | 3.8 mm (67%) | 6.2% | 18.6 min |

More heated air shortens the edge (60 SCFH: 3.5 mm) but strips the film at the taper, so the CoV beyond the edge rises (7.7 → 9.3%) and the total does not improve. The viscous-HA / slow-withdraw direction keeps paying off up to the 1000 cP top of the HA range.

### 3. Tolerance-aware search with the HA up to 1000 cP (PUD 10 cP, stack ≥ 2.2 µm)
`robust-search` (Nelder–Mead, step 0.06; levers top withdraw, HA viscosity, base withdraw, top and base air; 36 points × 5 runs) from HA 1000 cP / top withdraw 0.174:

| Point | Nominal stack | Nominal CoV | Worst corner | Top CoV | Axial | Tip | Cure | Cycle |
|---|---|---|---|---|---|---|---|---|
| applied preset (v0.24.0) | 2.20 µm | 14.8% (ns 200: 14.9%) | 16.5% (top thick) | 18.5% | 1.07× | 2.6× | 100/99% | 18.3 min |
| start: HA 1000 cP, top withdraw 0.174 | 2.25 µm | 13.2% | 14.7% (base thick) | 15.2% | 1.06× | 2.0× | 100/99% | 19.2 min |
| **best: HA 1000 cP, top withdraw 0.166, base withdraw 0.974, top air 33.6, base air 20 SCFH** | 2.21 µm | **12.9%** (ns 200: **12.6%**) | **14.3%** (base thick) | 14.6% (ns 200: 14.4%) | 1.04× | 1.9× | 100/98% | 19.2 min |

The HA viscosity stayed at the 1000 cP bound (the search would go further). Gain over the applied preset: nominal −1.9 points, worst corner −2.2 points, at +0.9 min of cycle (the slower withdraw). **Not applied**: 1000 cP is twice the owner's ~500 cP HA, and a more viscous HA in practice usually means a different concentration or molecular weight, which also changes the solids and the film build; the model only changes the viscosity. It goes to the owner with the 20 cP PUD question.

### Next
- Owner: (a) does the first ~4 mm of the loading chamber below the proximal opening matter (it is ~2/3 of the remaining variance)? (b) Is a ~1000 cP HA lot practical (with its real solids)? (c) The 20 cP PUD, the required dry stack and the tip-jet flow limit (open since night 2–4).
- If the owner accepts both the 20 cP PUD and a more viscous HA, a robust search with both (each alone gives ~12.8–12.9%).
- Two-coat A/B difference map over the stack; trace the ~2 µL left unaccounted in the `saiccs_ha_heated` mass balance.

## 2026-12-08 — night 7: results panel shows the stack (no new optimization runs)

Health check green (all tests, preset regression: every preset < 60 s; `saiccs_pud_ha` 3.7 s, stack 2.20 µm at 14.8%, unchanged). Still no owner decisions, so tonight closed the night-6 "Next" UI item instead of searching further: for a two-coat run the app's headline cards now show the dry stack and its CoV (14.8%), the objective here, instead of the top coat's 19%, and the A/B comparison reports stack mean and stack CoV (v0.24.1). Best point and preset unchanged (v0.24.0 settings above).

### Next
- Owner: a ~20 cP PUD (12.8%, worst case 14.1%) vs the 10 cP PUD (14.8%, worst case 16.5%); required dry stack; tip-jet flow limit; whether a ~610 cP HA is practical.
- Robust search on the 20 cP candidate if the owner accepts it.
- Two-coat A/B difference map over the stack; trace the ~2 µL left unaccounted in the `saiccs_ha_heated` mass balance.

## 2026-12-07 — night 6: tolerance-aware search with the PUD at 10 cP, applied (≈ 460 whole-process runs, ≈ 30 min on 2 workers)

Still no owner decisions on the 20 cP PUD or the stack thickness, so tonight did night 5's next step: minimise the **worst** stack CoV over the pump+lot tolerances rather than the nominal CoV, keeping the 10 cP PUD and the ~2.2 µm build. New command `robust-search` (bookkeeping `robustCornerSettings` / `robustScore` in `src/core/optimize.js`, unit-tested): each point is run nominally and at the four corners that bound each coat's build (withdraw pump ±10% with that coat's lot ±20%); score = worst stack CoV + the nominal run's penalties (incl. the 2.2 µm build target) + any corner's constraint penalty (not the build: a thin corner is thin by construction). Levers: top withdraw, HA viscosity, base withdraw, top and base heated air, top cure time (PUD 10 cP, 80 °C, jets 15 SCFH and fill pumps fixed: the night-5 study showed they don't move the build or the CoV).

| Search | Points (runs) | Worst corner CoV | Nominal CoV / build | Settings |
|---|---|---|---|---|
| start = v0.23.0 preset | 1 (5) | 19.1% (top thick) | 16.9% / 2.23 µm | top withdraw 0.38, HA 520 cP, base withdraw 0.95, air 20 / 31 SCFH, top cure 570 s |
| Nelder–Mead, step 0.08 | 50 (250) | 16.6% (top thick) | 14.9% / 2.20 µm | top withdraw 0.285, HA 611 cP, base withdraw 0.982, air 20.3 / 29.6 SCFH, top cure 640 s |
| compass refinement, step 0.05 | 30 (150, some cached) | **16.5%** (top thick) | **14.8%** / 2.20 µm | as above, top air 30.6 SCFH |
| same, top cure 570 / 600 s | 2 (10) | 16.5% | 14.8% / 2.20 µm, cure 99% | cycle 18.3 / 18.8 min (640 s: 19.5 min) |
| grid check ns = 200: new / v0.23.0 | 2 (10) | 16.4% / 19.0% | 14.9% / 16.8% | |
| tip rows ×2 (nominal) | 1 | | 14.9% / 2.21 µm, axial 1.04×, tip 3.0× | |

Full tolerance study of the applied point (`robust --from preset`, 35 runs, ns = 120): every single tolerance and every corner is feasible; stack 2.00–2.40 µm, CoV 13.4–16.5% (v0.23.0: 15.0–19.1%). Single tolerances: ±10% top withdraw → 14.1 / 15.6%, HA lot ±20% → 14.0 / 15.7%, ±10% base withdraw → 14.8 / 15.6%; air ±10%, jets ±20%, −3 °C and fill pumps ≤ 0.2 point. Worst corners: top thick 16.5% (axial 1.14×), base thick 16.3%; the thin corners are more uniform (13.4–14.6%).

Findings:
- **Robust and nominal agree here**: the search for the best worst case also found a better nominal point (14.8% vs night 4's 15.8% at the same 10 cP PUD and 2.2 µm). Night 4 had stopped at the top withdraw of ~0.36 mL/min; going slower while raising the HA viscosity to keep the build is better on both counts, because it moves the HA film away from the drainage limit.
- The CoV is still set by the HA top coat (18.5%); the PUD layer is at 12%. With the PUD held at 10 cP, getting the stack much below ~15% at 2.2 µm needs the 20 cP PUD (12.8%, worst 14.1%) or a thinner stack.
- The HA viscosity moved to 611 cP (owner's original ~500 cP; still inside the 200–1000 cP range). If the HA lot can't be made that viscous, the night-4/v0.23.0 settings (520 cP, 0.38 mL/min) remain a good fallback.

### Next
- Owner: a ~20 cP PUD (12.8%) vs the 10 cP PUD (now 14.8%, worst case 16.5%); required dry stack; tip-jet flow limit; whether a ~610 cP HA is practical.
- Robust search on the 20 cP candidate (worst corner 14.1% today) if the owner accepts it.
- Results panel: the headline "Uniformity" card shows the top coat's CoV for a two-coat run (19%); the optimization objective is the stack CoV (14.8%). Show the stack CoV there (or both).
- Trace the ~2 µL left unaccounted in the `saiccs_ha_heated` mass balance.

## 2026-12-05 — night 5: tolerance study of the applied point and the 20 cP candidate (≈ 75 whole-process runs, ≈ 3 CPU-minutes)

No owner decisions yet, so tonight answers "how tight do the pumps and the HA lot need to be?" New command `node tools/optimize.mjs robust` (perturbations in `robustPerturbations`, `src/core/optimize.js`): each setting moved one at a time by a realistic tolerance — peristaltic pumps ±10%, coating-lot viscosity ±10% and ±20% (allowed outside the search range, since a lot is not a setting), heated air ±10%, tip jets ±20%, air temperature −3 °C (the optimum sits at the 80 °C limit) — plus "corners" where the pump and the viscosity of one coat both err the same way (both thicken or both thin that coat). Steps the machine limits would clamp away (heated air below 20 SCFH) are skipped. Runs are logged but never become a `best*.json`.

### Applied preset (v0.23.0: base 10 cP, HA 520 cP, top withdraw 0.38 mL/min), ns = 120
| Perturbation | Stack mean | Δ build | Stack CoV | Δ CoV | Top CoV | Axial | Tip | Cure |
|---|---|---|---|---|---|---|---|---|
| start | 2.23 µm | — | 16.9% | — | 22.1% | 1.15× | 2.4× | 100/98% |
| top withdraw −10 / +10% | 2.17 / 2.29 µm | −2.9 / +2.6% | 15.9 / 17.9% | −1.0 / +1.0 | 20.2 / 24.0% | 1.11 / 1.19× | 2.5 / 2.4× | 100/98% |
| HA viscosity −20 / −10 / +10 / +20% | 2.08 / 2.16 / 2.30 / 2.37 µm | −6.9 / −3.3 / +3.2 / +6.3% | 15.8 / 16.4 / 17.4 / 18.0% | −1.1 … +1.1 | 20.3–23.7% | 1.10–1.20× | 2.3–2.5× | 98–99% |
| base withdraw −10 / +10% | 2.17 / 2.29 µm | −2.5 / +2.8% | 16.5 / 16.9% | −0.4 / 0.0 | 22.1% | 1.13–1.15× | 2.3–2.5× | 100/98% |
| PUD viscosity −20 / −10 / +10 / +20% | 2.10 / 2.17 / 2.29 / 2.35 µm | −5.8 / −2.9 / +2.7 / +5.3% | 16.7–17.1% | ≤ 0.2 | 22.1% | 1.15× | 2.3–2.5× | 100/98% |
| fill pumps ±10% | 2.23 µm | ≤ 0.2% | 16.9–17.0% | ≤ 0.1 | 22.0–22.2% | 1.14–1.15× | 2.4× | 100/98% |
| heated air +10% (base) / ±10% (top) | 2.22–2.24 µm | ≤ 0.5% | 17.0–17.3% | ≤ 0.4 | 22.1–22.8% | 1.12–1.16× | 2.3–2.6× | 98–99% |
| tip jets ±20% (base / top) | 2.23 µm | ≤ 0.1% | 16.9% | 0.0 | 22.1% | 1.14–1.15× | 2.2–2.9× / 1.9–2.4× | 100/98% |
| air temperature −3 °C (base / top) | 2.23 µm | 0.0% | 17.0% | +0.1 | 22.1–22.4% | 1.15–1.16× | 2.4–2.5× | 99/98%, 100/97% |
| **corner: top withdraw +10% & HA +20%** | **2.43 µm** | **+9.1%** | **19.1%** (ns 200: 19.0%) | **+2.2** | 25.9% | 1.26× | 2.4× | 100/98% |
| corner: top withdraw +10% & HA +10% | 2.36 µm | +6.0% | 18.5% | +1.6 | 25.0% | 1.23× | 2.4× | 100/98% |
| corner: top withdraw −10% & HA −10 / −20% | 2.10 / 2.02 µm | −6.1 / −9.4% | 15.5 / 15.0% (ns 200: 14.7%) | −1.4 / −1.9 | 19.4 / 18.6% | 1.09 / 1.07× | 2.5× | 100/99% |
| corner: base withdraw ±10% & PUD ±10 / ±20% | 2.05–2.41 µm | −8.0 … +8.0% | 16.4–17.5% | −0.5 … +0.6 | 22.1% | 1.14–1.15× | 2.3–2.5× | 100/98% |

### 20 cP PUD candidate (owner decision; base 20 cP, HA 540 cP, top withdraw 0.23, base withdraw 0.68 mL/min, air 22 / 36 SCFH), ns = 120
| Perturbation | Stack mean | Δ build | Stack CoV | Δ CoV | Top CoV | Axial |
|---|---|---|---|---|---|---|
| start | 2.23 µm | — | 12.8% | — | 15.1% | 1.03× |
| top withdraw ±10% | 2.18 / 2.28 µm | −2.3 / +2.2% | 12.3 / 13.4% | ∓0.6 | 13.8 / 16.4% | 1.03–1.04× |
| HA viscosity ±10 / ±20% | 2.11–2.34 µm | −5.5 … +5.0% | 12.3–13.4% | −0.6 … +0.5 | 14.0–16.2% | 1.03–1.04× |
| base withdraw ±10% | 2.16 / 2.30 µm | −3.2 / +3.0% | 12.2 / 13.5% | ∓0.7 | 15.1% | 1.04× |
| PUD viscosity ±10 / ±20% | 2.07–2.38 µm | −7.3 … +6.8% | 12.4–13.3% | −0.5 … +0.5 | 15.1% | 1.03–1.04× |
| air, jets, −3 °C, fill pumps | 2.22–2.24 µm | ≤ 0.4% | 12.7–13.0% | ≤ 0.2 | 14.7–15.2% | 1.02–1.05× |
| worst corner (base withdraw +10% & PUD +20%) | 2.46 µm | +10.1% | **14.1%** | +1.2 | 15.1% | 1.05× |
| top withdraw +10% & HA +20% | 2.40 µm | +7.5% | 14.0% | +1.2 | 17.6% | 1.05× |

Findings:
- **Every perturbation of both points stays feasible** (cure ≥ 97%, coverage 100%, no tip pool, base dry before the top coat). Only the top-cure −3 °C case drops the top cure to 97%; the margin above 90% is large.
- **Film build follows the withdraw pumps and the coating viscosities**: ±10% on either withdraw pump → ±2.5–3% stack, ±20% on either lot's viscosity → ±5–7% stack (each moves only its own coat). Fill pumps, air, jets and temperature hardly move the build (≤ 0.5%).
- **Uniformity of the applied point is most sensitive to the top coat's build**: anything that thickens the HA film (faster top withdraw, more viscous lot) pushes it toward the drainage regime, raising the top-coat CoV and the axial ratio (worst corner 16.9 → 19.1%, axial 1.15 → 1.26×; grid-checked at ns 200). Erring thin is harmless (15%). So the applied point sits on the "thick" edge of the slow-withdraw window: if anything, set the top withdraw toward 0.34–0.36 mL/min rather than above 0.38.
- **The 20 cP candidate is both more uniform and more robust** (worst 14.1% vs 19.1%, axial ≤ 1.05× everywhere): its slow 0.23 mL/min top withdraw keeps the HA film well below the drainage limit, so the build comes from the PUD and the stack stays flat whichever way the tolerances go.
- Practical tolerances for the owner (applied point): a ±10% top withdraw pump alone moves the stack ±3%, a ±20% HA lot alone ±7%, both erring the same way up to ±9%. The stack CoV stays ≤ 18% for any single tolerance; it reaches 18.5–19.1% only when the top pump runs 10% fast **and** the HA lot is 10–20% more viscous. Tip jets ±20% only move the tip deposit (1.9–2.9×).

A test (`test/process.test.mjs`) now runs the worst corner (top withdraw +10%, HA +20%) and requires it to stay feasible with stack CoV < 21%; `test/core.test.mjs` checks the perturbation bookkeeping (machine limits respected, lot viscosity allowed past the search range).

### Next
- Owner: a ~20 cP PUD (12.8%, worst case 14.1%) vs the 10 cP PUD (16.9%, worst case 19.1%); required dry stack; tip-jet flow limit.
- A tolerance-aware ("robust") search: minimise the worst corner instead of the nominal CoV with the base at 10 cP (expected to move the top withdraw slightly down, trading a little build).
- Trace the ~2 µL left unaccounted in the `saiccs_ha_heated` mass balance.

## 2026-12-04 — night 4: staged heated air, slow-withdraw searches with the 15 SCFH jets, applied (≈ 330 whole-process runs, ≈ 30 CPU-minutes)

### 1. Staged heated air at the start of the top cure (night 3's idea) — does not help
The top cure (27 SCFH at 80 °C, 600 s) split into a first segment at other settings, then the main setting for the rest (same total time; 16 runs, ns = 120):

| First segment | Stack mean | Stack CoV | Top CoV | Axial | Top cure |
|---|---|---|---|---|---|
| none (v0.22.1) | 2.23 µm | 18.75% | 29.5% | 1.31× | 99% |
| 30 / 60 / 120 s at 20 SCFH, 60 °C | 2.20 / 2.17 / 2.13 µm | 18.85 / 18.75 / 18.23% | 29.8 / 29.5 / 28.5% | 1.30 / 1.27 / 1.25× | 99% |
| 240 s at 20 SCFH, 60 °C | 2.17 µm | 19.7% | 33.7% | 1.39× | 98% |
| 60 / 120 / 240 s at 20 SCFH, 80 °C | 2.21 / 2.25 / 2.26 µm | 18.6 / 19.9 / 20.2% | 28.8 / 33.0 / 33.8% | 1.28–1.41× | 99% |
| 360 s at 20 SCFH, 70 °C | 2.22 µm | 20.1% | 34.0% | 1.40× | 97% |
| whole cure at 20 SCFH, 80 °C | 2.26 µm | 20.3% | 33.9% | 1.41× | 99% |
| 60 / 120 s ambient (no heated air, jets on) | 2.10 / 1.98 µm | 19.3 / 19.4% | 31.3 / 30.9% | 1.29 / 1.20× | 99 / 98% |
| 30 / 60 / 120 s at 60 SCFH, 80 °C | 2.30 µm | 28.8 / 27.0 / 22.1% | 49.7 / 44.2 / 36.8% | 1.36–1.54× | 99% |

At most 0.5 point better, and only by letting more HA drain off (thinner stack); a strong first blast is much worse (it shears the film down the taper before it sets). Not implemented as a stage option: with a fast-withdrawn (drainage-set) HA film the √x drainage shape is fixed, and how fast the air sets it hardly changes it. The lever is the withdraw regime instead (below).

### 2. Slow top withdraw at a thicker build (Nelder–Mead, with the 15 SCFH tip jets)
Night 2 concluded that ~2.2 µm forces the fast, drainage-limited regime; that search started from the fast point and stayed there. Started instead from the slow-withdraw 1.5 µm point (with 15 SCFH jets), levers top/base withdraw, top/base viscosity, top/base air (36–60 runs each, then 50 more adding both cure times and the fill pumps):

| Target | Best stack CoV | Stack | Top / base CoV | Axial | Settings |
|---|---|---|---|---|---|
| ≥ 1.8 µm | **9.9%** | 1.81 µm | 13.5% / — | 1.08× | top withdraw 0.21, HA 521 cP, base 17.1 cP, base withdraw 0.44, top air 31.5, base air 22.6 SCFH |
| ≥ 2.0 µm | **11.7%** | 2.01 µm | 15.2% / — | 1.06× | top withdraw 0.27, HA 418 cP, base 18.9 cP, base withdraw 0.57, top air 31, base air 22 SCFH |
| ≥ 2.2 µm | **12.8%** | 2.20 µm | 15.2% / — | 1.03× | top withdraw 0.23, HA 535 cP, base 19.6 cP, base withdraw 0.675, top air 36, base air 21.5 SCFH |
| ≥ 2.2 µm, base held at 10 cP | **15.9%** (15.8% with the cure times and fill pumps also searched) | 2.21 µm | 21% / — | 1.12× | top withdraw 0.365, HA 516 cP, base withdraw 0.95, top air 30.5, base air 20.5 SCFH |

Base viscosity at the 2.2 µm / 12.8% point, everything else fixed: 10 / 12.5 / 15 / 17.5 / 20 cP → stack 1.78 / 1.90 / 2.01 / 2.12 / 2.23 µm at CoV 11.7 / 11.9 / 12.2 / 12.5 / 12.8%: the PUD viscosity sets the base film build, and the top coat's slow withdraw keeps the stack flat whatever it is. With the base at 10 cP the extra build has to come from the top coat, which needs a faster top withdraw (0.36–0.40 mL/min) and costs uniformity (~17%).

Rounded, dialable candidates (ns = 120; checks at ns = 200 and tip rows ×2):

| Candidate | Stack | Stack CoV | ns 200 | tip ×2 | Axial | Tip | Cure | Cycle |
|---|---|---|---|---|---|---|---|---|
| base 10 cP, HA 500 cP, top withdraw 0.36 | 2.17 µm | 16.2% | | | | | 100/98% | 18.1 min |
| base 10 cP, HA 520 cP, top withdraw 0.36 | 2.20 µm | 16.4% | | | | | 100/98% | 18.1 min |
| base 10 cP, HA 500 cP, top withdraw 0.38 | 2.20 µm | 16.7% | | | 1.14× | 2.4× | 100/98% | 18.0 min |
| **base 10 cP, HA 520 cP, top withdraw 0.38 (applied)** | **2.23 µm** | **16.9%** | 16.8% (2.25 µm) | 17.0% | 1.15× | 2.4× | 100/98% | 18.0 min |
| base 10 cP, HA 500 cP, top withdraw 0.40 | 2.23 µm | 17.2% | | | 1.16× | 2.4× | 100/98% | 18.0 min |
| base 20 cP, HA 540 cP, top withdraw 0.23 (owner decision) | 2.23 µm | **12.8%** | 12.7% | 13.1% | 1.03× | 2.4× | 100/98% | 18.8 min |

(Other settings of the applied point: base withdraw 0.95 mL/min, fill pumps 1.2 mL/min, base cure 20 SCFH at 80 °C for 240 s, top cure 31 SCFH at 80 °C for 570 s, jets 15 SCFH.) Slow-withdraw runs are also 3–5× faster to simulate (no fast plug through the taper).

### 3. Bug found by the drawn-volume check: extra liquid at the start of every fill-stage withdraw
With the slower withdraws a frame landed on the first withdraw step, and the drawn liquid was 3% short of the solver's. Cause: when the withdraw started, the held cells were unmasked and the plug then counted their placeholder film (2% of the bore radius) as film joining it, so the plug briefly held ~6–11 µL more than the bore; the excess left through the tip at once (counted as dripped, so the mass balance over-counted dripped liquid by ~11 µL per fill). The held cells now stay masked. Dry films, cure and every preset's metrics are unchanged (it only affected the bookkeeping and that one frame); worst drawn-volume error on `saiccs_pud_ha` 2.98% → 0.14%.

### Next
- Owner: is a ~20 cP PUD acceptable (12.8% instead of 16.9% at the same build)? What dry stack does the cartridge need (≈ 1.8 µm gives ~12% with the 10 cP PUD)? What flow can the tip-jet nozzles deliver (15 SCFH assumed)?
- Robustness of the applied point to pump-rate tolerance (±10% on the top withdraw) and to the HA viscosity batch spread (±10–20%): the film build moves with both; scan them so the owner knows how tight the pump and the HA lot need to be.
- The mass balance still leaves ~2 µL unaccounted in `saiccs_ha_heated` (463.6 deposited − 23.9 evaporated − 437.0 dripped − 0.55 film); trace it.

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
