import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import type { Feature, Polygon } from 'geojson';
import { evaluatePodiumTowerScenario } from './scenarioB';
import { DEFAULT_SCENARIO_INPUT, DEFAULT_ASSUMPTIONS } from './scenario';

function squarePlot(sideM: number): Feature<Polygon> {
  const origin = turf.point([100.51, 13.72]);
  const a = origin.geometry.coordinates;
  const b = turf.transformTranslate(origin, sideM, 90, { units: 'meters' }).geometry.coordinates;
  const c = turf.transformTranslate(turf.point(b), sideM, 0, { units: 'meters' }).geometry.coordinates;
  const d = turf.transformTranslate(origin, sideM, 0, { units: 'meters' }).geometry.coordinates;
  return turf.polygon([[a, b, c, d, a]]);
}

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

describe('evaluatePodiumTowerScenario - open space reacts to building type', () => {
  it('the required open-space figure changes with building type, not just its label', () => {
    // Regression: requiredOpenSpaceSqm used to be computed once, early, from
    // the fixed FAR ceiling (far.effectiveMaxFloorAreaSqm) for sizing the
    // podium, and that SAME sizing-stage estimate was then reported as the
    // final checklist value - which never changes with building type (the
    // FAR ceiling doesn't depend on it), so switching Residential <-> Office
    // left this number frozen while its label text changed underneath it.
    // Reported live as "building type and design are still not properly
    // synced." Re-derived from the design's actual realized floor area.
    const residential = evaluatePodiumTowerScenario({ ...DEFAULT_SCENARIO_INPUT, buildingType: 'residential' });
    const office = evaluatePodiumTowerScenario({ ...DEFAULT_SCENARIO_INPUT, buildingType: 'office' });
    expect(office.openSpace.requiredSqm).not.toBeCloseTo(residential.openSpace.requiredSqm, 0);
    const officeItem = office.checklist.find((c) => c.label.startsWith('Open space'))!;
    expect(officeItem.label).toContain(`${office.openSpace.requiredSqm.toFixed(0)} sqm required`);
    expect(officeItem.label).toContain('worst of 3 checks');
  });
});

describe('evaluatePodiumTowerScenario - same extreme-assumption regressions as Design A', () => {
  it('never self-caps podium or tower below 1 floor, even when floor-to-floor is far too tall to fit', () => {
    const extreme = evaluatePodiumTowerScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, floorToFloorM: 100 },
    });
    expect(extreme.podiumFloors).toBeGreaterThanOrEqual(1);
    expect(extreme.towerFloors).toBeGreaterThanOrEqual(1);
    expect(extreme.totalHeightM).toBeGreaterThan(extreme.maxAllowedHeightM);
    const heightItem = extreme.checklist[2];
    expect(heightItem.pass).toBe(false);
  });

  it('does not oscillate the podium parking-floor count for an unrealistically large parking-area assumption', () => {
    const extreme = evaluatePodiumTowerScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, parkingAreaPerSpaceSqm: 500 },
    });
    expect(extreme.podiumFloors).toBeGreaterThan(0);
    expect(extreme.parking.providedSpaces).toBeGreaterThanOrEqual(extreme.parking.requiredSpaces);
    expect(extreme.parking.requiredSpaces).toBe(extreme.parking.estimatedUnits);
  });

  it('keeps parking supply/demand consistent even when the podium itself gets height-capped', () => {
    // Regression: parkingFloorAreaSqm/providedParkingSpaces used to be sized
    // once (before the podium's own ข้อ 49 self-cap could shrink it) and
    // never re-derived, so a capped podium could report stale parking
    // numbers inconsistent with its own final floor count.
    const r = evaluatePodiumTowerScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, floorToFloorM: 20 },
    });
    expect(r.parkingFloorAreaSqm).toBeCloseTo(r.podiumFloors * r.podiumFootprintAreaSqm, 0);
    expect(r.parking.providedSpaces).toBeGreaterThanOrEqual(0);
  });

  it('never collapses the tower to 0 floors on a huge plot whose footprint exceeds a frontage-gate-capped FAR budget', () => {
    // Same bug class as the Design A regression in scenario.test.ts: a huge
    // plot behind a narrow (8m) road gets its FAR budget capped at 9999 sqm
    // by MR33's road-frontage gate, smaller than a single floor's worth of
    // tower footprint. towerFloors used to floor that at 0 (a 0-floor tower
    // with every check vacuously passing); it must now floor at 1.
    const huge = evaluatePodiumTowerScenario({
      ...DEFAULT_SCENARIO_INPUT,
      plot: squarePlot(200),
      roadFacingEdgeIndices: [0],
      roadRowWidthM: 8,
      secondaryRoadFacingEdgeIndices: undefined,
      secondaryRoadRowWidthM: undefined,
    });
    expect(huge.far.effectiveMaxFloorAreaSqm).toBe(9999);
    expect(huge.towerFootprintAreaSqm).toBeGreaterThan(0);
    expect(huge.towerFloors).toBeGreaterThanOrEqual(1);
  });
});
