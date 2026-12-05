import * as turf from '@turf/turf';
import type { Feature, Polygon, MultiPolygon } from 'geojson';
import { insetPolygonVariable, polygonAreaSqm } from './envelope';
import { allowedHeightByOppositeRoad } from '../rules/engine';

export interface HeightBand {
  footprint: Feature<Polygon | MultiPolygon>;
  capHeightM: number;
}

/**
 * turf.difference (via polyclip-ts) can THROW on a degenerate/self-intersecting
 * input ring - e.g. an inset deep enough relative to a thin footprint's own
 * remaining depth - rather than returning null the way the rest of this file's
 * degenerate-result handling expects. Wrapping it here means a hard-to-predict
 * geometry edge case (a user-drawn plot, an unusual road-edge selection, a
 * narrow recessed tower) degrades to "treat as one undivided band" instead of
 * crashing the whole evaluation.
 */
function safeDifference(
  a: Feature<Polygon | MultiPolygon>,
  b: Feature<Polygon | MultiPolygon>
): Feature<Polygon | MultiPolygon> | null {
  try {
    return (turf.difference(turf.featureCollection([a, b])) as Feature<Polygon | MultiPolygon>) ?? null;
  } catch {
    return null;
  }
}

function safeIntersect(
  a: Feature<Polygon | MultiPolygon>,
  b: Feature<Polygon | MultiPolygon>
): Feature<Polygon | MultiPolygon> | null {
  try {
    return (turf.intersect(turf.featureCollection([a, b])) as Feature<Polygon | MultiPolygon>) ?? null;
  } catch {
    return null;
  }
}

/**
 * Bylaw 2544 ข้อ 49: height at ANY point of the building <= 2x the horizontal
 * distance from that point to the far curb of the nearest public road. This
 * is a SLOPED constraint (the allowed envelope rises as you move away from
 * the road), not the single flat number the tool used before - that number
 * was only ever correct for the single worst-case point right at the road
 * edge, and nothing rendered the slope itself.
 *
 * Approximated here as a stepped ziggurat: slice the footprint into
 * `bandCount` strips at increasing distance from the road-facing edges, via
 * an additional inward offset applied ONLY to those edges (neighbor edges
 * are untouched, since ข้อ 49 only measures against a public road). Each
 * strip is capped at the height the rule allows at its own near-road edge -
 * the most conservative (lowest) point within that strip, so every point in
 * the strip is actually compliant, not just its deepest point.
 *
 * Every inset is computed directly from the ORIGINAL `footprint`, not from a
 * previously-clipped band, specifically so the road-facing edge indices stay
 * valid throughout (insetPolygonVariable's half-plane clipping can change a
 * polygon's edge topology, so re-insetting an already-inset result would
 * silently re-target the wrong edges on the second pass).
 */
export function slopedHeightBands(
  footprint: Feature<Polygon>,
  roadFacingEdgeIndices: number[],
  roadSetbackM: number,
  roadRowWidthM: number,
  proposedHeightM: number,
  bandCount = 4
): HeightBand[] {
  const flatCapHeightM = allowedHeightByOppositeRoad(roadSetbackM + roadRowWidthM);

  if (roadFacingEdgeIndices.length === 0) {
    // ข้อ 49 only measures distance to a public road - with none selected as
    // road-facing, nothing here constrains height (other rules still might).
    return [{ footprint, capHeightM: Infinity }];
  }

  // How much further in from the road edge the proposed height needs to go
  // before the sloped cap already clears it - beyond that point, stepping
  // further would just produce redundant flat bands.
  const extraToClearM = proposedHeightM / 2 - roadSetbackM - roadRowWidthM;
  if (extraToClearM <= 0) {
    // The whole footprint already clears the cap even right at the road
    // edge - the design doesn't bind against this rule anywhere, so one
    // flat band (at the most conservative, nearest-road cap) is accurate.
    return [{ footprint, capHeightM: flatCapHeightM }];
  }

  const edgeCount = footprint.geometry.coordinates[0].length - 1;
  const insetFromOriginal = (extraM: number): Feature<Polygon> | null => {
    if (extraM <= 0) return footprint;
    const setbacks = Array.from({ length: edgeCount }, (_, e) =>
      roadFacingEdgeIndices.includes(e) ? extraM : 0
    );
    return insetPolygonVariable(footprint, setbacks);
  };

  const bands: HeightBand[] = [];
  let outer: Feature<Polygon> | null = footprint;
  for (let i = 0; i < bandCount; i++) {
    if (!outer || polygonAreaSqm(outer) <= 0) break;

    const extraAtOuterEdge = (extraToClearM * i) / bandCount;
    const capHeightM = allowedHeightByOppositeRoad(roadSetbackM + roadRowWidthM + extraAtOuterEdge);

    const isLastBand = i === bandCount - 1;
    const inner = isLastBand ? null : insetFromOriginal((extraToClearM * (i + 1)) / bandCount);

    if (!inner || polygonAreaSqm(inner) <= 0) {
      bands.push({ footprint: outer, capHeightM });
      break;
    }

    const band = safeDifference(outer, inner);
    if (band) {
      bands.push({ footprint: band, capHeightM });
    } else {
      // degenerate subtraction (self-intersecting ring, or turf threw) - stop
      // stepping further and report what we have as the last band rather than
      // losing this area from the envelope entirely or crashing.
      bands.push({ footprint: outer, capHeightM });
      break;
    }
    outer = inner;
  }

  return bands.length > 0 ? bands : [{ footprint, capHeightM: flatCapHeightM }];
}

/** The lowest (most restrictive) cap across all bands - the real binding ceiling for a uniform design height. */
export function worstBandCapHeightM(bands: HeightBand[]): number {
  return bands.reduce((min, b) => Math.min(min, b.capHeightM), Infinity);
}

export interface RoadGroup {
  edgeIndices: number[];
  setbackM: number;
  rowWidthM: number;
}

/**
 * Multi-road version of slopedHeightBands, for a plot that fronts more than
 * one public road at once (e.g. a through lot running from a main road to a
 * soi behind it). Bylaw 2544 ข้อ 49 uses whichever road is NEAREST at each
 * point, which for a through lot means the envelope runs high near the wide
 * road and steps down toward the narrow one.
 *
 * Approximated as a one-time split of the footprint into per-road "nearest
 * zones" at the geodesic midline between each group's edges (half the
 * distance between the two roads' representative points, minus that group's
 * own setback), then the proven single-road slopedHeightBands() is reused
 * independently inside each zone. This is exact for two roughly-parallel
 * opposite edges - the common through-lot case this was built for - and a
 * documented scoped approximation for anything more exotic (an L-shaped or
 * 3-road corner lot would need a fuller Voronoi partition, not attempted
 * here; it falls back to treating the zones independently rather than
 * crashing).
 */
export function slopedHeightBandsMultiRoad(
  footprint: Feature<Polygon>,
  roadGroups: RoadGroup[],
  proposedHeightM: number,
  bandCount = 4
): HeightBand[] {
  const groups = roadGroups.filter((g) => g.edgeIndices.length > 0);
  if (groups.length === 0) return [{ footprint, capHeightM: Infinity }];
  if (groups.length === 1) {
    const g = groups[0];
    return slopedHeightBands(footprint, g.edgeIndices, g.setbackM, g.rowWidthM, proposedHeightM, bandCount);
  }

  const ring = footprint.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  // g.edgeIndices are the ORIGINAL plot's road-facing edge indices, but this
  // is the (already-inset) footprint's own ring - insetPolygonVariable's
  // half-plane intersection can change a polygon's vertex/edge count for an
  // irregular (e.g. concave) plot, so an index valid on the original plot
  // can be out of range here (confirmed via fuzzing: ring[i] was undefined,
  // throwing "coordinates is required" deep in turf.point). Filtering to
  // in-range indices, with the footprint's own centroid as a fallback when
  // none remain, keeps this a graceful approximation instead of a crash -
  // consistent with this function's own documented scoped-approximation
  // status for anything other than the simple two-parallel-road case.
  const groupMidpoint = (edgeIndices: number[]): [number, number] => {
    const validIndices = edgeIndices.filter((i) => i >= 0 && i < edgeCount);
    if (validIndices.length === 0) {
      return turf.center(footprint).geometry.coordinates as [number, number];
    }
    const pts = validIndices.map((i) => turf.midpoint(turf.point(ring[i]), turf.point(ring[i + 1])));
    return turf.center(turf.featureCollection(pts)).geometry.coordinates as [number, number];
  };

  let remaining: Feature<Polygon> | null = footprint;
  const allBands: HeightBand[] = [];

  for (let gi = 0; gi < groups.length; gi++) {
    if (!remaining || polygonAreaSqm(remaining) <= 0) break;
    const g = groups[gi];
    const isLastGroup = gi === groups.length - 1;

    let zone: Feature<Polygon | MultiPolygon> = remaining;
    if (!isLastGroup) {
      const myMid = groupMidpoint(g.edgeIndices);
      const otherDistancesM = groups
        .filter((_, j) => j !== gi)
        .map(
          (og) => turf.distance(turf.point(myMid), turf.point(groupMidpoint(og.edgeIndices)), { units: 'kilometers' }) * 1000
        );
      const depthToNearestOtherM = Math.min(...otherDistancesM);
      // depthToNearestOtherM is already measured between FOOTPRINT edge
      // midpoints (post-setback), so half of it is already the correct
      // distance from this footprint edge to the true midline - no further
      // setback subtraction here. An earlier version subtracted g.setbackM
      // again, double-counting it and skewing the split toward the other
      // road's zone by one setback-width; this didn't change any reported
      // height/floor/pass-fail number (per-zone caps are computed from
      // setback+road-width directly, independent of zone area), but it put
      // the rendered 3D step in the wrong place, contradicting this
      // function's own "exact for two parallel opposite edges" claim.
      const splitExtraM = Math.max(0, depthToNearestOtherM / 2);

      const setbacks = Array.from({ length: edgeCount }, (_, e) => (g.edgeIndices.includes(e) ? splitExtraM : 0));
      const beyondMyZone = insetPolygonVariable(footprint, setbacks);

      if (beyondMyZone && polygonAreaSqm(beyondMyZone) > 0) {
        zone = safeDifference(remaining, beyondMyZone) ?? remaining;
        remaining = (safeIntersect(beyondMyZone, remaining) as Feature<Polygon> | null) ?? null;
      } else {
        remaining = null; // nothing left beyond this group's zone - it claims everything remaining
      }
    } else {
      remaining = null;
    }

    if (zone && polygonAreaSqm(zone as Feature<Polygon>) > 0) {
      if (zone.geometry.type === 'Polygon') {
        allBands.push(...slopedHeightBands(zone as Feature<Polygon>, g.edgeIndices, g.setbackM, g.rowWidthM, proposedHeightM, bandCount));
      } else {
        // A MultiPolygon zone (split produced disjoint pieces) - fall back to
        // one flat band at this group's own near-edge cap rather than risk
        // mis-reading a MultiPolygon's ring structure as a single Polygon's.
        allBands.push({ footprint: zone, capHeightM: allowedHeightByOppositeRoad(g.setbackM + g.rowWidthM) });
      }
    }
  }

  return allBands.length > 0 ? allBands : [{ footprint, capHeightM: Infinity }];
}
