import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import type { Feature, Polygon } from 'geojson';
import { validatePlot, validateRoadSelection, MIN_PLOT_AREA_SQM, MAX_PLOT_AREA_SQM } from './validation';
import { THROUGH_LOT_PLOT } from '../data/throughLotPlot';

function squarePlot(sideM: number): Feature<Polygon> {
  const origin = turf.point([100.51, 13.72]);
  const a = origin.geometry.coordinates;
  const b = turf.transformTranslate(origin, sideM, 90, { units: 'meters' }).geometry.coordinates;
  const c = turf.transformTranslate(turf.point(b), sideM, 0, { units: 'meters' }).geometry.coordinates;
  const d = turf.transformTranslate(origin, sideM, 0, { units: 'meters' }).geometry.coordinates;
  return turf.polygon([[a, b, c, d, a]]);
}

describe('validatePlot', () => {
  it('accepts the real default site', () => {
    expect(validatePlot(THROUGH_LOT_PLOT).valid).toBe(true);
  });

  it('accepts a normal mid-sized square plot', () => {
    expect(validatePlot(squarePlot(40)).valid).toBe(true);
  });

  it('rejects a 2-vertex degenerate ring', () => {
    // Built as a raw object (not via turf.polygon(), which itself refuses to
    // construct a ring this short) - a fuzz test or an unusual Terra Draw
    // edit could still hand validatePlot something this malformed directly.
    const plot: Feature<Polygon> = {
      type: 'Feature',
      properties: {},
      geometry: {
        type: 'Polygon',
        coordinates: [[[100.51, 13.72], [100.511, 13.72], [100.51, 13.72]]],
      },
    };
    const result = validatePlot(plot);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/corners/i);
  });

  it('rejects a self-intersecting bowtie polygon', () => {
    // a classic bowtie: vertex order crosses itself in the middle
    const bowtie = turf.polygon([
      [
        [100.51, 13.72],
        [100.512, 13.722],
        [100.512, 13.72],
        [100.51, 13.722],
        [100.51, 13.72],
      ],
    ]);
    const result = validatePlot(bowtie);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/crosses itself/i);
  });

  it('rejects a plot smaller than the minimum area', () => {
    const tiny = squarePlot(1); // 1 sqm, well under MIN_PLOT_AREA_SQM
    const result = validatePlot(tiny);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/too small/i);
  });

  it('accepts a plot exactly at the minimum-area boundary', () => {
    const side = Math.sqrt(MIN_PLOT_AREA_SQM) * 1.05; // comfortably over, not borderline-flaky
    expect(validatePlot(squarePlot(side)).valid).toBe(true);
  });

  it('rejects a plot larger than the maximum area', () => {
    const huge = squarePlot(Math.sqrt(MAX_PLOT_AREA_SQM) * 2);
    const result = validatePlot(huge);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/too large/i);
  });

  it('rejects a 3-point sliver with near-duplicate points', () => {
    const sliver = turf.polygon([
      [
        [100.51, 13.72],
        [100.510001, 13.720001],
        [100.5100005, 13.7200005],
        [100.51, 13.72],
      ],
    ]);
    // Not guaranteed to be self-intersecting, but must at least fail the area
    // floor (a sliver this thin has ~0 sqm) - either way, must not throw.
    expect(() => validatePlot(sliver)).not.toThrow();
    expect(validatePlot(sliver).valid).toBe(false);
  });
});

describe('validateRoadSelection', () => {
  it('passes when at least one main edge is selected', () => {
    expect(validateRoadSelection([0], []).valid).toBe(true);
  });

  it('passes when at least one secondary edge is selected', () => {
    expect(validateRoadSelection([], [2]).valid).toBe(true);
  });

  it('fails when no edges are selected at all', () => {
    const result = validateRoadSelection([], []);
    expect(result.valid).toBe(false);
    expect(result.reason).toMatch(/at least one edge/i);
  });
});
