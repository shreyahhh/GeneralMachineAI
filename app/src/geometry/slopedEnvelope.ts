import * as turf from '@turf/turf';
import type { Feature, Polygon, MultiPolygon, Position } from 'geojson';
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

/**
 * Perpendicular distance from `point` to the INFINITE line through edge (a, b),
 * not just the segment - a vertex far beyond the road-facing edge's own extent
 * (e.g. the far corner of a long frontage) still measures against that edge's
 * line, matching the half-plane convention insetPolygonVariable already uses
 * elsewhere in this file. Extends the edge `far` meters each way first so
 * turf.pointToLineDistance (which measures to the nearest point on the given
 * LineString, not a true infinite line) can't clamp to a segment endpoint.
 */
function perpendicularDistanceToEdgeLineM(point: Position, a: Position, b: Position): number {
  const edgeBearingRaw = turf.bearing(turf.point(a), turf.point(b));
  const edgeBearing = Number.isFinite(edgeBearingRaw) ? edgeBearingRaw : 0;
  const far = 5000; // meters - see insetPolygonVariable for the same convention
  const aExt = turf.transformTranslate(turf.point(a), far, edgeBearing + 180, { units: 'meters' }).geometry
    .coordinates;
  const bExt = turf.transformTranslate(turf.point(b), far, edgeBearing, { units: 'meters' }).geometry.coordinates;
  return turf.pointToLineDistance(turf.point(point), turf.lineString([aExt, bExt]), { units: 'meters' });
}

/**
 * The EXACT ข้อ 49 cap at every vertex of `footprint`, rather than the
 * stepped-band approximation above: for each vertex, the true rule is height
 * <= 2x the distance to the opposite curb of the NEAREST public road, which
 * for a vertex near road group g is g.setbackM + g.rowWidthM (edge to
 * opposite curb) plus that vertex's own perpendicular depth behind g's
 * road-facing edge. Taking the min across every road group at every vertex
 * (rather than pre-assigning each vertex to one group's zone, the way
 * slopedHeightBandsMultiRoad does for its stepped bands) means this is exact
 * for any number of roads/edges, not just the two-parallel-roads case the
 * zone-split is scoped to. Used to drive the continuous sloped mesh
 * (buildSlopedRoofMesh) - the stepped bands above remain the rendering
 * fallback and the source of truth for floor-count capping.
 */
export function vertexHeightCapsM(footprint: Feature<Polygon>, roadGroups: RoadGroup[]): number[] {
  const ring = footprint.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  const groups = roadGroups.filter((g) => g.edgeIndices.some((i) => i >= 0 && i < edgeCount));

  return ring.map((vertex) => {
    if (groups.length === 0) return Infinity;
    let worstForVertex = Infinity;
    for (const g of groups) {
      for (const edgeIdx of g.edgeIndices) {
        if (edgeIdx < 0 || edgeIdx >= edgeCount) continue;
        const depthBehindEdgeM = perpendicularDistanceToEdgeLineM(vertex, ring[edgeIdx], ring[edgeIdx + 1]);
        const capM = allowedHeightByOppositeRoad(g.setbackM + g.rowWidthM + depthBehindEdgeM);
        worstForVertex = Math.min(worstForVertex, capM);
      }
    }
    return worstForVertex;
  });
}

/** The lowest (most restrictive) per-vertex cap - the exact-model counterpart to worstBandCapHeightM. */
export function worstVertexCapHeightM(vertexCapsM: number[]): number {
  return vertexCapsM.reduce((min, c) => Math.min(min, c), Infinity);
}

export interface SlopedRoofMesh {
  /** Flat [lng, lat, heightM] triples, 3 per triangle (roof triangles first, then wall triangles). */
  positions: Float64Array;
  triangleCount: number;
  /** How many of triangleCount's triangles (from the start) are roof, not wall. */
  roofTriangleCount: number;
}

/**
 * Builds a continuous sloped-roof mesh for `footprint`: a roof surface whose
 * height at every ORIGINAL vertex is exactly its ข้อ 49 cap (clamped to the
 * proposed design height, so a design that clears the cap everywhere still
 * renders as the flat volume it actually is), plus vertical wall triangles
 * down to the ground so the roof reads as a solid massing, not a floating
 * surface. Triangulated via turf.tesselate (earcut) - for a simple polygon
 * (no self-intersection, no holes) this is documented to reuse the ring's own
 * vertices rather than inserting new ones, which is what lets each triangle
 * vertex be looked up directly against the per-vertex cap computed above
 * instead of needing to interpolate a height for a synthesized point.
 *
 * Returns null (rather than throwing) on anything this can't handle - an
 * exotic/degenerate footprint where tesselate produces an unexpected vertex,
 * or a tesselation failure - so the caller can fall back to the proven
 * stepped-band rendering. This is the ONLY entry point here meant to be
 * called from rendering code; the floor-count/FAR math never depends on it.
 *
 * `proposedHeightM` and the resulting roof heights are absolute - measured
 * from the plot's own grade, not from `baseHeightM` - since that's what ข้อ 49
 * itself measures against. `baseHeightM` only moves where the WALL triangles
 * start (0 for a volume that rises from the ground; a podium's own height for
 * a tower sitting on top of it), so a tower doesn't grow a second set of
 * walls down through the podium volume it's actually resting on.
 */
export function buildSlopedRoofMesh(
  footprint: Feature<Polygon>,
  roadGroups: RoadGroup[],
  proposedHeightM: number,
  baseHeightM = 0
): SlopedRoofMesh | null {
  try {
    const ring = footprint.geometry.coordinates[0];
    const caps = vertexHeightCapsM(footprint, roadGroups);
    const heightAt = new Map<string, number>();
    const keyOf = (p: Position) => `${p[0].toFixed(9)},${p[1].toFixed(9)}`;
    ring.forEach((p, i) => {
      const capM = caps[i];
      const effectiveM = Number.isFinite(capM) ? Math.min(proposedHeightM, capM) : proposedHeightM;
      heightAt.set(keyOf(p), Math.max(baseHeightM, effectiveM));
    });

    const heightOf = (p: Position): number => {
      const h = heightAt.get(keyOf(p));
      if (h === undefined) throw new Error('tesselate produced a vertex not on the original ring');
      return h;
    };

    const triangles = turf.tesselate(footprint);
    if (!triangles.features.length) return null;

    const roofCount = triangles.features.length;
    const wallEdgeCount = ring.length - 1;
    const totalTriangles = roofCount + wallEdgeCount * 2;
    const positions = new Float64Array(totalTriangles * 3 * 3);
    let o = 0;
    const push = (p: Position, heightM: number) => {
      positions[o++] = p[0];
      positions[o++] = p[1];
      positions[o++] = heightM;
    };

    for (const tri of triangles.features) {
      const [a, b, c] = tri.geometry.coordinates[0];
      push(a, heightOf(a));
      push(b, heightOf(b));
      push(c, heightOf(c));
    }

    for (let i = 0; i < wallEdgeCount; i++) {
      const a = ring[i];
      const b = ring[i + 1];
      const aH = heightOf(a);
      const bH = heightOf(b);
      // two triangles forming the (generally non-planar, since aH != bH is
      // the common case) quad from baseHeightM up to the sloped roof edge
      push(a, baseHeightM);
      push(b, baseHeightM);
      push(b, bH);
      push(a, baseHeightM);
      push(b, bH);
      push(a, aH);
    }

    return { positions, triangleCount: totalTriangles, roofTriangleCount: roofCount };
  } catch {
    return null;
  }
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
