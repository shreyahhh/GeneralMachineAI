# Decisions log

Format: decision — one-line reason, newest topics roughly last. Trimmed to the decisions that actually shaped the tool; routine verification passes (test counts, "0 console errors," etc.) are omitted — they're true throughout, see the test suite itself.

## Zone and legal research

- Zone: **Y.8** (ย.8, brown) over Y.9/Y.10 — lowest-FAR brown tier (6:1) and the only one with no mass-transit-proximity precondition.
- FAR = **6:1**, OSR ≥5% — sourced from the primary Royal Gazette text (Vol. 130, Part 41 Kor, 16 May 2013), not a secondary paraphrase.
- OSR's 5% is of **total floor area**, not plot area — easy to misread as "5% of the plot," which understates the true requirement once FAR is near its cap.
- No height cap or generic setback in the zoning law itself for Y.8 (unlike Y.1-Y.7) — height/setback come from the separate Building Control Act framework (MR33, Bylaw 2544) instead.
- Road and boundary setbacks are in **BMA Bylaw 2544** ข้อ 50/52/54/55 — corrected an earlier misattribution to MR33.
- High-rise trigger is **height ≥23m only**, no storey count — corrected an earlier conflation with Bylaw ข้อ 50's unrelated ">2 storeys" ordinary-setback trigger.
- Height-by-opposite-road rule: Bylaw **ข้อ 49** — height at any point ≤2x the distance to the far curb of the nearest road, with an exception on roads ≥80m wide.
- MR33 **ข้อ 2**: high-rise/XL buildings ≤30,000sqm need ≥12m frontage on a ≥10m road; >30,000sqm need ≥18m. **ข้อ 3**: 6m fire-truck lane. **ข้อ 4**: 6m setback from every edge. **ข้อ 5**: FAR≤10:1 ceiling (not binding on this Y.8 site). **ข้อ 6**: 30%/10% open space once high-rise/XL.
- Floor area for FAR (MR33 ข้อ 1, amended by MR 50/2540) includes balconies, excludes roof deck/open-air stairs — no exemption found for basement/parking floor area, so it counts toward FAR by default.
- EIA trigger: condo ≥80 units or ≥4,000sqm floor area (ประกาศ ทส. 2561) — a filing-requirement flag, not a geometry constraint.
- FAR bonus system (ข้อ 51-57): optional, stacking, capped at +20% total (affordable housing, public space, transit parking, water retention, green building) — implemented as opt-in, off by default.
- Condo parking: Bylaw ข้อ 83(3)/84(3), 1 space per unit ≥60sqm — only this count is modeled (see Known gaps).
- Flood retention (ข้อ 42) is mandatory only on ล.5-zoned land, not generally for Y.8 — corrected an earlier overstatement.
- Aviation height limits (CAAT) confirmed non-binding this far from Don Mueang/Suvarnabhumi.
- Didn't open other candidates' public repos for this same assignment — the brief requires the work to be the candidate's own.

## Site

- Site: **Krung Thon Buri Road, Khlong San.** Zone confirmed directly against BMA's own ArcGIS REST API (the live backend behind their blocked web portal) at the site's coordinates — independently re-verifiable, not a secondary paraphrase.
- **Road width used everywhere in the code: 77.7m**, satellite-measured property-line-to-property-line at the site's actual location (near Soi Krung Thonburi 6). An earlier 73.37m reading, taken at a different point along the same road before the default plot moved here, is superseded and kept only as a historical note in `rules.json` — it is not a live inconsistency, just an old measurement that should have been cleaned up sooner.
- Treating the full road corridor (both carriageways + the canal between them) as one road's legal width is a defensible judgment call under Bylaw ข้อ 5(4)'s definition of เขตทาง, and doesn't change any rule outcome either way.
- Soi width: **4m**, field-measured on Google Maps (replaced an earlier 10m placeholder).
- Default plot is a through lot: north edge on the main road, south edge on the soi — lets the demo show both a wide-road case (FAR-bound) and a narrow-road case (height/tower-gate-bound) on one real site.
- Default plot is traced from a satellite screenshot, not a surveyed parcel — disclosed in the UI, not hidden.

## Stack

- MapLibre GL JS + OpenFreeMap tiles — free, no key, no cap, no billing risk for a public demo.
- Rejected Google Photorealistic 3D Tiles and Cesium OSM Buildings — both carry billing or evaluation-only terms unsuitable for an unauthenticated public demo.
- Terra Draw for plot and courtyard drawing/editing, on one shared instance (one thing editable at a time).
- Esri World Imagery for the free satellite layer toggle.

## Engine design

- Floor-to-floor: legal minimum (2.60m residential / 3.00m office, MR55 ข้อ 22) shown as reference text; the tool's own 3.2m default is a separate, editable assumption — not a decomposition of the legal figure (corrected an earlier double-counted "+0.6m slab allowance").
- Net-to-gross factor (0.8 default) applies only to the unit-count estimate, never to the legally-defined gross floor area FAR is measured against.
- Parking area/space (30sqm) is a cited 12sqm bay (ข้อ 86) + an explicitly-uncited 18sqm aisle share — no Thai clause found for total gross parking area including circulation.
- EIA renders as an info notice, not pass/fail — it's a filing requirement, not a design limit.
- Three open-space checks run in parallel (zoning 5% of floor area, Bylaw 30%/10% of plot, MR33 30%/10% of plot once high-rise) — the strictest wins.
- Unit-count logic and 4 other rule-checks (setbacks shown, MR33 frontage gate, high-rise classification, ceiling height) are each one shared function used by all three designs, not copy-pasted, so they can't silently drift apart.
- Three designs share one rules engine: A (full-footprint tower), B (podium + recessed tower), C (courtyard/L-block, an oriented rectangle/circle/3-6-gon void, user-draggable, falls back to solid on a too-small plot).
- Fire-truck access (MR33 ข้อ 3) checked as its own explicit line, not assumed from the setback numbers alone.
- Sloped ข้อ 49 height is a stepped-band approximation (not a continuous mesh) — numerically identical at the binding point, visually stepped once a narrower road makes the constraint bind.

## Known gaps — disclosed in the tool, not fixed

- Condo parking has no modeled alternative for units under 60sqm — the per-unit rule requires literally 0 spaces there; no floor-area-based alternative clause was found in the time available. Flagged directly in the checklist when it applies.
- Setback sizing uses a floor-area-based proxy for high-rise/XL status, decided before the design's real height is known. **Confirmed live to actually trigger on the default site**: its zoning entitlement (13,680sqm) clears the 10,000sqm XL threshold, so every setback is floored to the high-rise 6m minimum even though the realized 19.2m design isn't actually high-rise — makes the default site quietly more conservative than the law requires, not unsafe, but worth knowing precisely.
- MR33 ข้อ 2's "continuous to a second qualifying road" requirement and ข้อ 51's corner-lot splay rule are not implemented.
- The setback-inset algorithm (half-plane intersection, `insetPolygonVariable`) is correct for convex/mildly-non-convex plots only; a plot with a deep reflex corner (e.g. an L-shape) can produce a badly under-sized footprint — documented in the code's own comment. The 200-case fuzz test only asserts no crash, not that the area is correct, so this isn't caught automatically. Fixing it means replacing the method with a straight-skeleton approach — not attempted; the demo site is a simple quadrilateral.
- Office-building EIA threshold: searched twice, no standalone citable trigger found — correctly flagged as "not modeled" rather than misapplied from the residential or a retail-mixed-use threshold.

## Real bugs found and fixed along the way

- Design B's open-space check was frozen regardless of building type — fixed to recompute from the design's own realized floor area.
- A stray leftover Vite-template stylesheet made the page title unreadable (near-black on near-black) — removed the dead file.
- A Terra Draw layer-ordering bug hid road-edge colors on a freshly redrawn plot — fixed with `renderBelowLayerId`.
- `isStyleLoaded()` returning false intermittently caused map updates to be silently dropped forever (a one-time `'load'` listener that never refires) — removed the faulty gate; this had been masking as general "sometimes the map doesn't update" flakiness.
- Whole-plot drag initially "verified" via a direct API call, not a real mouse gesture — re-verified with actual `page.mouse` input, found a real bug (imprecise clicks near a vertex reshaped instead of moved it), fixed via `pointerDistance: 12`.
- A concave/star-shaped plot could crash `slopedHeightBandsMultiRoad` (edge-index mismatch between a plot and its inset footprint) — found by a 200-case fuzz test, fixed with an in-range index filter.
- Added an error boundary, plot/courtyard shape validation (rejects self-intersecting/degenerate shapes with a reason), and numeric input guards (rejects non-finite/zero/negative values) as a dedicated hardening pass.
- Two floor-count degeneracy bugs (a design could silently collapse to 0 floors and show an empty building "passing" every check) — fixed by flooring at 1 floor instead of 0, in two independent places.
- A parking-floor sizing loop could oscillate instead of converge for unusual assumption values — replaced with a direct, well-posed scan (`solveParkingFloors`).
- 3D massing was invisible for Designs A/B on first load — two stacked bugs (wrong projection matrix in a custom shader; a map-sync effect that ran before the map's sources existed).
- Custom WebGL shader had a visible wall crease (non-planar quad with per-vertex color), then a premultiplied-alpha bug washing out colors, then a zoom-dependent color shift from translucency — after three rounds of narrow fixes, retired the custom shader entirely in favor of MapLibre's native fill-extrusion (which already does correct per-face lighting).
- Dragging the courtyard exposed a spurious Terra Draw reselect event that incorrectly flagged the *plot* as edited — fixed by comparing rounded coordinates before marking anything as user-edited.
- A FAR-bonus checkbox crashed immediately on first tick (`NaN` from an unset numeric field) — fixed by defaulting every bonus field to 0 at the one place it's read, not guessing a value in the UI.

## External code review (checked against the code, not assumed)

- **Fixed** — narrow-road setback used the wrong reference line: Bylaw ข้อ 50(1)'s 6m is measured from the road **centerline**, but the geometry applied it from the plot boundary, overstating the setback on any road under 10m (this site's own 4m soi got 6m instead of 4m). Converted centerline tiers to a from-boundary distance.
- **Fixed** — MR33 ข้อ 2's ≥12m frontage-length rule was defined in `constants.ts` and never actually checked. Added a real checklist line, shown once a design is high-rise/XL.
- **Fixed** — a checklist line claimed "parking doesn't count against your limit," contradicting the actual FAR total (which always included parking) and `rules.json`'s own research. Corrected the text in all three designs.
- **Disclosed** — condo parking's missing sub-60sqm alternative (see Known gaps).
- **Disclosed, and corrects an earlier claim of mine** — the setback-classification-proxy gap (see Known gaps). I'd said this "doesn't affect the demo"; driving the live site afterward showed it does (quietly), which is why this file now states the confirmed, live-verified version instead.
- **Not a bug** — 73.37m vs 77.7m is two measurements at two different points on the same road, already explained above; the 73.37m in a test is a deliberate fixture, not a stale value.
- **Not fixed** — the L-shaped-plot undersizing issue (see Known gaps); already disclosed before this review, real surgery on the geometry engine, not attempted this close to the deadline.

## Real-world sanity check

Method: for each candidate real building, got its coordinates from Google Maps, then queried the same live BMA zoning API used to confirm our own site - don't trust "same road" or "same neighborhood" as a stand-in for "same zone," since Bangkok zone boundaries can change within a few hundred meters.

- **Citrine Sathorn-Taksin** (399 Krung Thon Buri Road) - checked and **retracted**. Initially assumed it shared our site's Y.8 zone because it's on the same named road; querying its real coordinates showed it's actually ~1.9km away in **พ.4 (red, commercial)**, FAR 8:1, not Y.8 at all. The comparison math built on that wrong assumption doesn't hold and isn't a validation of anything. Left in here as the record of the mistake, not the finding.
- **Sinn Sathorn Tower** (Krung Thon Buri Road, Khlong Ton Sai) - **confirmed** in the same zone as our site: sub-zone ย.8-18 (ours is ย.8-19), same FAR 6:1/OSR 5%. Real, independently documented specs: 43-44 floors, 195m tall, 255 units, completed 1993. Couldn't get a reliable isolated land area for this one tower (public figures found are for its larger mixed-use complex, including a separate office building on the same site), so no precise FAR-to-floor-count match was attempted - but it's solid, independently-verified evidence that this corridor genuinely supports high-rise development at the scale our tool's own rules predict, not just a theoretical reading of the zoning text.
