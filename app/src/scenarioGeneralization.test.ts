import { describe, it, expect } from 'vitest';
import { evaluateScenario, DEFAULT_ASSUMPTIONS } from './scenario';
import { evaluatePodiumTowerScenario } from './scenarioB';
import { polygonAreaSqm } from './geometry/envelope';
import { bylawRoadSetback } from './rules/engine';
import { SAMPLE_PLOT_CORNER, CORNER_ROAD_FACING_EDGE_INDICES } from './data/samplePlotCorner';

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
    expect(r.checklist).toHaveLength(5);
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
