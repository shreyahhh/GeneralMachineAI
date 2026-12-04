# Bangkok zoning feasibility tool — Krung Thon Buri Road, Khlong San

A browser tool that answers "what can I build here?" for a real estate plot in Bangkok: given a plot and a building type (condo), it shows the zoning rules that apply, the buildable envelope they produce, and at least two concept massing designs with a pass/fail checklist - built on real Thai zoning law and building-control regulations, on an actual Bangkok site, in 3D, among the real surrounding buildings.

**Live:** https://shreyahhh.github.io/GeneralMachineAI/

## What this is

Built for General Machines / Silicon Bricks' Founding Team Engineer assignment: a one-zone-done-properly feasibility tool for Bangkok's Y.8 ("brown", high-density residential) zoning, sited on Krung Thon Buri Road, Khlong San.

## How it works

1. **`docs/rules.json`** - every applicable rule (FAR, open space ratio, setbacks, the road-frontage gate for high-rise/XL buildings, the opposite-road height formula, parking, EIA triggers) cited to its exact clause in three primary legal texts: the Bangkok Comprehensive Plan B.E. 2556, the Bangkok Building Control Bylaw B.E. 2544, and Ministerial Regulation No. 33 (B.E. 2535). See `docs/decisions.md` for the research trail and every judgment call made along the way.
2. **`app/src/rules/engine.ts`** - those rules as pure, unit-tested TypeScript functions.
3. **`app/src/geometry/envelope.ts`** - a geometry engine that insets a (non-rectangular) plot polygon by a *different* setback on each edge, via half-plane intersection - real plots aren't rectangles, and the setback isn't the same on every side (6m facing the road, 3m facing neighbors, for example).
4. **`app/src/scenario.ts`** / **`scenarioB.ts`** - two massing strategies tying the rules and geometry together: Design A is a single slim tower (sized to leave the required open space); Design B is a wider podium (sized for parking) topped by a slimmer tower, which nets parking floor area out of the FAR budget. They don't always agree - on this plot, Design B actually fails its open-space check by 3 sqm, which the tool reports honestly rather than hiding.
5. **`app/src/App.tsx`** - MapLibre GL + OpenFreeMap (free, no API key, no usage cap) render the buildable envelope in 3D on the real site, among the real surrounding OpenStreetMap buildings.

## Running it

```sh
cd app
npm install
npm test        # rules + geometry + scenario pipeline tests
npm run dev      # local dev server
npm run build    # production build (also runs in CI before every deploy)
```

## Known limitations

See the top of `PROGRESS.md` for the current list - most notably, the plot is a placeholder shape (not yet a user-drawn polygon), and unit-area-driven parking sizing is an estimate rather than a real unit-mix layout.
