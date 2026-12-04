import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import { polygonAreaSqm } from './envelope';
import { slopedHeightBands, slopedHeightBandsMultiRoad, worstBandCapHeightM } from './slopedEnvelope';

const SITE_LON = 100.5106;
const SITE_LAT = 13.7196;

function squareMeters(sideM: number, lon = SITE_LON, lat = SITE_LAT) {
  const center = turf.point([lon, lat]);
  const halfDiag = (sideM * Math.SQRT2) / 2;
  const corner = (bearing: number) =>
    turf.transformTranslate(center, halfDiag, bearing, { units: 'meters' }).geometry.coordinates;
  const ne = corner(45);
  const se = corner(135);
  const sw = corner(225);
  const nw = corner(315);
  return turf.polygon([[ne, se, sw, nw, ne]]);
}

describe('slopedHeightBands', () => {
  it('returns one unconstrained band when no edge faces a public road', () => {
    const sq = squareMeters(100);
    const bands = slopedHeightBands(sq, [], 2, 20, 80, 4);
    expect(bands).toHaveLength(1);
    expect(bands[0].capHeightM).toBe(Infinity);
  });

  it('returns one flat band (no stepping needed) when the proposed height already clears the cap at the road edge', () => {
    const sq = squareMeters(100);
    // flat cap here = 2*(2+20) = 44m; a 20m design clears it everywhere already
    const bands = slopedHeightBands(sq, [0], 2, 20, 20, 4);
    expect(bands).toHaveLength(1);
    expect(bands[0].capHeightM).toBeCloseTo(44, 5);
  });

  it('steps the cap upward moving away from the road when the design is tall enough to need it', () => {
    const sq = squareMeters(100);
    // flat cap = 44m; a 100m design does not clear it at the road edge -> must step
    const bands = slopedHeightBands(sq, [0], 2, 20, 100, 4);
    expect(bands.length).toBeGreaterThan(1);
    for (let i = 1; i < bands.length; i++) {
      expect(bands[i].capHeightM).toBeGreaterThanOrEqual(bands[i - 1].capHeightM);
    }
    // bands partition the footprint - areas should sum close to the original
    const totalBandArea = bands.reduce((sum, b) => sum + polygonAreaSqm(b.footprint as any), 0);
    const originalArea = polygonAreaSqm(sq);
    expect(totalBandArea).toBeGreaterThan(originalArea * 0.9);
    expect(totalBandArea).toBeLessThan(originalArea * 1.1);
  });

  it('the worst (lowest) band cap is the real binding ceiling for a uniform design height', () => {
    const sq = squareMeters(100);
    const bands = slopedHeightBands(sq, [0], 2, 20, 100, 4);
    expect(worstBandCapHeightM(bands)).toBeCloseTo(bands[0].capHeightM, 5);
    expect(worstBandCapHeightM(bands)).toBeCloseTo(44, 5); // the road-edge band's cap, unchanged by stepping
  });
});

describe('slopedHeightBandsMultiRoad (through-lot: two roads on opposite sides)', () => {
  // ring = [ne, se, sw, nw, ne] -> edge 0 = NE-SE, edge 2 = SW-NW (opposite sides)
  const sq = squareMeters(100);
  const wideRoad = { edgeIndices: [0], setbackM: 2, rowWidthM: 70 }; // flat cap = 2*(2+70) = 144m
  const narrowSoi = { edgeIndices: [2], setbackM: 2, rowWidthM: 10 }; // flat cap = 2*(2+10) = 24m

  it('falls back to the single-road function when only one group has edges', () => {
    const multi = slopedHeightBandsMultiRoad(sq, [wideRoad, { edgeIndices: [], setbackM: 0, rowWidthM: 0 }], 100);
    const single = slopedHeightBands(sq, wideRoad.edgeIndices, wideRoad.setbackM, wideRoad.rowWidthM, 100);
    expect(worstBandCapHeightM(multi)).toBeCloseTo(worstBandCapHeightM(single), 5);
  });

  it('the narrow soi is the real binding constraint, not the wide main road', () => {
    const bands = slopedHeightBandsMultiRoad(sq, [wideRoad, narrowSoi], 100, 4);
    // the overall worst cap must come from the narrow soi's near-edge band (~24m), not the wide road
    expect(worstBandCapHeightM(bands)).toBeCloseTo(24, 0);
  });

  it('produces a high flat zone near the wide road and a stepped zone near the narrow soi', () => {
    const bands = slopedHeightBandsMultiRoad(sq, [wideRoad, narrowSoi], 100, 4);
    const highCapBands = bands.filter((b) => b.capHeightM > 100); // clears a 100m design - must be the wide-road zone
    const lowCapBands = bands.filter((b) => b.capHeightM <= 100); // binds against a 100m design - the soi zone
    expect(highCapBands.length).toBeGreaterThan(0);
    expect(lowCapBands.length).toBeGreaterThan(0);
    // envelope is high (unstepped) on the main-road side, stepped near the soi
    expect(Math.max(...lowCapBands.map((b) => b.capHeightM))).toBeLessThanOrEqual(
      Math.min(...highCapBands.map((b) => b.capHeightM))
    );
  });

  it('bands roughly partition the original footprint between the two roads', () => {
    const bands = slopedHeightBandsMultiRoad(sq, [wideRoad, narrowSoi], 100, 4);
    const totalBandArea = bands.reduce((sum, b) => sum + turf.area(b.footprint), 0);
    const originalArea = polygonAreaSqm(sq);
    expect(totalBandArea).toBeGreaterThan(originalArea * 0.85);
    expect(totalBandArea).toBeLessThan(originalArea * 1.15);
  });
});
