import * as turf from '@turf/turf';
import type { TerraDraw } from 'terra-draw';
import type { Feature, Polygon, MultiPolygon } from 'geojson';
import type { ScenarioResult, ChecklistItem } from './scenario';
import type { PodiumTowerResult } from './scenarioB';
import type { CourtyardResult } from './scenarioC';

// Terra Draw rejects addFeatures() calls with coordinates more precise than
// this ("Feature has coordinates with excessive precision") - geodesic-
// math-derived plots (e.g. THROUGH_LOT_PLOT, built with turf's
// translate/distance helpers) routinely have 14+ decimal places, far beyond
// what a real GPS/map-click coordinate would ever have. Must match the
// adapter's own `coordinatePrecision` set alongside it in App.tsx.
export const TERRA_DRAW_COORDINATE_PRECISION = 9;

export type Design = 'A' | 'B' | 'C';

export interface MassingFeature {
  geometry: Feature<Polygon | MultiPolygon>;
  baseM: number;
  heightM: number;
}

/**
 * Renders each design's sloped-opposite-road height bands (scenario.ts /
 * scenarioB.ts) as adjacent extrusions rather than one flat-topped box. When
 * the design clears the cap everywhere (the common case on this wide-road
 * site), every band's capHeightM >= the proposed height, so this collapses
 * back to a visually flat volume - the stepping only becomes visible once a
 * narrower road (or taller design) actually makes ข้อ 49 bind somewhere,
 * which is exactly when a viewer needs to see it.
 */
export function massingFeaturesFor(
  design: Design,
  a: ScenarioResult,
  b: PodiumTowerResult,
  c: CourtyardResult
): MassingFeature[] {
  const capped = (proposedM: number, capM: number) => (capM === Infinity ? proposedM : Math.min(proposedM, capM));
  if (design === 'A') {
    return a.heightBands.map((band) => ({
      geometry: band.footprint,
      baseM: 0,
      heightM: capped(a.heightM, band.capHeightM),
    }));
  }
  if (design === 'C') {
    return c.massingBands.map((band) => ({
      geometry: band.footprint,
      baseM: 0,
      heightM: capped(c.heightM, band.capHeightM),
    }));
  }
  const features: MassingFeature[] = [];
  for (const band of b.podiumHeightBands) {
    features.push({ geometry: band.footprint, baseM: 0, heightM: capped(b.podiumHeightM, band.capHeightM) });
  }
  for (const band of b.towerHeightBands) {
    features.push({
      geometry: band.footprint,
      baseM: b.podiumHeightM,
      heightM: capped(b.totalHeightM, band.capHeightM),
    });
  }
  return features;
}

/** The outermost at-grade footprint for the current design - what a plan-view (top-down) silhouette looks like. */
export function groundFootprintFor(
  design: Design,
  a: ScenarioResult,
  b: PodiumTowerResult,
  c: CourtyardResult
): Feature<Polygon> | Feature<Polygon | MultiPolygon> | null {
  if (design === 'A') return a.footprint;
  if (design === 'C') return c.footprint;
  return b.podiumFootprint;
}

export function statsFor(design: Design, a: ScenarioResult, b: PodiumTowerResult, c: CourtyardResult) {
  if (design === 'A') {
    return [
      { label: 'Footprint', value: `${a.footprintAreaSqm.toFixed(0)} sqm` },
      { label: 'Floors', value: `${a.floors} (${a.parkingFloors} parking)` },
      { label: 'Height', value: `${a.heightM.toFixed(1)} m` },
      { label: 'Units', value: a.parking.estimatedUnits !== null ? `~${a.parking.estimatedUnits}` : '-' },
    ];
  }
  if (design === 'C') {
    return [
      {
        label: 'Footprint',
        value: `${c.footprintAreaSqm.toFixed(0)} sqm${c.courtyardFormed ? ` (court: ${c.courtyardAreaSqm.toFixed(0)})` : ' (no court)'}`,
      },
      { label: 'Floors', value: `${c.floors} (${c.parkingFloors} parking)` },
      { label: 'Height', value: `${c.heightM.toFixed(1)} m` },
      { label: 'Units', value: c.parking.estimatedUnits !== null ? `~${c.parking.estimatedUnits}` : '-' },
    ];
  }
  return [
    { label: 'Podium footprint', value: `${b.podiumFootprintAreaSqm.toFixed(0)} sqm (${b.podiumFloors} fl)` },
    { label: 'Tower footprint', value: `${b.towerFootprintAreaSqm.toFixed(0)} sqm (${b.towerFloors} fl)` },
    { label: 'Total height', value: `${b.totalHeightM.toFixed(1)} m` },
    { label: 'Units', value: b.parking.estimatedUnits !== null ? `~${b.parking.estimatedUnits}` : '-' },
  ];
}

export function checklistFor(
  design: Design,
  a: ScenarioResult,
  b: PodiumTowerResult,
  c: CourtyardResult
): ChecklistItem[] {
  if (design === 'A') return a.checklist;
  if (design === 'C') return c.checklist;
  return b.checklist;
}

export function estimatedUnitsFor(
  design: Design,
  a: ScenarioResult,
  b: PodiumTowerResult,
  c: CourtyardResult
): number | null {
  if (design === 'A') return a.parking.estimatedUnits;
  if (design === 'C') return c.parking.estimatedUnits;
  return b.parking.estimatedUnits;
}

/** One row per design for the side-by-side comparison table - floor area,
 * floors, height, units, open space, and a pass/fail count, so a user can
 * scan all three designs at once instead of only ever seeing one at a time. */
export function comparisonRowsFor(a: ScenarioResult, b: PodiumTowerResult, c: CourtyardResult) {
  const passCount = (items: ChecklistItem[]) => {
    const checks = items.filter((i) => i.kind !== 'notice');
    return `${checks.filter((i) => i.pass).length}/${checks.length}`;
  };
  return [
    {
      design: 'A' as Design,
      name: 'Full-footprint tower',
      floorAreaSqm: a.totalFloorAreaSqm,
      floors: a.floors,
      heightM: a.heightM,
      units: a.parking.estimatedUnits,
      openSpaceSqm: a.openSpace.providedSqm,
      passCount: passCount(a.checklist),
    },
    {
      design: 'B' as Design,
      name: 'Podium + recessed tower',
      floorAreaSqm: b.totalFloorAreaSqm,
      floors: b.podiumFloors + b.towerFloors,
      heightM: b.totalHeightM,
      units: b.parking.estimatedUnits,
      openSpaceSqm: b.openSpace.providedAtGradeSqm,
      passCount: passCount(b.checklist),
    },
    {
      design: 'C' as Design,
      name: 'Courtyard / L-block',
      floorAreaSqm: c.totalFloorAreaSqm,
      floors: c.floors,
      heightM: c.heightM,
      units: c.parking.estimatedUnits,
      openSpaceSqm: c.openSpace.providedSqm,
      passCount: passCount(c.checklist),
    },
  ];
}

/** Edges of a (closed) polygon ring, each with its endpoints and length in meters. */
export function plotEdges(plot: Feature<Polygon>): { index: number; lengthM: number }[] {
  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  return Array.from({ length: edgeCount }, (_, i) => ({
    index: i,
    lengthM: turf.distance(turf.point(ring[i]), turf.point(ring[i + 1]), { units: 'kilometers' }) * 1000,
  }));
}

export function roadEdgeFeatures(plot: Feature<Polygon>, mainIndices: number[], secondaryIndices: number[]) {
  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  const main = mainIndices
    .filter((i) => i >= 0 && i < edgeCount)
    .map((i) => turf.lineString([ring[i], ring[i + 1]], { group: 'main' }));
  const secondary = secondaryIndices
    .filter((i) => i >= 0 && i < edgeCount)
    .map((i) => turf.lineString([ring[i], ring[i + 1]], { group: 'secondary' }));
  return [...main, ...secondary];
}

/**
 * A numbered label point at each edge's midpoint, color-coded the same as
 * roadEdgeFeatures (red=main, orange=secondary, white=unassigned/neighbor) -
 * drawn directly on the map so "Edge 3" in the side list can be matched to
 * the physical edge on screen without guessing, which the side list alone
 * can't do.
 */
export function edgeLabelFeatures(plot: Feature<Polygon>, mainIndices: number[], secondaryIndices: number[]) {
  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  return Array.from({ length: edgeCount }, (_, i) => {
    const group = mainIndices.includes(i) ? 'main' : secondaryIndices.includes(i) ? 'secondary' : 'neighbor';
    const mid = turf.midpoint(turf.point(ring[i]), turf.point(ring[i + 1]));
    mid.properties = { label: String(i + 1), group };
    return mid;
  });
}

/**
 * Loads a plot into Terra Draw's own store as a selected, editable feature -
 * without this, a polygon only becomes draggable/editable once the user
 * explicitly draws one from scratch via the polygon tool. The default site
 * was never added this way, so it could never be dragged or have its
 * vertices moved - only a freshly hand-drawn plot could. Used both on initial
 * mount and after "Reset to default", so the default site is always
 * draggable, not just a user-drawn replacement for it.
 */
export function loadPlotIntoDraw(draw: TerraDraw, plot: Feature<Polygon>): string | number | null {
  // Round to the adapter's own coordinatePrecision - a geodesic-math-derived
  // plot can carry 14+ decimal places, which addFeatures rejects outright
  // ("Feature has coordinates with excessive precision").
  const round = (n: number) => Number(n.toFixed(TERRA_DRAW_COORDINATE_PRECISION));
  const roundedRing = plot.geometry.coordinates[0].map(([lng, lat]) => [round(lng), round(lat)]);
  const results = draw.addFeatures([
    {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [roundedRing] },
      properties: { mode: 'polygon' },
    } as any,
  ]);
  if (!results[0]?.valid) return null;
  const snapshot = draw.getSnapshot();
  const added = snapshot[snapshot.length - 1];
  if (!added || added.id === undefined) return null;
  draw.selectFeature(added.id);
  return added.id;
}

/**
 * Terra Draw's own `select` mode fires a 'change' (and sometimes 'finish')
 * event for purely internal bookkeeping - e.g. re-selecting an already-loaded
 * feature to add its drag handles - with no actual coordinate change at all.
 * Treating every such event as "the user edited this shape" was flagging the
 * plot as user-edited (switching "Draw your own plot" to "Redraw plot", the
 * footer to "Custom/edited plot", etc.) just from entering courtyard-edit
 * mode, with no drag ever touching the plot. Comparing rounded coordinates
 * (same precision Terra Draw itself stores) tells a real edit apart from a
 * same-shape reselect.
 */
export function polygonCoordsEqual(a: Feature<Polygon>, b: Feature<Polygon>): boolean {
  const round = (n: number) => Number(n.toFixed(TERRA_DRAW_COORDINATE_PRECISION));
  const ringOf = (f: Feature<Polygon>) => f.geometry.coordinates[0].map(([lng, lat]) => [round(lng), round(lat)]);
  return JSON.stringify(ringOf(a)) === JSON.stringify(ringOf(b));
}
