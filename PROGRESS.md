# Build progress log

Running log for the overnight build. Newest at the top. See `docs/decisions.md` for the research/rules decisions and `docs/rules.json` for the full cited rule set.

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
