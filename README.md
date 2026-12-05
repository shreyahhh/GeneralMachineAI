# Bangkok zoning feasibility tool — Krung Thon Buri Road / Soi Krung Thonburi 6, Khlong San

**Live:** [https://generalmachine-thailand.vercel.app/](https://generalmachine-thailand.vercel.app/)

**First time here?** See `docs/USER_GUIDE.md` for a plain-language walkthrough, and `docs/build-log.md` for what's been built and verified.

## What this is

A browser tool that answers "what can I build here?" for a real Bangkok plot: draw a plot, pick which edges face which road, set each road's width, choose a building type - the tool shows the zoning rules that apply, the buildable envelope they produce, and several concept massing designs with pass/fail checklists, all recomputed live. Built for General Machines / Silicon Bricks' Founding Team Engineer assignment, on Bangkok's Y.8 ("brown", high-density residential) zone, sited on Krung Thon Buri Road, Khlong San.

## How it works

1. **`docs/rules.json`** - every applicable rule (FAR plus its optional ข้อ 51-57 bonus system, open space ratio, setbacks, the high-rise/XL road-frontage gate, the opposite-road height formula, parking, EIA triggers, minimum ceiling height) cited to its exact clause in four primary legal texts, with zone Y.8 independently confirmed against the Bangkok Metropolitan Administration's own zoning GIS service. The same live API was also used to spot-check real buildings nearby - it caught one wrong assumption (a candidate turned out to be a different, commercial zone 1.9km away) and independently confirmed a real 43-floor, 195m tower in this exact zone. See `docs/decisions.md`'s "Real-world sanity check" for both, and the rest of it for the full research trail and every judgment call, labeled as such where it isn't a cited figure.
2. **`app/src/rules/engine.ts`** - those rules as pure, unit-tested TypeScript functions, parameterized by building type where the law genuinely differs.
3. **`app/src/geometry/`** - the geometry engine: `envelope.ts` insets a (non-rectangular) plot polygon by a *different* setback on each edge via half-plane intersection; `slopedEnvelope.ts` implements the opposite-road height rule (height <= 2x distance to the far curb) as an exact per-vertex field. Every design renders this as stepped height bands via MapLibre's native `fill-extrusion` layer - a prior continuous-sloped-roof WebGL mesh was retired after repeated shading bugs (see `docs/decisions.md`); its geometry math is still in `slopedEnvelope.ts`, tested, but not wired into rendering.
4. **`app/src/scenario.ts` / `scenarioB.ts` / `scenarioC.ts`** - three massing strategies sharing the same rules/geometry pipeline: Design A (full-footprint tower), Design B (podium + recessed tower), Design C (courtyard/L-block). Each auto-resizes to stay under whichever constraint binds, so each genuinely passes its own checklist on this site rather than hiding a failure - though a known setback-classification gap (see `docs/decisions.md`) means that isn't guaranteed on every plot. Unit size, floor-to-floor height, parking area/space, and net-to-gross factor are editable, clearly-labeled design assumptions, not cited law.
5. **`app/src/App.tsx`** - MapLibre GL + OpenFreeMap render the buildable envelope in 3D on the real site among the real surrounding OpenStreetMap buildings. Terra Draw lets you draw and reshape the plot directly on the map; every input is live, re-running the whole pipeline with no reload.

## Running it

```sh
cd app
npm install
npm test        # rules + geometry + scenario pipeline tests
npm run dev      # local dev server
npm run build    # production build (also runs in CI before every deploy)
```

## Known limitations

See the top of `docs/build-log.md` for the current, up-to-date list - most notably, unit-area-driven parking sizing is an estimate rather than a real unit-mix layout, and the FAR-bonus system's green-building tier is a user-entered percent within the law's documented range rather than a cited tier-to-percent table.
