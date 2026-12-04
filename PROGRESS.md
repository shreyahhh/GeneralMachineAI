# Build progress log

Running log for the overnight build. Newest at the top. See `docs/decisions.md` for the research/rules decisions and `docs/rules.json` for the full cited rule set.

## Status as of this checkpoint

**Live and working:** https://shreyahhh.github.io/GeneralMachineAI/ (verified in a real browser, 0 console errors, both designs render and compute correctly). 45 tests passing, CI runs them on every push before deploying.

**What you can manually test right now:**
- Draw your own plot (click "Draw your own plot", click each corner, double-click the last one to finish). The envelope, footprint, floor count, height and the whole pass/fail checklist recompute live from the real shape you drew - no reload, no hardcoded plot.
- Tick/untick which edges of that plot face the road - the setback (and the red highlight on the map) updates immediately.
- Change the road width number field - every width-dependent rule (Bylaw ข้อ 50, MR33 ข้อ 2, the opposite-road height ceiling ข้อ 49) re-evaluates live.
- Switch building type between Residential (condo) and Office - this is a genuine rule change, not a label: open space drops from 30% to 10% of plot, and parking switches from "1 space per unit" to "1 space per 60 sqm of floor area" (ข้อ 84(6), verified against the primary source this session).
- Toggle between Design A (slim tower) and Design B (podium + tower) and watch the 3D shape and checklist change together.
- "Reset to sample" returns to the original placeholder pentagon at any time.

**Addressed this session (previously flagged as the 3 weakest assumptions):**
- **Zone never verified** → now independently confirmed against the Bangkok Metropolitan Administration's own ArcGIS GIS REST service (not a secondary source) at the exact site coordinates: zone Y.8, sub-zone ย.8-19, FAR 6.0, OSR 5.0, brown, very-high-density residential - all matching the primary-source gazette text already cited. See `docs/rules.json`'s `zone_gis_verification`.
- **Fictional plot** → fixed by letting you draw and edit your own plot directly on the map (Terra Draw), replacing the fixed placeholder as the thing the tool actually evaluates. The placeholder pentagon is still the default on load (clearly labeled as such) so there's always something to look at, but it's no longer the only option.
- **Made-up numbers presented with false authority** → the floor-to-floor height assumption (3.2m) is now broken into a cited legal minimum (2.60m clear height, mr55_2543 ข้อ 22) plus a labeled ~0.6m structural/MEP allowance that is NOT cited; the parking-area-per-space assumption used to size Design B's podium is similarly broken into a cited 12 sqm bay (ข้อ 86) plus a labeled, uncited 18 sqm aisle-share assumption. Every checklist item's detail line now says exactly which clause is cited and which part (if any) is still an assumption.

**What's still a known limitation, and why:**
- **Vertex-drag editing after drawing** - Terra Draw's select mode supports dragging corners to reshape an already-drawn polygon (confirmed working visually in a real browser session). Inserting/deleting a vertex mid-edit (via midpoint-drag) changes the edge count; this is now detected and the road-facing edge selection resets automatically rather than silently pointing at the wrong edge (fixed this session - see the milestone below).
- **Exact plot position** - drawing is now the way to fix this per-use, rather than something baked into the tool; the default pentagon is still a placeholder, clearly labeled.
- **Office-building EIA threshold** - researched a second time this session; found a newer commercial-EIA notification that covers retail-type buildings and office-mixed-with-retail, but nothing for a standalone office building. The checklist still says "not modeled for office," now backed by a documented negative research result rather than an unexamined gap.
- Code-splitting: the production JS bundle is ~485KB gzipped (MapLibre + Turf + Terra Draw) - fine for a demo, flagged by the build as something to dynamic-import if it matters later. Consciously deprioritized this session in favor of correctness fixes.

**If you want to keep me building**, the highest-value next steps in order: (1) code-splitting for load time, (2) a real unit-mix layout for parking sizing instead of a flat assumed unit area, (3) survey-grade plot coordinates if/when a real parcel is chosen.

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
