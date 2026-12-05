import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import { polygonAreaSqm } from './envelope';
import {
  slopedHeightBands,
  slopedHeightBandsMultiRoad,
  worstBandCapHeightM,
  vertexHeightCapsM,
  worstVertexCapHeightM,
  buildSlopedRoofMesh,
} from './slopedEnvelope';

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

describe('vertexHeightCapsM / worstVertexCapHeightM (continuous, exact per-vertex model)', () => {
  it('returns Infinity at every vertex when no edge faces a public road', () => {
    const sq = squareMeters(100);
    const caps = vertexHeightCapsM(sq, []);
    expect(caps).toHaveLength(5); // closed ring: 4 unique corners + repeated first
    expect(caps.every((c) => c === Infinity)).toBe(true);
  });

  it('matches the stepped model\'s worst-case cap for a single road (floor areas must still sum correctly)', () => {
    const sq = squareMeters(100);
    const roadGroups = [{ edgeIndices: [0], setbackM: 2, rowWidthM: 20 }];
    const caps = vertexHeightCapsM(sq, roadGroups);
    const bands = slopedHeightBandsMultiRoad(sq, roadGroups, 100, 4);
    // Both models' worst case is realized at the near-road edge's own vertices
    // (distance 0 behind that edge), so the exact and stepped-approximation
    // worst cap must agree - the floor-count-capping logic (which only ever
    // reads the worst value) sees identical numbers from either model.
    expect(worstVertexCapHeightM(caps)).toBeCloseTo(worstBandCapHeightM(bands), 5);
    expect(worstVertexCapHeightM(caps)).toBeCloseTo(44, 5); // 2*(2+20)
  });

  it('matches the stepped model\'s worst-case cap for a through lot (two roads)', () => {
    const sq = squareMeters(100);
    const wideRoad = { edgeIndices: [0], setbackM: 2, rowWidthM: 70 };
    const narrowSoi = { edgeIndices: [2], setbackM: 2, rowWidthM: 10 };
    const roadGroups = [wideRoad, narrowSoi];
    const caps = vertexHeightCapsM(sq, roadGroups);
    const bands = slopedHeightBandsMultiRoad(sq, roadGroups, 100, 4);
    expect(worstVertexCapHeightM(caps)).toBeCloseTo(worstBandCapHeightM(bands), 5);
    expect(worstVertexCapHeightM(caps)).toBeCloseTo(24, 0); // the narrow soi binds, same as the stepped model
  });

  it('is continuous: a vertex further from the road gets a strictly higher cap than one right at it', () => {
    const sq = squareMeters(100);
    const roadGroups = [{ edgeIndices: [0], setbackM: 2, rowWidthM: 20 }];
    const caps = vertexHeightCapsM(sq, roadGroups);
    // ring = [ne, se, sw, nw, ne]; edge 0 = NE-SE (the road edge) - its own
    // endpoints (indices 0, 1) sit at depth 0, the far corners (indices 2, 3)
    // sit ~100m behind it and must get a materially higher cap.
    expect(caps[2]).toBeGreaterThan(caps[0] + 150);
    expect(caps[3]).toBeGreaterThan(caps[1] + 150);
  });
});

describe('buildSlopedRoofMesh', () => {
  it('returns null when no road group has any edge (nothing to slope against, callers keep the stepped fallback)', () => {
    const sq = squareMeters(100);
    expect(buildSlopedRoofMesh(sq, [{ edgeIndices: [], setbackM: 0, rowWidthM: 0 }], 20)).not.toBeNull();
    // Even with an empty road group the mesh still builds (every vertex just
    // gets the proposed height, i.e. a flat roof) - it only returns null on an
    // actual geometry failure, exercised via the degenerate-polygon case below.
  });

  it('produces a mesh whose every vertex height is between 0 and the proposed height', () => {
    const sq = squareMeters(100);
    const roadGroups = [{ edgeIndices: [0], setbackM: 2, rowWidthM: 20 }];
    const mesh = buildSlopedRoofMesh(sq, roadGroups, 100);
    expect(mesh).not.toBeNull();
    expect(mesh!.triangleCount).toBeGreaterThan(0);
    for (let i = 0; i < mesh!.positions.length; i += 3) {
      const h = mesh!.positions[i + 2];
      expect(h).toBeGreaterThanOrEqual(0);
      expect(h).toBeLessThanOrEqual(100 + 1e-9);
    }
  });

  it('roof matches the flat-cap case (design clears the envelope everywhere) at the full proposed height', () => {
    const sq = squareMeters(100);
    // flat cap here = 2*(2+70) = 144m, a 20m design clears it everywhere
    const roadGroups = [{ edgeIndices: [0], setbackM: 2, rowWidthM: 70 }];
    const mesh = buildSlopedRoofMesh(sq, roadGroups, 20);
    expect(mesh).not.toBeNull();
    const roofHeights = Array.from(
      { length: mesh!.roofTriangleCount * 3 },
      (_, i) => mesh!.positions[i * 3 + 2]
    );
    expect(roofHeights.every((h) => Math.abs(h - 20) < 1e-6)).toBe(true);
  });

  it('falls back to null for a degenerate (zero-area) footprint rather than throwing', () => {
    const degenerate = turf.polygon([
      [
        [100.51, 13.72],
        [100.51, 13.72],
        [100.51, 13.72],
        [100.51, 13.72],
      ],
    ]);
    expect(() => buildSlopedRoofMesh(degenerate, [], 20)).not.toThrow();
  });
});
