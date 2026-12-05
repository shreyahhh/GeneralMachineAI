import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import {
  polygonAreaSqm,
  insetPolygonUniform,
  insetPolygonVariable,
  maxFloorsForHeight,
  floorsFromFloorArea,
  floorsFromFloorAreaAtLeastOne,
  setEdgeLengthM,
} from './envelope';

const SITE_LON = 100.5106;
const SITE_LAT = 13.7196;

/** An axis-aligned square of `sideM` meters, built with geodesic translation so the
 * real-world size is accurate regardless of latitude. */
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

describe('polygonAreaSqm', () => {
  it('computes area of a simple square within 1%', () => {
    const sq = squareMeters(100);
    expect(polygonAreaSqm(sq)).toBeCloseTo(10000, -2);
  });
});

describe('insetPolygonUniform', () => {
  it('shrinks a square by the setback on every side', () => {
    const sq = squareMeters(100);
    const inset = insetPolygonUniform(sq, 10);
    expect(inset).not.toBeNull();
    const area = polygonAreaSqm(inset!);
    // 100m square inset 10m on all 4 sides -> 80m square -> 6400 sqm
    expect(area).toBeGreaterThan(6000);
    expect(area).toBeLessThan(6800);
  });

  it('returns a polygon still roughly centered on the original plot', () => {
    const sq = squareMeters(100);
    const inset = insetPolygonUniform(sq, 10)!;
    const originalCenter = turf.center(sq).geometry.coordinates;
    const insetCenter = turf.center(inset).geometry.coordinates;
    expect(insetCenter[0]).toBeCloseTo(originalCenter[0], 4);
    expect(insetCenter[1]).toBeCloseTo(originalCenter[1], 4);
  });
});

describe('insetPolygonVariable', () => {
  it('shrinks more on edges with a larger setback (the whole point of per-edge rules)', () => {
    const sq = squareMeters(100);
    // edges in ring order: [0]=N(->E), [1]=E(->S), [2]=S(->W), [3]=W(->N) for this winding
    const inset = insetPolygonVariable(sq, [20, 0, 0, 0]);
    expect(inset).not.toBeNull();
    const area = polygonAreaSqm(inset!);
    // one edge pushed in by 20m on a 100x100 square -> roughly 80x100 = 8000 sqm
    expect(area).toBeGreaterThan(7500);
    expect(area).toBeLessThan(8500);
  });

  it('throws if the setback array length does not match the edge count', () => {
    const sq = squareMeters(100);
    expect(() => insetPolygonVariable(sq, [1, 2, 3])).toThrow();
  });

  it('returns null when the setback is large enough to consume the whole plot', () => {
    const sq = squareMeters(20);
    const inset = insetPolygonVariable(sq, [15, 15, 15, 15]);
    expect(inset === null || polygonAreaSqm(inset) < 1).toBe(true);
  });
});

describe('setEdgeLengthM', () => {
  it('stretches the chosen edge to exactly the requested length, keeping its bearing', () => {
    const sq = squareMeters(100);
    const ring = sq.geometry.coordinates[0];
    const originalBearing = turf.bearing(turf.point(ring[0]), turf.point(ring[1]));
    const stretched = setEdgeLengthM(sq, 0, 150);
    const newRing = stretched.geometry.coordinates[0];
    const newLength = turf.distance(turf.point(newRing[0]), turf.point(newRing[1]), { units: 'meters' });
    const newBearing = turf.bearing(turf.point(newRing[0]), turf.point(newRing[1]));
    expect(newLength).toBeCloseTo(150, 0);
    expect(newBearing).toBeCloseTo(originalBearing, 6);
    // the edge's START vertex (shared with the previous edge) must not move
    expect(newRing[0]).toEqual(ring[0]);
  });

  it('keeps the ring closed when the stretched vertex wraps back to the first point', () => {
    const sq = squareMeters(100);
    const ring = sq.geometry.coordinates[0];
    const edgeCount = ring.length - 1;
    const lastEdgeIndex = edgeCount - 1; // its "next" vertex is the ring's closing point
    const stretched = setEdgeLengthM(sq, lastEdgeIndex, 120);
    const newRing = stretched.geometry.coordinates[0];
    expect(newRing[0]).toEqual(newRing[newRing.length - 1]); // ring still closed
  });

  it('leaves the polygon unchanged for an out-of-range edge index or a non-positive length', () => {
    const sq = squareMeters(100);
    expect(setEdgeLengthM(sq, 99, 50)).toBe(sq);
    expect(setEdgeLengthM(sq, 0, 0)).toBe(sq);
    expect(setEdgeLengthM(sq, 0, -5)).toBe(sq);
    expect(setEdgeLengthM(sq, 0, NaN)).toBe(sq);
  });
});

describe('maxFloorsForHeight / floorsFromFloorArea', () => {
  it('derives floor count from an allowed height and a floor-to-floor height', () => {
    expect(maxFloorsForHeight(32, 3.2)).toBe(10);
    expect(maxFloorsForHeight(150.74, 3.2)).toBe(47);
  });

  it('derives floor count from max floor area divided by footprint area', () => {
    expect(floorsFromFloorArea(12000, 800)).toBe(15);
    expect(floorsFromFloorArea(12000, 0)).toBe(0);
  });

  it('floorsFromFloorAreaAtLeastOne floors at 1, not 0, when a real footprint exceeds the FAR budget', () => {
    // A tiny, frontage-gate-capped FAR budget against a huge footprint - the
    // plain version silently collapses to a vacuous 0-floor "building".
    expect(floorsFromFloorArea(9999, 23076)).toBe(0);
    expect(floorsFromFloorAreaAtLeastOne(9999, 23076)).toBe(1);
  });

  it('floorsFromFloorAreaAtLeastOne still returns 0 for a zero/negative footprint', () => {
    expect(floorsFromFloorAreaAtLeastOne(12000, 0)).toBe(0);
    expect(floorsFromFloorAreaAtLeastOne(12000, -5)).toBe(0);
  });

  it('floorsFromFloorAreaAtLeastOne matches the plain version whenever it already yields >= 1', () => {
    expect(floorsFromFloorAreaAtLeastOne(12000, 800)).toBe(15);
  });
});
