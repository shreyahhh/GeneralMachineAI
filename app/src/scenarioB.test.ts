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

  it('produces a 6-item checklist where every binding check actually passes - the brief asks for "designs that fit"', () => {
    expect(r.checklist).toHaveLength(6);
    for (const item of r.checklist) {
      if (item.kind !== 'notice') expect(item.pass).toBe(true);
    }
  });

  it('fire-truck access (MR33 ข้อ 3) is explicitly checked at the podium perimeter', () => {
    const fireLaneItem = r.checklist[3];
    expect(fireLaneItem.label.toLowerCase()).toContain('fire');
    expect(fireLaneItem.pass).toBe(true);
  });

  it('sizes the podium (not just the tower) to leave the required open space, same as Design A', () => {
    // Earlier draft only shrank the tower, leaving the wider podium footprint
    // too big and failing this check by ~3 sqm on the sample plot. Fixed by
    // applying the same open-space-driven shrink used in Design A to the
    // podium itself - this test locks that fix in.
    expect(r.openSpace.providedAtGradeSqm).toBeGreaterThanOrEqual(r.openSpace.requiredSqm);
    expect(r.openSpace.pass).toBe(true);
  });

  it('produces sloped height bands for both podium and tower instead of one flat number', () => {
    expect(r.podiumHeightBands.length).toBeGreaterThan(0);
    expect(r.towerHeightBands.length).toBeGreaterThan(0);
  });
});
