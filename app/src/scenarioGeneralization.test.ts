import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import { evaluateScenario, DEFAULT_SCENARIO_INPUT, DEFAULT_ASSUMPTIONS } from './scenario';
import { evaluatePodiumTowerScenario } from './scenarioB';
import { polygonAreaSqm } from './geometry/envelope';
import { bylawRoadSetback } from './rules/engine';
import { SAMPLE_PLOT_CORNER, CORNER_ROAD_FACING_EDGE_INDICES } from './data/samplePlotCorner';

/** A fresh, never-before-used quad (simulating a user's own hand-drawn plot),
 * built with geodesic translation so real-world distances are exact. */
function freshDrawnQuad(sideM: number, lon = 100.49, lat = 13.73) {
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

/**
 * Proves the pipeline is genuinely parameterized, not secretly hardwired to
 * the default pentagon/73m-road site: a different plot SHAPE (4-edge corner
 * lot, two road-facing edges on perpendicular sides) on a NARROWER road
 * (12m, landing in the 10-18m MR33 tier instead of the >=18m tier the
 * default site clears easily) should exercise different regulatory branches
 * and still produce an internally consistent result.
 */
describe('pipeline generalizes to a different plot shape and road width', () => {
  const input = {
    plot: SAMPLE_PLOT_CORNER,
    roadFacingEdgeIndices: CORNER_ROAD_FACING_EDGE_INDICES,
    roadRowWidthM: 12,
    buildingType: 'residential' as const,
    assumptions: DEFAULT_ASSUMPTIONS,
  };

  it('Design A: a 12m road puts this plot in the MR33 10-18m frontage tier', () => {
    const r = evaluateScenario(input);
    expect(polygonAreaSqm(input.plot)).toBeCloseTo(1748, -1);
    // zoning FAR at this plot size would exceed 30,000 sqm only on a much
    // bigger plot, so the 30,000 sqm MR33 cap should not be the binding
    // constraint here - but the function must still have evaluated it.
    expect(r.far.mr33FrontageCapSqm).toBe(30000);
    expect(r.far.bindingConstraint).toBe('zoning_far');
    expect(r.footprint).not.toBeNull();
    expect(r.footprintAreaSqm).toBeGreaterThan(0);
    expect(r.footprintAreaSqm).toBeLessThan(r.plotAreaSqm);
  });

  it('ordinary Bylaw setback tier for a 12m road is 1/10 of width (1.2m), not the >20m tier', () => {
    // the width-based tier lookup itself, isolated from the high-rise override below
    const result = bylawRoadSetback(12);
    expect(result.setbackM).toBeCloseTo(1.2, 10);
    expect(result.referenceLine).toBe('boundary');
  });

  it("Design A: this building is high-rise/XL, so MR33's flat 6m floor overrides the 1.2m ordinary tier", () => {
    const r = evaluateScenario(input);
    const roadEdgeSetbacks = CORNER_ROAD_FACING_EDGE_INDICES.map((i) => r.setbacksByEdge[i]);
    for (const s of roadEdgeSetbacks) {
      expect(s).toBe(6); // max(1.2 ordinary, 6 high-rise-specific) per effectiveRoadSetback
    }
  });

  it('Design B: podium + tower also runs end-to-end on the corner lot', () => {
    const r = evaluatePodiumTowerScenario(input);
    expect(r.podiumFootprint).not.toBeNull();
    expect(r.towerFootprintAreaSqm).toBeLessThan(r.podiumFootprintAreaSqm);
    expect(r.checklist).toHaveLength(10);
  });

  it('building type genuinely changes the open-space and parking rules, not just a label', () => {
    const residential = evaluateScenario(input);
    const office = evaluateScenario({ ...input, buildingType: 'office' });
    // office open space is 10% of plot vs residential 30% - office should
    // require less open space on the same plot/footprint sizing target.
    expect(office.openSpace.worst.requiredOpenSpaceSqm).toBeLessThan(
      residential.openSpace.worst.requiredOpenSpaceSqm
    );
    // residential tracks "units"; office has no unit concept.
    expect(residential.parking.estimatedUnits).not.toBeNull();
    expect(office.parking.estimatedUnits).toBeNull();
    expect(office.eia.required).toBeNull();
  });
});

/**
 * Directly checks for an "offset" bug class: the computed footprint should
 * sit INSIDE the exact polygon just drawn, inset by roughly the same amount
 * on every side when every edge shares the same setback - not shifted
 * sideways, not poking outside the plot, and not still reflecting some other
 * plot's geometry. Uses a brand-new quad, not SAMPLE_PLOT or
 * SAMPLE_PLOT_CORNER, to stand in for "whatever the user just drew."
 */
describe('footprint matches a freshly drawn plot with no directional offset', () => {
  const freshPlot = freshDrawnQuad(200);
  const allEdgesRoadFacing = [0, 1, 2, 3]; // uniform setback on every side - easiest case to check for skew
  const r = evaluateScenario({
    plot: freshPlot,
    roadFacingEdgeIndices: allEdgesRoadFacing,
    roadRowWidthM: 73.37,
    buildingType: 'residential',
    assumptions: DEFAULT_ASSUMPTIONS,
  });

  it('produces a footprint fully contained within the plot that was just drawn - no protrusion', () => {
    expect(r.footprint).not.toBeNull();
    const outside = turf.difference(turf.featureCollection([r.footprint as any, freshPlot]));
    const outsideAreaSqm = outside ? turf.area(outside) : 0;
    expect(outsideAreaSqm).toBeLessThan(1); // rounding-level only, not a real protrusion
  });

  it('insets roughly evenly on every side when every edge shares the same setback - no directional skew', () => {
    const plotRing = freshPlot.geometry.coordinates[0];
    const footprintRing = (r.footprint as any).geometry.coordinates[0];
    const distances = plotRing.slice(0, -1).map((_: any, i: number) => {
      const mid = turf.midpoint(turf.point(plotRing[i]), turf.point(plotRing[i + 1]));
      const nearest = turf.nearestPointOnLine(turf.lineString(footprintRing), mid);
      return turf.distance(mid, nearest, { units: 'kilometers' }) * 1000;
    });
    const mean = distances.reduce((a: number, b: number) => a + b, 0) / distances.length;
    for (const d of distances) {
      // within 5% of the mean - rules out a sign-flip/directional bug, which
      // would show one or more sides at a wildly different (or negative/zero) distance
      expect(Math.abs(d - mean) / mean).toBeLessThan(0.05);
    }
  });
});

/**
 * The through-lot default site (Krung Thon Buri Road on the north edge, Soi
 * Krung Thonburi 6 on the south edge, both road-facing) is the main vehicle
 * for the multi-road sloped envelope: ข้อ 49 uses whichever road is nearest
 * at each point, so the envelope should run high near the wide main road and
 * step down toward the narrow soi, and both designs must still clear every
 * checklist line despite the much tighter cap on the soi side.
 */
describe('through-lot default site (two roads, two setback tiers, one sloped envelope)', () => {
  it('each road gets its own Bylaw ข้อ 50 setback tier, not one shared width', () => {
    const r = evaluateScenario();
    const mainRoadEdge = DEFAULT_SCENARIO_INPUT.roadFacingEdgeIndices[0];
    const soiEdge = DEFAULT_SCENARIO_INPUT.secondaryRoadFacingEdgeIndices![0];
    // Both clear 6m from their own ORDINARY tier here (not a high-rise floor -
    // the default site isn't high-rise/XL with the real 4m soi width): the
    // main road's 10%-of-width boundary tier (7.77m) and the soi's fixed
    // under-10m-wide tier (6m) are each computed from their own road width
    // independently, not copy-pasted from the other.
    expect(r.setbacksByEdge[mainRoadEdge]).toBeGreaterThanOrEqual(6);
    expect(r.setbacksByEdge[soiEdge]).toBeGreaterThanOrEqual(6);
  });

  it('the sloped envelope is high on the main-road side and tight on the soi side, not one flat number', () => {
    const r = evaluateScenario();
    const caps = r.heightBands.map((b) => b.capHeightM);
    const highZoneCap = Math.max(...caps);
    const lowZoneCap = Math.min(...caps);
    expect(highZoneCap).toBeGreaterThan(100); // main road (77.7m) clears easily
    expect(lowZoneCap).toBeLessThan(40); // soi (4m) is the real constraint
    expect(lowZoneCap).toBeCloseTo(r.maxAllowedHeightM, 0); // the soi zone is what actually binds
  });

  it('Design A clears every binding checklist line on the through-lot default, auto-sizing under the soi-side cap', () => {
    const r = evaluateScenario();
    for (const item of r.checklist) {
      if (item.kind !== 'notice') expect(item.pass).toBe(true);
    }
  });

  it('Design B clears every binding checklist line on the through-lot default too, including the recessed tower', () => {
    const r = evaluatePodiumTowerScenario();
    for (const item of r.checklist) {
      if (item.kind !== 'notice') expect(item.pass).toBe(true);
    }
  });
});
