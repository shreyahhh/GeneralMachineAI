import { describe, it, expect } from 'vitest';
import { evaluatePodiumTowerScenario } from './scenarioB';

describe('evaluatePodiumTowerScenario (Design B - podium + tower)', () => {
  const r = evaluatePodiumTowerScenario();

  it('nets parking floor area out of the FAR budget, unlike Design A', () => {
    expect(r.parkingFloorAreaSqm).toBeGreaterThan(0);
    expect(r.residentialFloorAreaSqm).toBeLessThan(r.far.effectiveMaxFloorAreaSqm);
    expect(r.totalFloorAreaSqm).toBeLessThanOrEqual(r.far.effectiveMaxFloorAreaSqm);
  });

  it('provides enough parking capacity for the residential unit count it produces', () => {
    expect(r.parking.providedSpaces).toBeGreaterThanOrEqual(r.parking.requiredSpaces);
    expect(r.parking.pass).toBe(true);
  });

  it('has a tower footprint smaller than the podium footprint (the whole point of stepping back)', () => {
    expect(r.towerFootprintAreaSqm).toBeGreaterThan(0);
    expect(r.towerFootprintAreaSqm).toBeLessThan(r.podiumFootprintAreaSqm);
  });

  it('stays far under the opposite-road height ceiling even with podium + tower stacked', () => {
    expect(r.totalHeightM).toBeLessThan(r.maxAllowedHeightM);
  });

  it('produces a 5-item checklist with every item evaluated, independent of Design A', () => {
    expect(r.checklist).toHaveLength(5);
    for (const item of r.checklist) {
      expect(typeof item.pass).toBe('boolean');
    }
  });

  it('documents the real open-space tradeoff vs. Design A rather than hiding it', () => {
    // Design B's bigger-footprint podium is expected to leave less ground-level
    // open space than Design A's slimmer uniform tower - whichever way it lands,
    // the check must be a real computed pass/fail, not hardcoded true.
    expect(r.openSpace.providedAtGradeSqm).toBeLessThan(r.plotAreaSqm);
    expect(typeof r.openSpace.pass).toBe('boolean');
  });
});
