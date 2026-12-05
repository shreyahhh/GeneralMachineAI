# Build progress log

Moved here from the repo root's `PROGRESS.md` (which now just points here) as
part of trimming the docs for review.

**10-line summary:** a Bangkok Y.8 zoning feasibility tool - draw a plot, pick
which edges face which road, get a buildable envelope and 2-3 massing
designs with pass/fail checklists, all cited to primary Thai legal sources
(`docs/rules.json`, `docs/decisions.md`). Three designs - A (tower), B
(podium + tower), C (courtyard/L-block) - each auto-sizes to its own binding
constraint (FAR, open space, the sloped opposite-road height envelope,
parking). Hardening pass: error boundary, plot/road-selection validation,
200-case fuzz testing, a continuous (not stepped) sloped-height mesh with a
tested fallback, and an opt-in FAR-bonus system (zoning_plan_2556 ข้อ 51-57).
125+ tests passing, `tsc -b` and the production build clean, each milestone
verified live in the browser. Known gaps: unit-area-driven parking sizing is
an estimate rather than a real unit-mix layout; see the top of this log for
anything more recent.

Running log below, newest at the top. See `docs/decisions.md` for the research/rules decisions and `docs/rules.json` for the full cited rule set.

## Milestone: courtyard shape is now draggable like the plot, plus a real `isUserPlot` side-effect bug found and fixed

- Asked to let the courtyard be reshaped by dragging its corners (same as the plot already can), and to fix its edit outline not being visible in the middle of the footprint.
- Visibility fix: the earlier full-opacity fix for the massing (previous milestone below) covered the courtyard's edit markers, which sit under the roof in the middle of the footprint - unlike the plot's own outline, which is always outside it. Hid the `envelope-extrusion` layer specifically while `isEditingCourtyard` is true.
- While verifying the drag, found a real bug: reshaping the courtyard also flipped the plot to "user-edited" ("Redraw plot", footer text changed) even though the plot was never touched. Both Terra Draw handlers' `isEditingCourtyardRef` guards looked airtight on inspection and confirmed-correct via console logging during the actual drag - the bug was elsewhere.
- Root cause, found by wrapping the `setIsUserPlot(true)` call sites in `console.trace()` and switching the console tool's level filter to "debug" (trace-level output is hidden by its default "info" filter): Terra Draw's select mode fires a spurious same-shape `'change'`/`'update'` event as part of its own internal reselect bookkeeping, with no actual coordinate change - the handler had no check that the geometry had genuinely changed before treating it as a user edit.
- Fixed with a geometry-equality guard (`polygonCoordsEqual`, rounded to Terra Draw's own coordinate precision) plus a `plotRef` mirroring current plot state, so both the `'change'` and `'finish'` handlers now skip `setPlot`/`setIsUserPlot(true)` on a same-shape reselect. A real drag always differs by far more than rounding noise, so no legitimate edit is affected.
- Removed all temporary debug instrumentation after confirming the fix. Re-verified end-to-end: drag the courtyard, stats update live, "Reset courtyard" enables - and the plot's own `isUserPlot` stays `false` throughout.
- `tsc --noEmit` clean, all 150 tests pass, production build clean, 0 console errors.

## Milestone: retired the custom WebGL mesh layer entirely - every design now renders through MapLibre's native fill-extrusion

- Three rounds of patching the custom continuous-sloped-roof shader (crease, premultiply, opacity/zoom) each fixed a real bug, but asked directly to stop whack-a-mole and fix it decisively. Switched every design (A, B, C) to the same proven `fill-extrusion` stepped-band rendering Design C always used, instead of the hand-rolled WebGL layer for A/B.
- MapLibre's own fill-extrusion shader has real per-face directional lighting built in (confirmed by reading its compiled source) - genuinely different shading per wall orientation, which the custom shader's stale doc comment claimed to do but never actually implemented.
- Deleted `geometry/slopedMeshLayer.ts` (fully orphaned). Left the pure-geometry `buildSlopedRoofMesh`/`vertexHeightCapsM` in `geometry/slopedEnvelope.ts`, documented as no longer wired into rendering.
- Repeated the same zoom-level pixel-measurement test as the last fix: spread dropped from ~15-20 RGB units (custom shader) to ~2-7 units (native layer, normal AA/perspective noise). Visually confirmed distinct per-face shading on both Design A and B.
- `tsc --noEmit` clean, all 150 tests pass, production build ~18KB smaller, 0 console errors.

## Milestone: fixed the massing's colors shifting with zoom level - made it fully opaque

- Reported right after the premultiplied-alpha fix: "the shades keep on changing when I zoom in and out." Measured it directly (a pixel-scanning script across 3 zoom-level screenshots of the same design) before touching anything - confirmed a real, reproducible ~15-20 RGB-unit shift in average building color purely from zooming, nothing else changed.
- Root cause: both the custom mesh layer and the regular `envelope-extrusion` fill-extrusion layer (used for Design C) were still translucent (alpha 0.85), so whatever map content renders underneath always shows through - and that content changes completely with zoom (tile LOD, nearby buildings, labels).
- Fixed by making both fully opaque (alpha/opacity = 1). Verified by sampling exact roof/wall pixel colors across the same 3 zoom levels - now pixel-identical to the shader's own color constants at every zoom level, with zero deviation.
- `tsc --noEmit` clean, all 150 tests pass, production build clean, 0 console errors.

## Milestone: fixed a premultiplied-alpha blending bug washing out the massing's colors

- Reported right after the crease fix: "the shades are still wrong." Sampled actual rendered pixel colors (not assumption) and found the custom WebGL mesh layer's fragment shader was outputting non-premultiplied color while MapLibre has `gl.blendFunc(ONE, ONE_MINUS_SRC_ALPHA)` active for custom layers, which expects premultiplied input - the mismatch made colors render lighter/washed-out than intended, by an amount that depends on whatever's underneath.
- Fixed with one line: `outColor = vec4(base * alpha, alpha)` instead of `vec4(base, alpha)`. Confirmed via pixel sampling that the rendered wall color shifted to match the expected premultiplied math.
- `tsc --noEmit` clean, all 150 tests pass, production build clean, 0 console errors.

## Milestone: fixed a visible crease on the 3D massing's walls

- Reported right after the mesh became visible: "the sides are glitching." Zoomed in and found a real diagonal seam on wall faces - a wall's two top corners can have different heights (ข้อ 49's per-vertex sloped cap), making the quad non-planar, and the old per-vertex height-gradient color interpolated differently across the quad's two triangles.
- Fixed by giving walls a flat, non-height-dependent color (a new `a_isWall` attribute + GLSL `flat` qualifier) while keeping the roof's existing height gradient, which never had this problem since a roof's own triangles are coplanar by construction.
- Verified live at the same zoomed-in framing that first showed the seam, for both a single-mesh design (A) and a combined two-mesh design (B, podium+tower) - clean on both. 0 console errors, `tsc --noEmit` clean, all 150 tests pass.

## Milestone: fixed two stacked bugs hiding the 3D massing for Designs A/B

- Reported: the building volume only rendered for Design C, never A or B. Root-caused two independent bugs: (1) the continuous sloped-roof WebGL layer was feeding mercator-space vertex positions through the wrong MapLibre projection matrix field (`modelViewProjectionMatrix` instead of `defaultProjectionData.mainMatrix`), so vertices landed outside the clip volume and silently vanished with no GL error; (2) the map-sync effect only ran once at mount, before the map's async `load` event created the sources it needed, and never got a reason to re-run for the untouched default design.
- Confirmed bug 1 by hand-computing the actual clip-space position MapLibre's matrix produced (outside `[-1,1]` on every axis) versus the documented-correct matrix (squarely on-screen). Confirmed bug 2 by checking the mesh/envelope sources had zero data on first mount but real data once any state change re-ran the effect.
- Fixed both: swapped the matrix field read in `slopedMeshLayer.ts`; added an `isMapLoaded` state set at the end of the map's `load` handler and included it in the sync effect's dependencies in `App.tsx`.
- Verified live: all of Design A/B/C x Condo/Office now show the 3D massing immediately on a fresh page load, 0 console errors. `tsc --noEmit` clean, all 150 tests pass, production build clean.

## Milestone: comment cleanup across the codebase, then fixed an out-of-bounds assumption-input bug

- Swept fix-narrative/commit-message-style comments ("confirmed live", "an earlier version...", quoted user reports) out of the source tree, keeping only comments that describe current behavior or which situation/edge case something handles. No logic changes - production build output hash-identical before/after, all 150 tests still pass.
- Fixed a real bug: the 4 (actually 5, including Design C's courtyard-depth input) "Assumptions" number fields accepted out-of-bounds values indefinitely - typing `10` into floor-to-floor (max 6m) drove live calculations from the illegal value until an unrelated click happened to blur the field and silently snap it back. Root cause: the clamp only ran on `onBlur`, and pressing Enter (the natural way to submit a field) doesn't fire blur on its own. Fixed with a shared `blurOnEnter` handler routing Enter through the same clamp, matching the pattern the edge-length inputs already used. `tsc --noEmit` clean, 150 tests passing, verified live (typed `10`, pressed Enter, field clamps to `6` and the checklist updates immediately, no unrelated click needed).

## Milestone: fixed a 0-floor degeneracy bug found while sync-auditing "does everything update correctly"

- Asked directly to check that every stat stays in sync when changing the design in any way. While stress-testing that with a huge plot behind a narrow (8m) road, found Designs A and B silently reporting "0 sqm FAR, 0 floors, 0.0m height" with every checklist line trivially "passing" - a vacuous empty "building," not a real result.
- Root cause: `floorsFromFloorArea()` floors at 0 whenever the FAR budget (here capped at 9999 sqm by MR33's road-frontage gate) is smaller than even one floor's worth of footprint - the same bug class this project had already fixed once elsewhere (the sloped-envelope self-cap, which already floors at 1), just never applied to this specific function. Design C happened not to show it in the original repro only because its footprint is a thin perimeter ring around a carved-out courtyard, not because its code path was protected - confirmed by reproducing the same degeneracy on a big-enough plot for Design C too.
- Fixed with a new `floorsFromFloorAreaAtLeastOne()` helper (floors at 1, not 0, whenever a real non-zero footprint exists), applied at all 5 call sites across Designs A/B/C, leaving the original `floorsFromFloorArea` and its existing test untouched.
- 5 new regression tests (one per design, plus 2 on the helper itself) reproducing the exact degenerate combination and asserting floors >= 1 and the FAR check now honestly fails. 150 tests passing, `tsc -b` and production build clean. Verified live against the running dev server (0 console errors) that Design A now reports "FAR: 27301 / 9999 sqm, pass: false" instead of vacuously passing.

## Milestone: full checklist re-audit, plus a real crash found and fixed in the FAR bonus feature

- Re-verified the checklist/calculations across every Design (A/B/C) x building type combination directly on production - every number cross-checks correctly, 0 console errors.
- Found (via a user report, "if i select any option it just throws this error") and fixed a real crash: ticking any FAR-bonus checkbox threw "distance is required" from deep in the geometry engine. Root cause: the UI sends `{ enabled: true }` alone the instant a checkbox is first ticked, before its numeric field has a value - `Math.max(0, undefined)` is `NaN`, which silently propagated into floor count, height, and the sloped-envelope geometry engine before throwing. Fixed at the engine level (`computeFarBonus`, not the UI) so a missing numeric field always degrades to zero/clamped instead of NaN - the correct place per this session's own hardening principle that the engine shouldn't trust any caller to always send complete input.
- 6 new regression tests, 144 tests passing, `tsc -b` and production build clean, 0 console errors.

## Milestone: courtyard shape presets (circle/3-6 sides) + real interactive drag-to-reshape, plus a genuine Terra Draw bug found and fixed

- Added a shape dropdown (rectangle/circle/triangle/square/pentagon/hexagon) and "Edit courtyard shape" - drag the courtyard's own corners on the map, same as the plot, reusing the same draw instance (one editable at a time).
- **Real bug found and fixed via live testing**: dragging the courtyard's corner was silently corrupting the actual plot instead, because Terra Draw's own `'finish'` event turns out to fire on ANY completed coordinate-drag, not just when finishing a freshly-drawn polygon - undocumented behavior this project hadn't hit before. The existing `finish` handler (written only for fresh-plot-drawing) had no awareness of courtyard-edit mode, so it treated the courtyard polygon as a new plot and overwrote the real one. Fixed with the same edit-mode guard already used elsewhere; re-verified with the same drag afterward - plot area stays untouched, courtyard area changes correctly, reset/design-switch all clean.
- 138 tests passing, `tsc -b` and production build clean, 0 console errors.

## Milestone: courtyard ring depth is now a live, editable input (there was no control for it at all)

- Promoted the courtyard ring depth from a hardcoded constant to a fifth editable design assumption (`ScenarioAssumptions.courtyardRingDepthM`), same status as unit size/floor-to-floor/parking area/net-to-gross.
- Added a live numeric input ("Courtyard depth") shown when Design C is selected, reusing the existing assumption-editing machinery (same guards/clamping as the other four, no new code needed).
- Confirmed the real relationship (deeper ring = thicker block = smaller court, not bigger) by scanning actual engine output rather than assuming - my first draft test had it backwards and failed immediately, which is exactly what it's there to catch.
- Live-verified: dropped the ring depth from 11m to 4m, watched the footprint/court stat and the 3D void update live with no reload. 2 new tests (depth changes the court size in the right direction; an extreme depth degrades gracefully, not a crash). 130 tests passing, `tsc -b` and production build clean, 0 console errors.

## Milestone: Design C's courtyard is now a rectangle, oriented to the building's own front

Asked directly ("what if the shape of the courtyard is also different?") after confirming the direction: make it a rectangle inscribed in the footprint, not a scaled copy of the footprint's own outline.

- Replaced the uniform-inward-buffer court (which just mirrored whatever shape the outer footprint happened to be) with `buildRectangularCourtyard()`: rotate the footprint so its primary road-facing edge points north, take that rotated frame's axis-aligned bounding box (now an oriented bounding box in the real frame), inset it by the same `COURTYARD_RING_DEPTH_M`, rotate back, then intersect with the real footprint (an oriented rectangle's corners aren't guaranteed to stay inside an irregular/concave footprint even though its center does). Orientation comes from the ORIGINAL plot's road edge, not the footprint's own edge indices - the same index-correspondence issue already found and fixed in `slopedHeightBandsMultiRoad` during the hardening pass.
- Degrades the same way as before on a plot too small/narrow for a meaningful court: falls back to the solid outer footprint, `courtyardFormed: false`.
- Verified directly: the default site's court comes out as a clean 4-corner (5-point closed ring) rectangle. Added a dedicated test confirming this, plus a star-shaped-plot test confirming the court stays a simple few-cornered shape (not mirroring the star's own point count) even when clipped against a concave footprint. Also re-ran the existing 200-case fuzz test against the new rotate/bbox/intersect pipeline - no new crashes.
- Live-verified the rendered 3D massing shows a clean rectangular void. 127 tests passing (2 new), `tsc -b` and production build clean, 0 console errors.

## Milestone: side panel rebuilt as a docked sidebar, scroll architecture fixed

Direct report: unable to scroll the side panel properly; make it a real docked side panel, not a floating card.

- Investigated directly: confirmed the panel had real overflow content and that programmatic scrolling worked, but a synthetic test gesture didn't move it - traced to every wheel listener on the page (all correctly scoped to the map, not the whole document) and confirmed on a blank test page that this is a known automation-tooling limitation, not an app bug. Real mouse/trackpad input isn't affected by that limitation.
- Rebuilt `.panel` as a flush-docked sidebar (full height, crisp border, no floating margin/shadow/rounded corners) and collapsed the previous two overlapping scroll contexts (panel + a separately-scrolling nested edge list, plus an artificial `max-height` margin) down to one clear scrolling region with `overscroll-behavior: contain`.
- Found and fixed a real latent bug along the way: the comparison table's `nowrap` cells could make it wider than the panel, which (per CSS's own overflow-axis rule) would silently add an unwanted horizontal scrollbar to the whole panel - fixed with an explicit `overflow-x: hidden` on the scroll region and a dedicated horizontal-scroll wrapper just for the table.
- Verified live: flush-to-edge layout, full content reachable top to bottom, 0 console errors. 107 tests passing (unchanged), `tsc -b` and production build clean.

## Milestone: hardening pass 2/2 - Condo label + unit count, third design (Courtyard/L-block), 3-way comparison table

- Renamed the residential building-type button to "Condo"; added a "Units" stat to every design's stats row.
- New `scenarioC.ts` (Design C: Courtyard/L-block) - a perimeter block around an open court, built on Design A's same setback/open-space pipeline plus one added step: carve an inward courtyard (11m ring depth, a documented design assumption) from the outer footprint. The court's area directly reduces usable floor area and directly increases counted open space (confirmed live: 1158 sqm open space on the default site vs 1020 sqm for A/B). Falls back gracefully to a solid block (no crash) on a plot too small for a meaningful court.
- Added a 3-way side-by-side comparison table (floor area, floors, height, units, open space, pass/fail count), each row clickable to switch the 3D view.
- 9 new tests for Design C, plus added it to the existing fuzz test (all three designs now fuzzed together, 200 cases, no new crashes). Live-verified Design C renders correctly (visible courtyard void) including on the exact irregular concave-polygon class that the priority-1 fuzz test caught a crash on. 107 tests passing, `tsc -b` and production build clean, 0 console errors.

## Milestone: hardening pass 1/2 - crash-proofing, including one real bug found by fuzzing

Requested ahead of reviewers "trying to break it": error boundary, plot validation, numeric-input guards, a 200-case fuzz test, live adversarial browser testing.

- Added a React error boundary around the whole app (plain message + "Reset to default plot").
- `validatePlot()`/`validateRoadSelection()` reject bad shapes (too few vertices, self-intersecting, area out of 50-200,000 sqm range) and empty road-edge selection (which otherwise silently reports an unlimited allowed height) before they reach the scenario pipeline - wired into every place the plot or road selection can change, with an inline reason shown and the last valid result kept.
- Numeric inputs (road width, all four assumptions) now reject zero/negative/non-finite instead of letting them through.
- **Real bug found by the new 200-case fuzz test, not anticipated going in**: an irregular (concave) plot's inset footprint can have a different vertex count than the original plot, and `slopedHeightBandsMultiRoad`'s zone-split logic was indexing into the footprint using the original plot's edge indices - out of range on 16 of 200 generated polygons, throwing from deep inside turf. Fixed by filtering to in-range indices with a safe centroid fallback. Also hardened two previously-unguarded turf calls (`intersect`, `buffer`) to degrade instead of throw.
- Live-tested a drawn bowtie, a 3-point sliver, a real 40-vertex polygon, road width = 0, and rapid Design/building-type switching against the dev server - 0 console errors throughout, each adversarial shape correctly rejected or accepted.
- 98 tests passing (12 new), `tsc -b` and production build clean.

## Milestone: branded favicon, image resources organized

Replaced the leftover default Vite-scaffold favicon/icons (confirmed unused) with the user-supplied skyline logo, added `app/public/images/` as a dedicated folder for static image assets. `tsc -b` and production build clean, 86 tests passing (unchanged), 0 console errors.

## Milestone: soi width is now a real, field-verified number (4m)

Soi Krung Thonburi 6 is 4m wide, measured on Google Maps. Updated the default (`soiRowWidthM` in `rules/constants.ts`, `docs/rules.json`) from the old 10m placeholder to 4m, removed the now-unneeded "Narrow soi (6m)" preset button and its CSS, and rewrote the soi-width note in the UI and `docs/USER_GUIDE.md` to state the real figure instead of flagging it as unverified.

The narrower, accurate width tightens the sloped height envelope on that side enough that the default site is no longer high-rise/XL (6 floors/19.2m instead of the old inflated-headroom result) - a real, correct consequence of better input data, not a bug. Updated `scenario.test.ts`'s high-rise-classification test to assert the new correct value, and moved the MR33 ข้อ 4 high-rise-neighbor-setback regression test onto a dedicated wider-soi override so that behavior stays covered independent of the real default's classification. 86 tests passing, `tsc -b` and production build clean.

## Milestone: soi-width verification guidance added; confirmed a user-reported control overlap was a stale cache, not a new bug

- Rewrote the soi (secondary road) width placeholder note to give three concrete ways to verify the real width (site measurement, satellite building-line measurement - same method as the main road figure, or an official Bangkok district/planning record) instead of just saying "not yet verified." Text-only, 86 tests passing, 0 console errors.
- Investigated a follow-up report of an unexplained bottom-right "i" button and control overlap; re-tested the live production URL with a cache-busting reload across 4 viewport sizes and both Map/Satellite modes and found neither issue present - matched a caching artifact also hit personally right after the previous deploy. No code change needed; user confirmed a hard refresh resolved it.

## Milestone: the real drag-and-drop bug (previous "verified" claim was wrong), control grouping, and plain-language checklist text

Triggered by direct, correct pushback: "the drag and drop is still not there." The previous pass's verification only called Terra Draw's `updateFeatureGeometry()` API directly, never an actual mouse gesture - that was the real gap, and the earlier "verified definitively" claim should not have been made on that basis.

- **Found the actual bug by testing with real mouse input** (not synthetic DOM events, which don't reliably register with Terra Draw) on both the local build and live production: an imprecise click meant to drag the whole plot kept landing within Terra Draw's vertex/midpoint handle hit-radius (`pointerDistance`, default ~30px) and silently reshaping one corner instead of moving the shape - reproduced live on production, where it visibly distorted the plot into a tiny, wrong shape.
- **Fixed** by setting `pointerDistance: 12` on the select mode - small enough that only a deliberate, precise click on a handle reshapes it, while the rest of the body reliably drags the whole feature. Verified both paths directly: an imprecise click near a vertex now moves every ring point by an identical delta (clean translation); a precise click still reshapes just that one corner.
- **Grouped every map control into one column, bottom-right** (Map/Satellite switcher, Top view/3D toggle, native zoom control) instead of split across both corners - found and fixed a side effect along the way where pushing the native control's container up also dragged the OpenStreetMap attribution text into the middle of the group; moved attribution to bottom-left instead.
- **Rewrote every checklist detail line in plain English** (FAR, open space, height, fire-truck access, parking, EIA), keeping the legal citation at the end for traceability instead of leading with it.
- 86 tests passing (unchanged), `tsc -b` and production build clean, 0 console errors throughout, verified live on both the dev server and production.

## Milestone: whole-plot drag-and-drop for the default site, and a major map-sync reliability bug found and fixed

Triggered by: "I should be able to drag and drop the whole structure of the plot... also the default one as well. How can I verify this?"

- **Added whole-plot dragging for the default site** - it was never added to Terra Draw's own editable store (only a freshly-drawn plot was), so it could never be dragged even though the drag feature itself was already configured. Hit and fixed a real validation error along the way (`addFeatures()` rejects the default plot's geodesic-math-derived coordinates for "excessive precision" - fixed by rounding to the same precision Terra Draw itself uses).
- **Found and fixed a much bigger, previously-undiagnosed bug**: both places that keep the map in sync with the app's state used a pattern (`if (map.isStyleLoaded()) ... else map.once('load', ...)`) that silently dropped the update entirely whenever `isStyleLoaded()` returned false - which, confirmed via direct instrumentation, happens on most checks on this particular map style. The map's `'load'` event only fires once at startup, so the fallback path registered a callback that would never run again. This wasn't limited to dragging - it could affect any live map update (Design A/B switches, assumption changes, anything), and its intermittent nature is very likely the explanation for any earlier "the map doesn't always update" flakiness that was never pinned down to one cause. Fixed by calling the update logic directly instead of gating it - each individual layer/source lookup already null-checks itself, which was the only guard actually needed.
- Verified definitively: programmatically moved the default plot's geometry the same way a real drag does, and confirmed the plot outline, road-edge colors, edge labels, and 3D massing all now move together to the new location. Spot-checked Design A/B switching afterward too, to confirm the fix isn't scoped to just one trigger. All temporary debugging instrumentation was removed before committing. 86 tests passing, 0 console errors.

## Milestone: full side-panel redesign, Google Maps-inspired

Triggered by: "use the google maps side panel for inspiration... the text and everything looks very crowded... this looks very ai generated."

- Switched the panel from a dark bordered-card theme to Google's own light Material palette and real brand colors (`#1a73e8` blue, `#188038` green, `#d93025` red), the same values already used for the map controls added last pass - the whole UI now reads as one design instead of a dark panel next to light map chrome.
- Loaded Roboto (Google's own typeface) panel-wide via Google Fonts.
- Replaced bordered "card within a card" sections with flat, divider-separated groups (Google's own panel style); dropped the decorative "Zone Y.8 feasibility" pill badge.
- Added small line icons next to each section heading (pin, road, building, sliders, layers, checklist) so the panel has visual landmarks instead of a wall of bold-caps labels.
- Moved "Draw your own plot" / "Reset to default" into the header as a Google-style quick-action row, mirroring Google Maps' own Directions/Save row.
- Checklist status glyphs are now solid colored circles (green/red/blue) instead of plain colored characters.
- Inputs and buttons restyled to Google's own conventions (light-gray inputs, blue focus ring, pill buttons that fill solid blue when selected).
- Content and functionality unchanged - presentation-only. 86 tests passing, 0 console errors, verified across both designs and the satellite/map toggle.

## Milestone: Google-Maps-style controls, a free satellite layer, and the real "roads lose color on redraw" bug fixed

Triggered by: "try to have a UI similar to that of Google Maps... different layers of the satellite view... when i redraw a plot, the roads on the map are not marked properly with the color."

- **Fixed the redraw color bug** - root-caused by reading Terra Draw's adapter source: it adds its own polygon-outline rendering layer to the map AFTER every custom layer this app had already added, so once a plot becomes an active drawn feature (anything other than the untouched default), Terra Draw's own outline rendered on top of and hid the red/orange Main/Soi coloring. Confirmed directly by querying the live map's layer stack (not inferred). Fixed with `renderBelowLayerId: 'road-edges-line'`, a config option the adapter provides for exactly this; re-verified the fixed layer order on the live map.
- **Added a free satellite imagery layer** (Esri World Imagery, no API key) as a toggle against the existing vector map - implemented via show/hide layer visibility rather than a full style reload, so none of this app's own overlays (plot, roads, 3D massing, edge labels) need to be re-added when switching.
- **Google-Maps-style controls**: zoom moved to bottom-right (Google's spot), a white "Map / Satellite" pill switcher added bottom-left in Google's own visual style (including their actual brand blue for the active state), "Top view" restyled to match. The side panel's own dark design from the prior pass was left as is - this was a targeted match for the map controls specifically, not a full theme change.
- Verified live: satellite shows real Bangkok imagery with every overlay correctly on top, toggle works both directions, 86 tests passing (untouched - no calculation logic changed), 0 console errors.

Triggered by: "are the main roads being detected automatically?... unable to see the red lines... not clear which road is which edge... add some kind of feature where user can adjust the edge in metres."

- **Confirmed**: roads are never auto-detected - the checkboxes are the only way to mark them, by design (no road-network lookup in scope for v1). Now stated plainly in the panel.
- **Fixed a real visibility bug**: at the default 3D camera angle, the tall massing can fully hide a road edge directly behind it (genuine 3D occlusion, reproduced live). Added a one-click "Top view" toggle that flattens the camera so every edge is visible at once for picking roads, then switches back to the normal 3D angle.
- **Fixed a real clarity bug**: nothing on the map tied "Edge 3" in the side list to the actual physical edge. Added numbered, color-coded labels directly on the map at each edge's midpoint (matching badges now sit next to each edge in the side panel too) - these stay visible even in the normal 3D view, not just top view.
- **New feature**: exact numeric edge-length editing. Each edge's length is now an editable field (commits on blur/Enter) instead of read-only text - stretches that edge to precisely the typed length by moving its far vertex, same effect as a perfectly precise drag. Works on the default site or a hand-drawn plot; marks the plot "custom/edited" and keeps Terra Draw's own copy in sync so a later drag starts from the edited shape.
- Verified live: stretching the default site's north edge 40m→60m correctly grew the plot (2280→2850 sqm), recalculated the adjacent shared-vertex edge, and the whole pipeline recomputed with 0 console errors; reset cleanly reverted.
- 86 tests passing (3 new).

## Milestone: visual redesign + a real "building type not synced" bug fixed, 83 tests passing

Triggered by direct follow-up feedback: "building type and design are still not properly synced" and "the overall look and feel... is still the same... Krung Thon Buri Road — Y.8 feasibility - this is not even readable properly."

- **Fixed: Design B's open-space requirement was frozen regardless of building type.** It was computed once, early, from the fixed zoning FAR ceiling (for sizing the podium) and that same estimate was wrongly reported as the final checklist value - the FAR ceiling doesn't depend on building type, so switching Residential/Office never moved this one number while its label text changed underneath it. Design A never had this bug. Fixed Design B to re-derive the requirement from its actual final floor area, same as Design A already did. Checked all 4 design×building-type combinations afterward - everything reacts correctly now.
- **Fixed: the page title was unreadable** - a leftover, never-cleaned-up default Vite scaffold stylesheet (`src/index.css`, a light-mode marketing-template leftover with centered layouts and `#social` button styles that don't exist in this app) was overriding `<h1>` to near-black text on the panel's near-black background. Confirmed via computed styles (`rgb(8,6,13)` on `rgba(20,24,28,0.92)`), deleted the whole unused file after confirming nothing else in the app referenced it.
- **Visual refresh**: rewrote `App.css` on a proper design-token system, gave the title real visual weight plus a small accent badge, grouped every section into bordered cards instead of a flat list, merged the two road-related sections into one "Roads" section, added hover/focus states throughout, and gave the stat cards and the "estimated units" callout a distinct tinted background instead of plain text.
- 83 tests passing, verified live across both designs and both building types with 0 console errors.

## Milestone: UI/UX pass - two real engine bugs found from live feedback and fixed, panel decluttered, 82 tests passing

Triggered by direct feedback ahead of a client-facing demo: a crowded road-width note, suspicion that "Floors" doesn't react to the parking-area assumption, unit size/net-to-gross appearing to do nothing, and floor-to-floor "kept increasing... went back to 0 and got stuck." Every complaint was reproduced live against the running app before any fix.

- **Fixed: self-capping could collapse a design to 0 floors and get permanently stuck there.** A floor-to-floor value large enough that even 1 floor exceeds the ข้อ 49 envelope drove floors to exactly 0 (and stayed there on any further increase) - reproduced exactly as reported, with every checklist line trivially "passing" an empty, non-existent building. Fixed in both designs: self-capping now floors at 1, so an infeasible design correctly shows a FAILING height check instead of vanishing.
- **Fixed: the parking-floor sizing loop could oscillate instead of converge** for an unusually large "parking area/space" assumption - reproduced live as "Floors: 10 (0 parking)" next to a FAILING parking line, an internally inconsistent result. Replaced the old fixed-pass loop in both designs with `solveParkingFloors()` (`rules/engine.ts`), a monotonic scan that's mathematically guaranteed not to oscillate. Also fixed the same kind of staleness in Design B's own podium height-cap (parking numbers weren't re-derived after a podium cap could shrink it).
- **Clarified, not a bug: unit size/net-to-gross only affect parking/EIA, never the footprint/floor/height stats** - correct by design, but invisible without feedback. Added a live "→ ~N estimated units at these settings" line under the assumption inputs so changing either visibly moves a number immediately.
- **Decluttered the panel**: the always-visible 77.7m-vs-73.37m measurement methodology note (and the analogous soi-width note) moved into a collapsed, expandable detail - nothing deleted, just not leading with a wall of provenance text. Same treatment for a new "New here? What this tool does" intro. Trimmed three other always-visible notes to one sentence each.
- **Input polish**: fixed a controlled-input gotcha where clearing a field to retype a value briefly committed 0 on every keystroke; added sane min/max bounds to the four assumption inputs, clamped on blur rather than while typing.
- 82 tests passing (8 new regression tests for both bugs), verified live against the dev server for every reproduced complaint, 0 console errors.

## Milestone: full pre-design-phase audit - a real geometry bug and a real crash risk found and fixed, one significant modeling gap flagged for a decision, 73 tests passing

Requested as a ground-up correctness audit of the whole codebase against its own cited legal sources, not just recently-touched areas. See `docs/decisions.md` for full detail on every item below.

- **Fixed**: the through-lot zone split (`slopedHeightBandsMultiRoad`) was skewed toward the soi's zone by one setback-width (a double-subtracted setback term) - the rendered 3D "step" was in the wrong place, though no reported FAR/height/floor/pass-fail number was actually affected. Verified numerically and fixed; the split is now exactly symmetric on the default site.
- **Fixed**: correcting that split exposed a real crash - a narrower footprint (Design B's recessed tower) could push a `turf.difference` call into throwing an uncaught exception instead of degrading gracefully, blanking the whole page. Added `safeDifference`/`safeIntersect` wrappers around every geometry-boolean call in `slopedEnvelope.ts`, falling back to the same conservative "one undivided band" behavior already used for the null-result case.
- **Fixed (after confirming with the user this was worth doing now rather than deferring)**: `computeMaxFloorArea()` was applying MR33's high-rise/XL-only restrictions (the road-frontage gate, the 10:1 FAR ceiling) to every plot unconditionally, when the law (and this project's own `rules.json` citation) only restricts a building that is itself high-rise or XL - an ordinary low-rise building on a narrow-road plot is unaffected by either clause. The tool used to report `0 sqm` buildable on any user-drawn plot with a sub-10m-wide "Main" road; it now correctly returns the full zoning entitlement when that entitlement doesn't reach the 10,000 sqm XL threshold anyway (MR33 never engages), and a non-zero `9,999 sqm` cap (not `0`) when it does and the frontage doesn't qualify for XL (the legal fallback of voluntarily staying non-XL). Verified the real default site's numbers are completely unchanged (this was always latent there), and that a narrow 8m-road test plot now produces a genuine 8-floor/25.6m/8,637 sqm design instead of "nothing buildable." 74 tests passing.
- Two smaller, lower-severity notes also logged: the EIA notice's floor-area threshold compares against a gross figure where the source regulation specifies net/usable area (conservative direction, not a compliance risk); and the "draw your own plot" feature has no error boundary around the geometry pipeline, so an unusual hand-drawn shape could still crash the page elsewhere the way the (now-fixed) multi-road split did.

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
