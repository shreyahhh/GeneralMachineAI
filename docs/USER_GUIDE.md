# Quick start guide

**What this is:** draw or pick a plot of land in Bangkok, and the tool tells you what you're legally allowed to build there - how much floor area, how tall, how much open space and parking you need - then sketches two example buildings that actually fit within those limits, shown live in 3D on a real map.

This is a feasibility sketch, not a permit. Always confirm with a licensed architect/engineer and the BMA before building anything.

## The default site

The map opens on a real plot in Khlong San: a **through lot** running between two roads - Krung Thon Buri Road on one side, Soi Krung Thonburi 6 (a smaller side-street) on the other. Zone, plot size, and both road widths are shown in the subtitle at the top.

## Walking through the panel, top to bottom

- **Plot** - "Draw your own plot" lets you click out any shape directly on the map (double-click the last point to finish); "Reset to default" brings back the sample site.
- **Road-facing edges** - for each edge of your plot, mark it **Main** (the primary road, shown in red on the map), **Soi** (a second, usually narrower road behind the plot, shown in orange), or leave both unchecked if that edge just borders a neighbor. This matters because Thai zoning law sets a required setback and a height limit *per road*, each based on that road's own width - a wide road lets you build closer to the edge and taller than a narrow one does.
- **Road width** - type each road's width in meters. Every rule that depends on road width (setbacks, the sloped height limit, the high-rise frontage test) recalculates instantly. The **"Narrow soi (6m)"** button is a one-click shortcut to see how a tight side-street visibly squeezes the buildable envelope down on that side.
- **Building type** - Residential (condo) or Office. This isn't just a label: it changes how much open space you must leave (30% of the plot for residential, 10% for office) and how parking is counted (one space per unit vs. one space per 60 sqm of floor area).
- **Assumptions (editable)** - four design choices that aren't fixed by law, so you can tune them: unit size, floor-to-floor height, parking area per space, and a net-to-gross factor (how much of a floor's gross area ends up as sellable/usable space). Wherever an actual legal minimum exists (like minimum floor-to-floor height), it's shown right next to the input for comparison - the tool never hides a cited number behind an assumption.
- **Design A / Design B** - two different ways of massing out the same buildable envelope:
  - **Design A - full-footprint tower**: one uniform tower using the whole buildable footprint at every floor.
  - **Design B - podium + recessed tower**: a wider base (sized for parking) topped by a narrower, set-back tower - the classic Bangkok condo shape.
  Switch between them to compare footprint, floor count, height, and total floor area.
- **Pass / fail checklist** - the actual verdict. Each line cites the exact regulation behind it, so you can see *why*, not just *pass/fail*.

## Reading the checklist icons

| Icon | Meaning |
|---|---|
| ✓ | This rule is satisfied by the current design. |
| ✗ | This rule is violated - the design as drawn doesn't comply. |
| ℹ | A notice, not a pass/fail rule - e.g. "an EIA filing is required." It's informational: something you must *do* (file a report), not a limit the building either meets or exceeds. |

Both designs are built to automatically shrink (fewer floors) rather than silently break a height or floor-area rule, so under normal use you should see all ✓ (and an ℹ where it applies) rather than a ✗ - if you ever do see a ✗, that's the tool honestly reporting that your current drawn plot/assumptions don't fit, not a bug.

## The 3D view

The colored extruded shape is the buildable envelope for whichever design is selected. A thin dashed outline on the ground always marks the true footprint - look at that, not the extrusion's roofline, if the building ever looks like it's drifted off the plot at a steep camera angle; it hasn't, that's a perspective illusion from viewing a tall shape from an angle.

## A few terms you'll see

- **FAR (Floor Area Ratio)** - total floor area allowed, as a multiple of plot area.
- **Setback** - the minimum gap you must leave between the building and a property line or road edge.
- **Open space / OSR** - the minimum fraction of the site (or floor area) that must stay unbuilt.
- **ROW (right-of-way)** - a road's full legal width, property line to property line - what "road width" means throughout this tool.
- **High-rise / XL** - buildings over 23m tall, or with 10,000+ sqm of floor area, trigger extra rules (bigger setbacks, a mandatory fire-truck access lane, a minimum road frontage).
- **EIA** - Environmental Impact Assessment, a government filing required above a certain size, separate from (not a substitute for) the zoning checks above.

## Worth knowing before you trust a number

- The default plot's exact position is traced from a satellite screenshot, not a surveyed legal boundary - draw your own plot if you need a specific real parcel.
- The soi's 10m width is an unverified placeholder (flagged in the tool itself) pending a real measurement - everything on that side of the envelope will shift once it's confirmed.
- Four inputs (unit size, floor-to-floor height, parking area/space, net-to-gross factor) are editable design assumptions, not cited law - change them freely to explore "what if."

See `docs/decisions.md` for the full research trail behind every cited figure, and `PROGRESS.md` for a running log of what's been built and verified.
