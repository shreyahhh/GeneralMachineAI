# Bangkok zoning feasibility tool — Krung Thon Buri Road / Soi Krung Thonburi 6, Khlong San

A browser tool that answers "what can I build here?" for a real estate plot in Bangkok: draw a plot on the map, pick which edges face which road (the default plot is a through lot fronting two differently-sized roads), set each road's width, and choose a building type (residential or office) - the tool shows the zoning rules that apply, the buildable envelope they produce (sloped, using whichever road is nearest at each point), and two concept massing designs with a pass/fail checklist, all recomputed live with no reload. Built on real Thai zoning law and building-control regulations, on an actual Bangkok site, in 3D, among the real surrounding buildings.

**Live:** https://shreyahhh.github.io/GeneralMachineAI/

**First time here?** See `docs/USER_GUIDE.md` for a plain-language walkthrough of the map, the inputs, and what the checklist icons mean.

## What this is

Built for General Machines / Silicon Bricks' Founding Team Engineer assignment: a one-zone-done-properly feasibility tool for Bangkok's Y.8 ("brown", high-density residential) zoning, sited on Krung Thon Buri Road, Khlong San.

## How it works

1. **`docs/rules.json`** - every applicable rule (FAR, open space ratio, setbacks, the road-frontage gate for high-rise/XL buildings, the opposite-road height formula, parking, EIA triggers, minimum ceiling height) cited to its exact clause in four primary legal texts: the Bangkok Comprehensive Plan B.E. 2556, the Bangkok Building Control Bylaw B.E. 2544, Ministerial Regulation No. 33 (B.E. 2535), and Ministerial Regulation No. 55 (B.E. 2543). Zone Y.8 is independently confirmed against the Bangkok Metropolitan Administration's own zoning GIS service, queried directly (`zone_gis_verification` in rules.json), not just the gazette text. See `docs/decisions.md` for the full research trail and every judgment call made along the way, including which figures are still assumptions (clearly labeled as such, never presented as cited).
2. **`app/src/rules/engine.ts`** - those rules as pure, unit-tested TypeScript functions, parameterized by building type (residential vs. office) where the law genuinely differs - open space percentage and parking ratio, not just a label.
3. **`app/src/geometry/envelope.ts`** - a geometry engine that insets a (non-rectangular) plot polygon by a *different* setback on each edge, via half-plane intersection - real plots aren't rectangles, and the setback isn't the same on every side (road-facing edges vs. neighbor edges, picked by the user).
4. **`app/src/geometry/slopedEnvelope.ts`** - the opposite-road height rule (Bylaw ข้อ 49) caps height at any point to 2x that point's distance to the far curb - a sloped constraint, not one flat number. Implemented as stepped bands at increasing distance from the road, each capped at what the rule allows at its own near-road edge, rendered as a genuinely stepped 3D volume once a narrow road or tall design actually makes it bind. For a through lot fronting two roads, `slopedHeightBandsMultiRoad()` splits the footprint into per-road "nearest zones" at the geodesic midline between the two roads and applies the rule independently in each - high allowance near the wide main road, stepped down toward the narrow soi.
5. **`app/src/scenario.ts`** / **`scenarioB.ts`** - two massing strategies tying the rules and geometry together: Design A ("full-footprint tower") uses the whole buildable footprint at every floor, netting parking out of its own lower floors; Design B ("podium + recessed tower") is a wider podium (sized for parking) topped by a recessed, narrower tower. Both share one `estimateResidentialUnits()` unit-count function and a `buildRoadModel()` helper so a through lot's two road-setback tiers can't drift apart between the two designs. Both auto-resize (shed floors) to stay under whichever road's sloped-envelope cap binds, so both genuinely pass their own checklist on the default site - if a design could not be made to fit, the tool would report that honestly rather than hiding it. The EIA line is rendered as an informational filing notice, not a pass/fail gate, since it isn't one. Four non-cited design assumptions (unit size, floor-to-floor height, parking area per space, net-to-gross factor) are editable inputs, each clearly labeled "assumption" alongside whichever cited legal minimum applies.
6. **`app/src/App.tsx`** - MapLibre GL + OpenFreeMap (free, no API key, no usage cap) render the buildable envelope in 3D on the real site, among the real surrounding OpenStreetMap buildings, with a ground-level dashed footprint outline as an unambiguous reference (a tall extrusion's roof can look offset from its own footprint purely from camera perspective at a steep pitch - the outline rules that out). Terra Draw lets you draw and reshape the plot polygon directly on the map; which edges face the main road vs. the soi, each road's width, building type, and the four assumptions above are all live inputs - every change re-runs the whole pipeline with no reload. A "Narrow soi (6m)" preset snaps the soi width down with one click so the stepped envelope is immediately visible.

## Running it

```sh
cd app
npm install
npm test        # rules + geometry + scenario pipeline tests
npm run dev      # local dev server
npm run build    # production build (also runs in CI before every deploy)
```

## Known limitations

See the top of `PROGRESS.md` for the current list - most notably, unit-area-driven parking sizing is an estimate rather than a real unit-mix layout, and the sloped opposite-road height envelope is a stepped (conservative) approximation rather than a continuous surface.
