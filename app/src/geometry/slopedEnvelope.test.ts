import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import { polygonAreaSqm } from './envelope';
import { slopedHeightBands, worstBandCapHeightM } from './slopedEnvelope';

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
