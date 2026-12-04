import * as turf from '@turf/turf';
import type { Feature, Polygon, MultiPolygon } from 'geojson';
import { insetPolygonVariable, polygonAreaSqm } from './envelope';
import { allowedHeightByOppositeRoad } from '../rules/engine';

export interface HeightBand {
  footprint: Feature<Polygon | MultiPolygon>;
  capHeightM: number;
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

    const band = turf.difference(turf.featureCollection([outer, inner]));
    if (band) bands.push({ footprint: band, capHeightM });
    outer = inner;
  }

  return bands.length > 0 ? bands : [{ footprint, capHeightM: flatCapHeightM }];
}

/** The lowest (most restrictive) cap across all bands - the real binding ceiling for a uniform design height. */
export function worstBandCapHeightM(bands: HeightBand[]): number {
  return bands.reduce((min, b) => Math.min(min, b.capHeightM), Infinity);
}
