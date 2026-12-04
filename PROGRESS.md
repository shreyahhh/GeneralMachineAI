# Build progress log

Running log for the overnight build. Newest at the top. See `docs/decisions.md` for the research/rules decisions and `docs/rules.json` for the full cited rule set.

## Milestone: user guide added, parking-numbers consistency bug found and fixed, 73 tests passing

- **`docs/USER_GUIDE.md`**: a short, plain-language walkthrough for a first-time visitor - what the tool is, what every panel control does, how to read the checklist's ✓/✗/ℹ icons, and a short glossary (FAR, setback, OSR, ROW, high-rise/XL, EIA). Linked from the top of `README.md`.
- **Real bug found and fixed in both designs**: the parking checklist's "required" figure didn't match the "estimated units" figure next to it - both were computed from a stale mid-loop floor-area estimate rather than the final, displayed one (Design A showed "93 required for ~108 estimated units"; Design B showed "106 required" against what was really only 55 units once the ข้อ 49 height cap had shrunk the tower). Fixed by re-deriving `requiredSpaces` from the final realized floor area in both `scenario.ts` and `scenarioB.ts`. Neither design's pass/fail outcome changed - both already passed, and still do, now against the accurate number. See `docs/decisions.md` for the full before/after figures.

## Status as of this checkpoint

**Live and working:** https://shreyahhh.github.io/GeneralMachineAI/ (verified in a real browser, 0 console errors, both designs render and compute correctly, re-verified against the live deployed site - not just local builds). 73 tests passing, CI runs them on every push before deploying.

**Default site changed**: the default plot is now a **through lot** between Krung Thon Buri Road (north edge, 77.7m, the user's own satellite measurement) and Soi Krung Thonburi 6 (south edge, 10m provisional - not yet verified, see `docs/decisions.md`). Each road edge gets its own Bylaw ข้อ 50 setback tier, and the ข้อ 49 opposite-road height envelope uses whichever road is nearest at each point - high allowance near the main road, stepped down toward the narrow soi. A **"Narrow soi (6m)"** one-click preset snaps the soi width to 6m so the stepped envelope is immediately visible without typing a number.

**What you can manually test right now:**
- Draw your own plot (click "Draw your own plot", click each corner, double-click the last one to finish). The envelope, footprint, floor count, height and the whole pass/fail checklist recompute live from the real shape you drew - no reload, no hardcoded plot.
- Tick/untick which edges of that plot face the main road vs. the soi (two separate checkbox columns) - each road's own setback tier and the red/orange edge highlight on the map update immediately.
- Change either road width number field independently - every width-dependent rule (Bylaw ข้อ 50, MR33 ข้อ 2, the sloped opposite-road height envelope ข้อ 49) re-evaluates live, per road.
- Click "Narrow soi (6m)" to see the stepped envelope - high near the main road, low near the soi - instantly.
- Switch building type between Residential (condo) and Office - open space drops from 30% to 10% of plot, and parking switches from "1 space per unit" to "1 space per 60 sqm of floor area."
- Edit four assumptions directly in the UI - unit size, floor-to-floor height, parking area per space, net-to-gross factor - each labeled "assumption," each with its cited legal reference shown alongside where one exists (e.g. the floor-to-floor minimum).
- Toggle between **Design A - full-footprint tower** and **Design B - podium + recessed tower** and watch the 3D shape and checklist change together - including a visibly STEPPED/sloped silhouette (not a flat box), since the through-lot default now exercises the two-road envelope by construction. Both designs auto-resize (shed floors) to stay under whichever road's cap binds, so both always clear every checklist line on the default site.
- "Reset to default" returns to the through-lot default plot at any time.

**Addressed this session (unit-count unification, EIA-as-notice, fire-lane check, footprint-offset investigation, new through-lot default site):**
- **Unit count, unified**: both designs previously computed `floor(netFloorArea / unitAreaSqm)` independently inline - identical today but able to silently drift. Now one shared `estimateResidentialUnits()` in `rules/engine.ts`, called by both.
- **EIA reclassified as a notice, not pass/fail**: it's a filing-requirement flag, not a gate the building clears or fails. `ChecklistItem` got a `kind: 'check' | 'notice'` field; the UI renders a distinct ℹ icon; "every item passes" tests now skip notice items.
- **MR33 ข้อ 3 fire-truck access, now its own explicit checklist line** in both designs (`fireTruckAccessSatisfied()`), rather than only being implicitly satisfied by the 6m setback fix.
- **Footprint-offset, investigated and not a data bug**: verified geometrically (extracted live-drawn GeoJSON from the browser, confirmed 0 sqm outside the plot and uniform inset on every side) that the computed footprint is correct. The perceived "offset" is a 3D-perspective artifact of viewing a tall extrusion at a steep camera pitch. Mitigated with a flat, dashed ground-level footprint-outline layer that always sits exactly under the extrusion's true base.
- **New through-lot default site**: north edge on Krung Thon Buri Road (77.7m), south edge on Soi Krung Thonburi 6 (10m provisional), with a multi-road sloped envelope (`slopedHeightBandsMultiRoad()`) and self-capping height logic (shed floors to fit under whichever road's cap binds) in both designs. See `docs/decisions.md` for the full writeup, including the 77.7m-vs-80m ข้อ 49 exception note.
- **Designs renamed to match what's visibly on screen**: "Design A - slim tower" → "Design A - full-footprint tower" (its footprint is ~55% of the plot, not slim). Design B's name already matched its form.

**Addressed in the prior pass (the 3 weakest assumptions, plus a user review pass after manual testing):**
- **Zone never verified** → confirmed against the Bangkok Metropolitan Administration's own ArcGIS GIS REST service at the exact site coordinates.
- **Fictional plot** → draw/edit your own plot directly on the map (Terra Draw).
- **Floor-to-floor double-counting, corrected** → MR55/2543 ข้อ 22 already measures floor-to-floor (not clear-height-only), so the earlier "2.6 cited + 0.6 assumed" decomposition was wrong. Now: 2.60m (residential) / 3.00m (office) cited as complete legal minimums, shown as reference text; the tool's own 3.2m default is a single editable design assumption, not a formula built from the cited number.
- **6m high-rise setback bug, found and fixed** → MR33 ข้อ 4 applies its 6m floor to EVERY outer edge once high-rise/XL, not just road-facing ones. An earlier draft only applied it via the road-setback path. Fixed with `effectiveNeighborSetback()`. This genuinely changes the default site's numbers (footprint 1554→1298 sqm, floors 8→10, height 25.6→32.0m) - the new numbers are the legally correct ones.
- **Sloped ข้อ 49 envelope, implemented** → height-vs-opposite-road is a sloped constraint, not one flat number. Implemented as stepped bands (`geometry/slopedEnvelope.ts`), rendered as a genuinely stepped 3D volume once the constraint actually binds (verified live: narrow road + tall floor-to-floor produces a visible 4-band ziggurat and a correctly failing checklist item).
- **Four assumptions made editable**, each labeled "assumption": unit size, floor-to-floor height, parking area per space, and a new net-to-gross factor (not modeled before at all) - applied only to the unit-count estimate, never to the legally-defined gross floor areas.
- **Design A nets parking into FAR** (genuine pass/fail, not a hardcoded pass) and **Design B's open-space check passes** (podium sized correctly) - both confirmed still true after this pass's changes.

**What's still a known limitation, and why:**
- **Bug list "a-h" the user referenced was not available in this session's context** (likely dropped by an earlier context compaction) - asked the user to resend it. Proceeded with the four named examples from their message as the actionable subset; some or all of a-h may already be covered above, but this hasn't been confirmed against the actual list yet.
- **Office-building EIA threshold** - researched twice now; found a related-but-non-matching commercial-EIA notification, declined to misapply it. The checklist says "not modeled for office," backed by a documented negative result.
- **Sloped-envelope approximation** - the stepped-band method is a reasonable, tested approximation (bands are always 100% safe/conservative), not a continuous sloped surface; fine for a v1 massing tool, flagged as a method, not hidden.
- Code-splitting: the production JS bundle is ~485KB gzipped (MapLibre + Turf + Terra Draw) - fine for a demo, flagged by the build as something to dynamic-import if it matters later. Consciously deprioritized this session in favor of correctness fixes.

**If you want to keep me building**, the highest-value next steps in order: (1) get the actual "a-h" bug list and confirm each one against current behavior, (2) code-splitting for load time, (3) a real unit-mix layout for parking sizing instead of a flat assumed unit area, (4) survey-grade plot coordinates if/when a real parcel is chosen.

## Milestone: shared unit-count function, EIA-as-notice, fire-lane check, through-lot default site, 73 tests passing

Triggered by a further round of direct feedback: unit count computed differently in Design A/B; EIA "required" marked pass incorrectly (it's a notice, not a gate); confirm MR33 ข้อ 3 fire lane is checked, not just the 6m setback; verify the envelope footprint matches a freshly drawn plot with no offset; move the default site to a new through-lot location using a fresh 77.7m satellite measurement, with Soi Krung Thonburi 6 as the second road.

- **Shared unit-count function**: extracted `estimateResidentialUnits(grossFloorAreaSqm, netToGrossFactor, unitAreaSqm)` into `rules/engine.ts`; both `scenario.ts` and `scenarioB.ts` call it instead of each computing it inline.
- **EIA is now a notice, not pass/fail**: added `kind?: 'check' | 'notice'` to `ChecklistItem`. Previously hardcoded `pass: true`, which misrepresented a filing requirement as a cleared legal gate.
- **MR33 ข้อ 3 fire-truck access, explicit checklist line**: `fireTruckAccessSatisfied(setbacksByEdge, isHighRiseOrXl)` requires every edge ≥6m once high-rise/XL; added as its own cited line in both designs.
- **Footprint-offset, investigated, not a bug**: pulled the live-drawn GeoJSON straight from the map's own TerraDraw source via a temporary debug hook, confirmed geometrically (new tests in `scenarioGeneralization.test.ts`) the footprint sits fully inside the drawn plot and insets uniformly on every side. The visible "offset" people see is a 3D-perspective effect of a tall extrusion at a steep camera pitch, not a coordinate bug. Added a ground-level dashed footprint-outline layer as an unambiguous visual reference.
- **New default site, a through lot**: `data/throughLotPlot.ts` - north edge fronts Krung Thon Buri Road (77.7m, user's own satellite property-line measurement, logged against the ข้อ 49 80m exception threshold in `docs/decisions.md`), south edge fronts Soi Krung Thonburi 6 (10m, provisional - OSM lookup attempted, not confirmed in time). `ScenarioInput` extended with optional `secondaryRoadFacingEdgeIndices`/`secondaryRoadRowWidthM`; `buildRoadModel()` builds the shared per-edge setback array and road-group list so both designs use the identical two-road logic.
- **Multi-road sloped envelope** (`slopedHeightBandsMultiRoad()`, `geometry/slopedEnvelope.ts`): splits the footprint into per-road "nearest zones" at the geodesic midline between the two roads, then reuses the existing single-road sloped-band logic inside each zone - high allowance near the main road, tight/stepped near the soi.
- **Self-capping height**: both designs now shed floors (podium first, then tower for Design B) if their FAR-driven height would exceed whichever road's envelope binds, so both designs genuinely pass every checklist line on the new default site rather than reporting a violation.
- **"Narrow soi (6m)" preset button**: one click sets the soi width to 6m so the stepped envelope is immediately visible.
- **Design renamed**: "Design A - slim tower" → "Design A - full-footprint tower" (~55% site coverage on this plot - not slim).
- Verified live in a real browser against a rebuilt production bundle: through-lot default renders correctly (main road in red, soi in orange, 3D envelope stepped toward the soi, ground-truth footprint outline visible), 0 console errors. `tsc -b` clean, all 73 tests passing.

## Milestone: correction pass - floor-to-floor fix, 6m high-rise setback bug, sloped ข้อ49 envelope, 4 editable assumptions, 57 tests passing

Triggered by the user's own review after testing the live site: a sourcing correction (floor-to-floor double-counting), a request to make four assumptions editable, and a request for a status line on plot-drawing/road-edge/road-width (re-verified live on the deployed site) plus four named bugs (Design B pass, Design A parking, 6m high-rise setback, sloped ข้อ49 envelope).

- **Floor-to-floor double-counting, corrected**: MR55/2543 ข้อ 22 is already measured floor-to-floor (its own closing line says so), so the earlier "2.6m cited + 0.6m assumed" breakdown double-counted. Also pulled the office minimum (3.00m) from the same clause/table, since office is now a building type. Both legal minimums are cited standalone figures now (`constants.ts`'s `MIN_ROOM_HEIGHT`), shown as reference text, not folded into the tool's own editable 3.2m default.
- **Real bug found and fixed: MR33 ข้อ 4's 6m high-rise setback only applied to road-facing edges.** The clause covers every property line or public road, not just roads. Added `effectiveNeighborSetback()` (engine.ts) applying the same 6m floor to neighbor edges once high-rise/XL. This changes the default site's computed numbers (footprint 1554→1298 sqm, floors 8→10, height 25.6→32.0m) - confirmed via a new test that every neighbor edge's setback is >=6m once high-rise/XL.
- **Sloped ข้อ49 envelope implemented** (`geometry/slopedEnvelope.ts`, 4 new tests): height-vs-opposite-road is a slope, not a flat number - the old single `maxAllowedHeightM` was only ever correct for the worst (nearest-road) point. Implemented as a stepped-band approximation: slice the footprint at increasing distance from the road-facing edges, cap each band at what the rule allows at its own near-road edge. Wired into both designs (Design B applies it to podium and tower independently, conservatively). Verified live: narrowing the road to 10m and setting floor-to-floor to 10m (via the new editable input) produces a genuinely stepped 4-band 3D envelope and a correctly FAILING height checklist item - on the real 73m-road site it stays a single flat band since the constraint never binds there.
- **Four assumptions made editable in the UI**, each labeled "assumption": unit size, floor-to-floor height, parking area per space, and a brand-new net-to-gross factor (not modeled before - unit counts were derived straight from gross floor area). Net-to-gross applies only to the unit-count estimate, never to the legally-defined gross floor-area figures FAR/parking ratios are measured against (locked in by a dedicated test).
- Re-verified plot drawing, road-edge selection, and road-width editing directly against the LIVE deployed GitHub Pages site (not just a local build), with simulated mouse jitter between clicks - all three confirmed working, 0 console errors.
- **The user's "bugs a-h" list was not present in this session's context** (likely lost to an earlier compaction) - flagged honestly and asked for a resend, rather than guessing at the other items.

## Milestone: Design A parity with Design B, edge-tracking hardening, closed out the office EIA research gap, 45 tests passing

- **Design A nets parking out of FAR now too**: previously only Design B modeled where parking physically goes (a dedicated podium); Design A's checklist marked its parking line "pass" unconditionally without checking capacity. Fixed using the same two-pass convergence Design B already used, just applied to the bottom floors of Design A's single slim footprint instead of a separate wider podium. Both designs now report a genuinely computed parking pass/fail.
- **Edge-index tracking hardened**: dragging a Terra Draw midpoint to insert a vertex (or deleting one) after finishing a draw changes the polygon's edge count - previously this could silently leave the road-facing edge selection pointing at the wrong physical edge. Now detected (compare edge count before/after each `change` event) and the selection resets to a safe default instead.
- **Office EIA threshold, researched again**: found a newer MONRE commercial-EIA notification (department stores/malls/home-improvement retail, and office mixed with one of those) but confirmed it does not cover a standalone office building. The "not modeled for office" checklist message is now backed by a documented negative result, not an unexamined gap.
- Verified in a live (rebuilt, re-served) browser session: Design A now shows "Floors: 8 (2 parking)" and a computed "Parking: 103 spaces provided across 2 floors vs 95 required" line, 0 console errors.

## Milestone: live interactivity (draw/edit plot, road edges, road width, building type) + GIS zone verification + 3 researched assumptions, 45 tests passing

- **Zone verification**: queried the BMA's own ArcGIS REST GIS service directly (`cpudgiapp.bangkok.go.th`, the live backend behind the City Planning Department's public zoning portal - the portal's web UI was blocked to automated browsers earlier in the session, but its underlying API was not) at the site's exact coordinates. Response independently confirms zone Y.8, FAR 6.0, OSR 5.0, brown, very-high-density residential - matching every figure already cited from the primary-source gazette text. Logged in `docs/rules.json`.
- **Ceiling-height research**: read Ministerial Regulation No. 55 (B.E. 2543) ข้อ 22 via the Read tool's visual PDF rendering (same pdftotext-Thai-glyph-failure workaround used all session) and confirmed the residential minimum clear floor-to-floor height is 2.60m. `FLOOR_TO_FLOOR_M` in `constants.ts` is now `2.6 (cited) + 0.6 (labeled structural/MEP assumption)` instead of one opaque unsourced `3.2`.
- **Office parking research**: confirmed ข้อ 83(6)/84(6) (office parking is area-based - 1 space per 60 sqm - and triggers at 300 sqm, unlike the condo per-unit rule) against the primary Bylaw 2544 text, on the same page as the already-cited ข้อ 86/88.
- **Building type is now a real input, not a label**: `ScenarioInput.buildingType: 'residential' | 'office'` threads through both designs - open space drops to 10% of plot for office (ข้อ 52(2)/MR33 ข้อ 6(2)), parking switches to the area-based office ratio, and EIA is explicitly flagged as "not modeled for office" rather than misapplying the residential threshold.
- **Terra Draw integration** (`App.tsx`): draw a polygon on the map, edit its vertices afterward, pick which edges face the road from a generated list (with live length in meters), edit the road ROW width in a number field - every change re-runs `evaluateScenario`/`evaluatePodiumTowerScenario` and re-renders the 3D envelope with no reload.
- **Real bug caught by browser testing, not assumed away**: clicking "Redraw plot" after a first draw threw a console error ("no feature with id ... can not delete") - a race between my own `removeFeatures(ids)` call and Terra Draw's select-mode's own internal helper-point cleanup when switching modes. Fixed by using `draw.clear()` (the library's dedicated bulk-clear, which doesn't go through the same per-id removal path) instead of manually tracking and removing ids. Verified fixed by re-running the full draw → redraw → reset cycle in a live browser with 0 console errors afterward.
- Verified end-to-end in a real (production-build) browser session, not just unit tests: drew a plot, watched the 3D envelope and every checklist number update live, toggled building type and watched the open-space/parking numbers genuinely change, redrew a second plot, reset to the sample - 0 console errors throughout.

## Milestone: Design B (podium + tower), 39 tests passing, live with a toggle

- `src/scenarioB.ts`: a second massing strategy - a wider podium (sized for parking, full setback footprint) topped by a slimmer residential tower (60% of the podium footprint). Nets parking floor area out of the FAR budget before sizing the residential portion, partially addressing the parking/FAR interaction flagged as a known limitation below.
- Real, honest result for this plot: Design B's bigger podium footprint makes it **fail** the open-space check by 3 sqm (682 vs 685 sqm required) - a genuine near-miss, not a hardcoded pass. Design A (slimmer, more floors) still passes. This is the actual tradeoff a real massing study should surface, and it's computed, not asserted.
- `App.tsx` now has a Design A / Design B toggle that swaps the extruded 3D volume (single box vs. stacked podium+tower) and the checklist together.
- Verified visually via the built app: podium/tower step is visible in 3D, checklist numbers match the computed values, 0 console errors.

## Milestone: UI: map + 3D envelope + checklist, live and verified

- `App.tsx`: MapLibre + OpenFreeMap "liberty" style, centered on the Krung Thon Buri site, pitched for a 3D view. Plot outline rendered, buildable envelope extruded via `fill-extrusion`, real OSM buildings visible around the site (confirmed in a live screenshot - the envelope sits among actual extruded neighboring buildings, not an empty grid).
- Fixed a real production bug: MapLibre v6's worker module gets inlined by Vite's bundler by default, which breaks `new Worker(...)` at runtime (console showed "Worker failed to load" with 2 errors). Fixed by copying `maplibre-gl-worker.mjs` into `public/` and calling `maplibregl.setWorkerUrl()` explicitly, respecting the GitHub Pages base path via `import.meta.env.BASE_URL`. Verified 0 console errors after the fix, both locally and on the deployed GitHub Pages URL.
- **Live at https://shreyahhh.github.io/GeneralMachineAI/** (confirmed working via a real browser check against the deployed URL, not just localhost).

Wiring `scenario.ts` into a MapLibre view (OpenFreeMap basemap, plot outline, extruded footprint, side-panel checklist).

## Known limitation found while building — not yet fixed

**Parking floor area isn't netted out of the FAR budget yet.** The scenario pipeline currently treats the full FAR-driven floor area (e.g. 12,434 sqm) as residential, then separately computes ~191 required parking spaces for the resulting unit count. But per `docs/rules.json`'s floor-area-for-FAR finding, parking/basement floor area has no exemption and counts toward the same FAR total — so a real design would need to carve real floor area for ~191 parking bays (roughly 25-35 sqm each including drive aisles, i.e. several thousand sqm) out of that same 13,710 sqm budget, leaving noticeably less for actual residential units than the current numbers show. This is flagged, not silently fixed, because modeling it properly (dedicated podium/basement levels with their own footprint and floor count) is a real scope decision, not a one-line patch. Good "what's still wrong" item for the one-pager.

## Milestone: scenario pipeline (rules + geometry tied together), 33 tests passing

- `src/scenario.ts`: ties the rules engine and geometry engine together for the Krung Thon Buri sample plot - computes FAR, applies per-edge setbacks (6m on the two road-facing edges, 3m on the three neighbor edges), derives a footprint, and genuinely iterates: the first-pass setback-only footprint was too big to leave the required open space, so it shrinks further and makes up the floor-area target with more floors instead (using the ~150m of height headroom this site has). This was caught by a failing test, not assumed away.
- Sample numbers for this plot (~2285 sqm pentagon): footprint ~1554 sqm, 8 floors, 25.6m tall, 12,434 sqm total floor area, well under the 158.7m opposite-road height ceiling, open space 730.7 / 685.5 sqm required - passes.
- `src/scenario.test.ts`: 9 tests asserting the whole pipeline's outputs are sane (not frontage-capped, correctly classified XL, footprint smaller than plot, height clears 15m assumption used internally, height stays far under the opposite-road ceiling, open space passes).

## Milestone: geometry engine, 24 tests passing

- `src/geometry/envelope.ts`: per-edge variable polygon inset via half-plane intersection (handles non-rectangular plots with a different setback on each edge, not just a uniform shrink) - this is a known-limitation v1 method (not a full straight-skeleton), documented in the file; `shrinkToArea` for the footprint-vs-open-space tradeoff above.
- `src/geometry/envelope.test.ts`: 7 tests built on geodesically-accurate test squares (built with turf's distance+bearing translation so real-world meters are exact regardless of latitude).

## Milestone: rules engine, 16 tests passing

- `src/rules/constants.ts` + `src/rules/engine.ts`: every numeric rule from `docs/rules.json` as pure, typed functions - FAR/MR33 frontage gate, the three parallel open-space checks, both setback systems (ordinary + high-rise-specific), the opposite-road height formula, parking, EIA trigger.
- Caught and fixed one real bug during testing: Bylaw ข้อ 54's opening-setback clause reads as floor-OR-height conditions that are actually contradictory if treated as independent (a literal AND/OR reading breaks down); resolved by using height alone as the authoritative determinant, documented inline in `constants.ts`.

## Milestone: scaffold + CI/deploy

- Vite + React + TypeScript app in `app/`, MapLibre GL + Turf.js + Vitest installed.
- GitHub Actions workflow (`.github/workflows/deploy.yml`): runs tests, then builds and deploys to GitHub Pages on every push to `main`. Live at **https://shreyahhh.github.io/GeneralMachineAI/** once the first deploy completes.
- Pushed to https://github.com/shreyahhh/GeneralMachineAI
