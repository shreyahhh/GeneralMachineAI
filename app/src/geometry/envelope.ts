import * as turf from '@turf/turf';
import type { Feature, MultiPolygon, Polygon, Position } from 'geojson';

// turf.area genuinely accepts a MultiPolygon (or a Polygon with holes, which
// it nets out correctly) - widened to match, needed for Design C's
// perimeter-block (polygon-with-hole, occasionally MultiPolygon) footprint.
export function polygonAreaSqm(polygon: Feature<Polygon | MultiPolygon> | Polygon | MultiPolygon): number {
  return turf.area(polygon as any);
}

function ringCoords(polygon: Feature<Polygon> | Polygon): Position[] {
  const poly = 'geometry' in polygon ? polygon.geometry : polygon;
  return poly.coordinates[0];
}

/** Length in meters of plot ring edge i (from vertex i to vertex i+1). */
export function edgeLengthM(ring: Position[], i: number): number {
  return turf.distance(turf.point(ring[i]), turf.point(ring[i + 1]), { units: 'kilometers' }) * 1000;
}

/** The longest single edge among the given indices, measured on the plot's
 * real boundary (not a setback-inset footprint) - used for MR33 ข้อ 2's
 * >=12m road-frontage-length requirement. */
export function longestEdgeLengthM(ring: Position[], edgeIndices: number[]): number {
  const edgeCount = ring.length - 1;
  return edgeIndices
    .filter((i) => i >= 0 && i < edgeCount)
    .reduce((longest, i) => Math.max(longest, edgeLengthM(ring, i)), 0);
}

function isClockwise(ring: Position[]): boolean {
  return turf.booleanClockwise(turf.lineString(ring));
}

/**
 * Inward offset of a (possibly non-rectangular) polygon with a DIFFERENT setback
 * distance per edge. Built by shifting each edge inward along its interior normal,
 * extending it into a half-plane, and intersecting all half-planes together.
 *
 * Known limitation (v1): this is the "half-plane intersection" method, not a full
 * straight-skeleton. It is correct for convex polygons and for mildly non-convex
 * ones; a polygon with deep reflex corners relative to its setback distances can
 * produce an incorrect (self-intersecting or over/under-sized) result. Good enough
 * for a v1 massing tool; flagged in docs/decisions.md as a thing to harden later.
 *
 * @param setbacksByEdge setback in meters for edge i (from vertex i to vertex i+1).
 *   Must have one entry per edge (ring.length - 1, since the ring is closed).
 */
export function insetPolygonVariable(
  polygon: Feature<Polygon> | Polygon,
  setbacksByEdge: number[]
): Feature<Polygon> | null {
  const ring = ringCoords(polygon);
  const edgeCount = ring.length - 1;
  if (setbacksByEdge.length !== edgeCount) {
    throw new Error(
      `setbacksByEdge must have ${edgeCount} entries (one per edge), got ${setbacksByEdge.length}`
    );
  }

  const clockwise = isClockwise(ring);
  // for a CCW ring, the interior normal of an edge points 90deg clockwise of
  // the edge's direction of travel (i.e. bearing - 90). For a CW ring, it's the mirror.
  const normalOffsetDeg = clockwise ? 90 : -90;

  const far = 5000; // meters - long enough to extend every half-plane well past the plot

  let halfPlanes: Feature<Polygon>[] = [];

  for (let i = 0; i < edgeCount; i++) {
    const a = ring[i];
    const b = ring[i + 1];
    const setbackM = setbacksByEdge[i];

    // Two near-duplicate points (a user-drawn plot with an accidental
    // double-click, or a fuzzed/degenerate test polygon) give turf.bearing a
    // near-zero-length edge - still a finite number in practice, but this
    // guards the case it isn't, rather than letting a NaN bearing silently
    // propagate into every downstream translate/half-plane call.
    const edgeBearingRaw = turf.bearing(turf.point(a), turf.point(b));
    const edgeBearing = Number.isFinite(edgeBearingRaw) ? edgeBearingRaw : 0;
    const inwardBearing = edgeBearing + normalOffsetDeg;

    const aShifted = turf.transformTranslate(turf.point(a), setbackM, inwardBearing, {
      units: 'meters',
    }).geometry.coordinates;
    const bShifted = turf.transformTranslate(turf.point(b), setbackM, inwardBearing, {
      units: 'meters',
    }).geometry.coordinates;

    // extend the shifted edge far in both directions along its own line
    const aExt = turf.transformTranslate(turf.point(aShifted), far, edgeBearing + 180, {
      units: 'meters',
    }).geometry.coordinates;
    const bExt = turf.transformTranslate(turf.point(bShifted), far, edgeBearing, {
      units: 'meters',
    }).geometry.coordinates;

    // build a huge quadrilateral covering the full interior half-plane of this shifted edge
    const aFar = turf.transformTranslate(turf.point(aExt), far, inwardBearing, {
      units: 'meters',
    }).geometry.coordinates;
    const bFar = turf.transformTranslate(turf.point(bExt), far, inwardBearing, {
      units: 'meters',
    }).geometry.coordinates;

    const halfPlane = turf.polygon([[aExt, bExt, bFar, aFar, aExt]]);
    halfPlanes.push(halfPlane);
  }

  // turf.intersect (via polyclip-ts) can THROW on a degenerate/self-intersecting
  // input - a bowtie plot, a near-duplicate-point edge, an inset deep enough
  // to fold a thin footprint over itself - rather than returning null the way
  // the rest of this function's degenerate-result handling expects. Caught
  // here so a pathological plot shape degrades to "no footprint" instead of
  // crashing the whole evaluation; validatePlot() rejects the worst offenders
  // (self-intersecting, too-small) before they ever reach this function, but
  // this is the last line of defense for anything that still slips through.
  const safeIntersectPair = (a: Feature<Polygon>, b: Feature<Polygon>): Feature<Polygon> | null => {
    try {
      return (turf.intersect(turf.featureCollection([a, b])) as Feature<Polygon> | null) ?? null;
    } catch {
      return null;
    }
  };

  let result: Feature<Polygon> | null = halfPlanes[0] ?? null;
  for (let i = 1; i < halfPlanes.length && result; i++) {
    result = safeIntersectPair(result, halfPlanes[i]);
  }

  if (!result) return null;

  // clip to the original plot too, in case the half-plane method over-extends anywhere
  return safeIntersectPair(result, polygon as Feature<Polygon>);
}

/** Same setback on every edge - the common case before per-edge frontage data exists. */
export function insetPolygonUniform(
  polygon: Feature<Polygon> | Polygon,
  setbackM: number
): Feature<Polygon> | null {
  const edgeCount = ringCoords(polygon).length - 1;
  return insetPolygonVariable(polygon, new Array(edgeCount).fill(setbackM));
}

/**
 * Shrinks a polygon with an additional UNIFORM inward buffer (on top of whatever
 * setback-inset it already is) until its area is close to `targetAreaSqm`, via
 * binary search on the buffer distance. Used when the setback-compliant footprint
 * is still too large to leave the required open space on a small/tight plot -
 * the real-world move is a slimmer footprint with more floors, not a code violation.
 * Returns the original polygon unchanged if it is already at or under the target.
 */
export function shrinkToArea(
  polygon: Feature<Polygon>,
  targetAreaSqm: number,
  maxIterations = 25
): Feature<Polygon> | null {
  const currentArea = polygonAreaSqm(polygon);
  if (currentArea <= targetAreaSqm) return polygon;

  let lo = 0;
  let hi = Math.sqrt(currentArea); // generous upper bound on extra shrink distance (m)
  let best: Feature<Polygon> | null = polygon;

  for (let i = 0; i < maxIterations; i++) {
    const mid = (lo + hi) / 2;
    let candidate: Feature<Polygon> | null;
    try {
      candidate = (turf.buffer(polygon, -mid / 1000, { units: 'kilometers' }) as Feature<Polygon> | null) ?? null;
    } catch {
      candidate = null;
    }
    const area = candidate ? polygonAreaSqm(candidate) : 0;

    if (!candidate || area === 0) {
      hi = mid; // shrunk too far already
      continue;
    }
    best = candidate;
    if (Math.abs(area - targetAreaSqm) / targetAreaSqm < 0.01) break;
    if (area > targetAreaSqm) lo = mid;
    else hi = mid;
  }

  return best;
}

/**
 * Moves the vertex at the far end of edge `edgeIndex` (from vertex i to i+1)
 * so that edge becomes exactly `newLengthM` long, keeping its bearing from
 * vertex i unchanged - lets a user type an exact length for one side of a
 * plot instead of only being able to drag it imprecisely on a small map.
 * This reshapes the polygon the same way dragging that corner would: the
 * NEXT edge's length/bearing changes too, since it shares the moved vertex.
 *
 * Returns the original polygon unchanged if edgeIndex is out of range or the
 * requested length isn't a sane positive number.
 */
export function setEdgeLengthM(
  plot: Feature<Polygon>,
  edgeIndex: number,
  newLengthM: number
): Feature<Polygon> {
  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  if (edgeIndex < 0 || edgeIndex >= edgeCount) return plot;
  if (!Number.isFinite(newLengthM) || newLengthM <= 0) return plot;

  const a = ring[edgeIndex];
  const b = ring[edgeIndex + 1];
  const bearing = turf.bearing(turf.point(a), turf.point(b));
  const movedVertex = turf.transformTranslate(turf.point(a), newLengthM, bearing, {
    units: 'meters',
  }).geometry.coordinates;

  // The vertex being moved is at array index edgeIndex+1 - unless that wraps
  // past the last unique vertex back to the first one, in which case the
  // ring's closing duplicate (the final array entry) must move too, or the
  // ring would no longer close.
  const movedVertexIndex = (edgeIndex + 1) % edgeCount;
  const newRing = ring.map((pt, i) => {
    if (i === movedVertexIndex) return movedVertex;
    if (movedVertexIndex === 0 && i === edgeCount) return movedVertex;
    return pt;
  });

  return {
    ...plot,
    geometry: { ...plot.geometry, coordinates: [newRing] },
  };
}

export function maxFloorsForHeight(allowedHeightM: number, floorToFloorM = 3.2): number {
  return Math.max(0, Math.floor(allowedHeightM / floorToFloorM));
}

export function floorsFromFloorArea(maxTotalFloorAreaSqm: number, footprintAreaSqm: number): number {
  if (footprintAreaSqm <= 0) return 0;
  return Math.max(0, Math.floor(maxTotalFloorAreaSqm / footprintAreaSqm));
}

// Same as floorsFromFloorArea, but never collapses to 0 floors when there's a
// real (non-zero) footprint to build on. A FAR budget smaller than one
// floor's footprint area is a legitimate scenario (e.g. MR33's frontage-gate
// cap on a very large plot) - the honest response is 1 floor that then fails
// the FAR/height checks downstream, not a vacuous 0-floor "building" that
// trivially passes every checklist line.
export function floorsFromFloorAreaAtLeastOne(maxTotalFloorAreaSqm: number, footprintAreaSqm: number): number {
  if (footprintAreaSqm <= 0) return 0;
  return Math.max(1, floorsFromFloorArea(maxTotalFloorAreaSqm, footprintAreaSqm));
}
