import * as turf from '@turf/turf';
import type { Feature, Polygon } from 'geojson';
import { polygonAreaSqm } from './envelope';

export const MIN_PLOT_VERTICES = 3;
export const MIN_PLOT_AREA_SQM = 50;
export const MAX_PLOT_AREA_SQM = 200_000;

export interface PlotValidationResult {
  valid: boolean;
  reason?: string;
}

/**
 * Gate for any plot shape before it reaches the geometry/rules pipeline - a
 * reviewer "trying to break it" will draw a bowtie, a 3-point sliver, or
 * near-duplicate points, all of which can make turf's own intersect/
 * difference calls throw or return nonsense deep inside insetPolygonVariable.
 * Checked here BEFORE any of that runs, so a bad shape is rejected with a
 * plain reason and the last valid plot/result is kept, rather than letting
 * the pipeline run on it and hoping the geometry engine survives.
 */
export function validatePlot(plot: Feature<Polygon>): PlotValidationResult {
  const ring = plot.geometry.coordinates[0];
  if (!ring || ring.length < MIN_PLOT_VERTICES + 1) {
    return { valid: false, reason: `A plot needs at least ${MIN_PLOT_VERTICES} corners.` };
  }

  // A closed ring's last point must repeat the first - not something a user
  // can get wrong via the UI, but a defensive check against any caller that
  // hands this function a malformed ring directly (e.g. a fuzz test).
  const [firstLng, firstLat] = ring[0];
  const [lastLng, lastLat] = ring[ring.length - 1];
  if (firstLng !== lastLng || firstLat !== lastLat) {
    return { valid: false, reason: 'Plot outline is not a closed shape.' };
  }

  let kinks: ReturnType<typeof turf.kinks>;
  try {
    kinks = turf.kinks(plot);
  } catch {
    return { valid: false, reason: 'Plot outline could not be checked for self-intersection.' };
  }
  if (kinks.features.length > 0) {
    return { valid: false, reason: 'Plot outline crosses itself - edges cannot cross.' };
  }

  let areaSqm: number;
  try {
    areaSqm = polygonAreaSqm(plot);
  } catch {
    return { valid: false, reason: 'Plot area could not be computed.' };
  }
  if (!Number.isFinite(areaSqm) || areaSqm <= 0) {
    return { valid: false, reason: 'Plot has no measurable area.' };
  }
  if (areaSqm < MIN_PLOT_AREA_SQM) {
    return { valid: false, reason: `Plot is too small (minimum ${MIN_PLOT_AREA_SQM} sqm).` };
  }
  if (areaSqm > MAX_PLOT_AREA_SQM) {
    return { valid: false, reason: `Plot is too large (maximum ${MAX_PLOT_AREA_SQM.toLocaleString()} sqm).` };
  }

  return { valid: true };
}

/**
 * Lighter-weight than validatePlot() - the courtyard doesn't need its own
 * min/max area bounds (scenarioC.ts already degrades gracefully when a
 * user-edited court turns out too small or extends outside the footprint:
 * it clips to the footprint and falls back to "no court" rather than
 * crash), it just needs to actually BE a closed, non-self-intersecting
 * shape before scenarioC.ts tries to clip/difference it.
 */
export function validateCourtyardShape(courtyard: Feature<Polygon>): PlotValidationResult {
  const ring = courtyard.geometry.coordinates[0];
  if (!ring || ring.length < MIN_PLOT_VERTICES + 1) {
    return { valid: false, reason: `A courtyard needs at least ${MIN_PLOT_VERTICES} corners.` };
  }
  const [firstLng, firstLat] = ring[0];
  const [lastLng, lastLat] = ring[ring.length - 1];
  if (firstLng !== lastLng || firstLat !== lastLat) {
    return { valid: false, reason: 'Courtyard outline is not a closed shape.' };
  }
  let kinks: ReturnType<typeof turf.kinks>;
  try {
    kinks = turf.kinks(courtyard);
  } catch {
    return { valid: false, reason: 'Courtyard outline could not be checked for self-intersection.' };
  }
  if (kinks.features.length > 0) {
    return { valid: false, reason: 'Courtyard outline crosses itself - edges cannot cross.' };
  }
  return { valid: true };
}

/**
 * Without at least one road-facing edge, ข้อ 49's opposite-road height cap
 * has nothing to measure against and silently reports an unlimited allowed
 * height (confirmed: slopedHeightBandsMultiRoad returns capHeightM: Infinity
 * when every road group is empty) - not a crash, but a trivially wrong,
 * exploitable result. Required as its own check since it's about the
 * road-edge SELECTION, not the plot geometry itself.
 */
export function validateRoadSelection(
  roadFacingEdgeIndices: number[],
  secondaryRoadFacingEdgeIndices: number[]
): PlotValidationResult {
  if (roadFacingEdgeIndices.length === 0 && secondaryRoadFacingEdgeIndices.length === 0) {
    return { valid: false, reason: 'At least one edge must be marked as facing a road (Main or Soi).' };
  }
  return { valid: true };
}
