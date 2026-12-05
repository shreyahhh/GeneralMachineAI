import { describe, it, expect } from 'vitest';
import type { Feature, Polygon } from 'geojson';
import { evaluateScenario, DEFAULT_ASSUMPTIONS, type ScenarioInput } from './scenario';
import { evaluatePodiumTowerScenario } from './scenarioB';
import { evaluateCourtyardScenario } from './scenarioC';
import type { CourtyardShapeKind } from './scenario';

// A tiny seeded PRNG (mulberry32) so a failing seed is reproducible across
// runs, rather than a flaky one-off from Math.random().
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), seed | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BASE_LAT = 13.72;
const BASE_LNG = 100.51;
// ~0.00001 deg of lat/lng is roughly 1m at this latitude - used to keep
// generated coordinates in a plausible, small real-world footprint rather
// than spanning absurd geodesic distances that would dominate every result
// with "too large" rather than exercising the geometry engine itself.
const DEG_PER_METER = 0.000009;

type PolygonKind = 'convex' | 'concave' | 'sliver' | 'near-duplicate' | 'self-intersecting';

function randomRing(rng: () => number, kind: PolygonKind): [number, number][] {
  const vertexCount = 3 + Math.floor(rng() * 9); // 3-11 vertices
  const baseRadiusM = 10 + rng() * 80;

  if (kind === 'sliver') {
    const lengthM = 20 + rng() * 150;
    const widthM = 0.3 + rng() * 2; // deliberately very thin
    const a: [number, number] = [BASE_LNG, BASE_LAT];
    const b: [number, number] = [BASE_LNG + lengthM * DEG_PER_METER, BASE_LAT];
    const c: [number, number] = [BASE_LNG + lengthM * DEG_PER_METER, BASE_LAT + widthM * DEG_PER_METER];
    const d: [number, number] = [BASE_LNG, BASE_LAT + widthM * DEG_PER_METER];
    return [a, b, c, d, a];
  }

  if (kind === 'near-duplicate') {
    const pts: [number, number][] = [];
    for (let i = 0; i < vertexCount; i++) {
      const angle = (2 * Math.PI * i) / vertexCount;
      const r = baseRadiusM * DEG_PER_METER;
      pts.push([BASE_LNG + r * Math.cos(angle), BASE_LAT + r * Math.sin(angle)]);
    }
    // Duplicate one vertex at (almost) the same location as its neighbor.
    const dupIndex = Math.floor(rng() * pts.length);
    const epsilon = 1e-9 * (rng() < 0.5 ? 1 : -1);
    pts.splice(dupIndex, 0, [pts[dupIndex][0] + epsilon, pts[dupIndex][1] + epsilon]);
    return [...pts, pts[0]];
  }

  if (kind === 'self-intersecting') {
    // A bowtie: take a convex ring and swap two non-adjacent vertices so the
    // edges cross in the middle.
    const pts: [number, number][] = [];
    for (let i = 0; i < Math.max(4, vertexCount); i++) {
      const angle = (2 * Math.PI * i) / Math.max(4, vertexCount);
      const r = baseRadiusM * DEG_PER_METER;
      pts.push([BASE_LNG + r * Math.cos(angle), BASE_LAT + r * Math.sin(angle)]);
    }
    const i = 1;
    const j = Math.min(pts.length - 2, 1 + Math.floor(pts.length / 2));
    [pts[i], pts[j]] = [pts[j], pts[i]];
    return [...pts, pts[0]];
  }

  // 'convex' and 'concave'
  const pts: [number, number][] = [];
  for (let i = 0; i < vertexCount; i++) {
    const angle = (2 * Math.PI * i) / vertexCount;
    // Concave: let radius vary a lot per vertex (star-like); convex: keep it
    // close to uniform so the hull doesn't fold in on itself.
    const radiusM = kind === 'concave' ? baseRadiusM * (0.2 + rng() * 1.6) : baseRadiusM * (0.85 + rng() * 0.3);
    const r = radiusM * DEG_PER_METER;
    pts.push([BASE_LNG + r * Math.cos(angle), BASE_LAT + r * Math.sin(angle)]);
  }
  return [...pts, pts[0]];
}

function randomScenarioInput(rng: () => number, kind: PolygonKind): ScenarioInput {
  const ring = randomRing(rng, kind);
  const plot: Feature<Polygon> = { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } };
  const edgeCount = ring.length - 1;
  const roadEdgeCount = 1 + Math.floor(rng() * Math.max(1, edgeCount - 1));
  const roadFacingEdgeIndices = Array.from({ length: roadEdgeCount }, () => Math.floor(rng() * edgeCount)).filter(
    (v, i, arr) => arr.indexOf(v) === i
  );
  return {
    plot,
    roadFacingEdgeIndices: roadFacingEdgeIndices.length > 0 ? roadFacingEdgeIndices : [0],
    roadRowWidthM: 3 + rng() * 40,
    secondaryRoadFacingEdgeIndices: rng() < 0.3 ? [Math.floor(rng() * edgeCount)] : [],
    secondaryRoadRowWidthM: 3 + rng() * 20,
    buildingType: rng() < 0.5 ? 'residential' : 'office',
    assumptions: { ...DEFAULT_ASSUMPTIONS, floorToFloorM: 2 + rng() * 3 },
  };
}

const KINDS: PolygonKind[] = ['convex', 'concave', 'sliver', 'near-duplicate', 'self-intersecting'];
const COURTYARD_SHAPE_KINDS: CourtyardShapeKind[] = ['rectangle', 'circle', 'ngon3', 'ngon4', 'ngon5', 'ngon6'];

describe('fuzz: 200 random/adversarial polygons through all three designs never throw', () => {
  it(
    'evaluateScenario (A), evaluatePodiumTowerScenario (B), evaluateCourtyardScenario (C) survive every generated shape',
    () => {
      const rng = mulberry32(1337);
      const failures: { seedIndex: number; kind: PolygonKind; design: string; error: string }[] = [];
      const ITERATIONS = 200;

      for (let i = 0; i < ITERATIONS; i++) {
        const kind = KINDS[i % KINDS.length];
        const input = randomScenarioInput(rng, kind);

        try {
          evaluateScenario(input);
        } catch (err) {
          failures.push({ seedIndex: i, kind, design: 'A', error: String(err) });
        }

        try {
          evaluatePodiumTowerScenario(input);
        } catch (err) {
          failures.push({ seedIndex: i, kind, design: 'B', error: String(err) });
        }

        // Cycles through every courtyard shape kind across iterations
        // (rather than only ever testing the default rectangle) - the
        // rotate/bbox/circle/ngon generation path is new code, deserves the
        // same adversarial-shape coverage as the rectangle path already had.
        const courtyardShapeKind = COURTYARD_SHAPE_KINDS[i % COURTYARD_SHAPE_KINDS.length];
        try {
          evaluateCourtyardScenario({ ...input, courtyardShapeKind });
        } catch (err) {
          failures.push({ seedIndex: i, kind, design: `C (${courtyardShapeKind})`, error: String(err) });
        }
      }

      if (failures.length > 0) {
        // eslint-disable-next-line no-console
        console.error('Fuzz failures:', JSON.stringify(failures, null, 2));
      }
      expect(failures).toEqual([]);
    },
    // 200 iterations x 2 designs of real turf.intersect/buffer geometry work
    // on deliberately awkward shapes genuinely takes longer than vitest's
    // default 5s per-test timeout - this is real compute time, not a hang
    // (confirmed: completes in ~12-13s total, not anywhere near this budget).
    30_000
  );
});
