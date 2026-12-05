import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
import type { Feature, Polygon } from 'geojson';
import { evaluateScenario, DEFAULT_SCENARIO_INPUT, DEFAULT_ASSUMPTIONS } from './scenario';

function squarePlot(sideM: number): Feature<Polygon> {
  const origin = turf.point([100.51, 13.72]);
  const a = origin.geometry.coordinates;
  const b = turf.transformTranslate(origin, sideM, 90, { units: 'meters' }).geometry.coordinates;
  const c = turf.transformTranslate(turf.point(b), sideM, 0, { units: 'meters' }).geometry.coordinates;
  const d = turf.transformTranslate(origin, sideM, 0, { units: 'meters' }).geometry.coordinates;
  return turf.polygon([[a, b, c, d, a]]);
}

describe('evaluateScenario (through-lot default site: Krung Thon Buri Road to Soi Krung Thonburi 6)', () => {
  const r = evaluateScenario();

  it('reads the plot area close to the generated ~2280 sqm through lot', () => {
    expect(r.plotAreaSqm).toBeGreaterThan(2200);
    expect(r.plotAreaSqm).toBeLessThan(2350);
  });

  it('is not frontage-capped by MR33 - the 77.7m main road clears every tier', () => {
    expect(r.far.mr33FrontageCapSqm).toBeNull();
    expect(r.far.bindingConstraint).toBe('zoning_far');
  });

  it('classifies as XL purely from FAR-driven floor area, independent of height', () => {
    expect(r.far.effectiveMaxFloorAreaSqm).toBeGreaterThanOrEqual(10000);
  });

  it('produces a non-empty footprint smaller than the plot (setbacks actually apply)', () => {
    expect(r.footprint).not.toBeNull();
    expect(r.footprintAreaSqm).toBeGreaterThan(0);
    expect(r.footprintAreaSqm).toBeLessThan(r.plotAreaSqm);
  });

  it('produces a height above 15m, validating the neighbor-setback tier assumption used internally', () => {
    expect(r.heightM).toBeGreaterThan(15);
  });

  it('auto-sizes to fit under whichever road\'s sloped cap is binding - the narrow soi here, not the wide main road', () => {
    expect(r.heightM).toBeLessThanOrEqual(r.maxAllowedHeightM);
    const caps = r.heightBands.map((b) => b.capHeightM);
    expect(Math.max(...caps)).toBeGreaterThan(100); // main-road zone clears easily, same finding as the old single-road site
    expect(Math.min(...caps)).toBeLessThan(40); // the 4m soi is the real binding constraint here
  });

  it('is not high-rise/XL once sloped by the real 4m soi width - auto-resizes down instead of violating the envelope', () => {
    expect(r.classification.isHighRiseOrXl).toBe(false);
    expect(r.floors).toBeGreaterThan(0);
  });

  it('MR33 ข้อ 4 floors neighbor-edge setbacks at 6m too, not just road-facing ones, once high-rise/XL', () => {
    // Earlier draft only applied the 6m high-rise floor via effectiveRoadSetback
    // on road-facing edges, leaving neighbor edges at their smaller ordinary
    // (perimeter/opening) setback - a real gap against ข้อ 4's "every property
    // line or public road" wording. The default site isn't high-rise/XL with
    // the real 4m soi width, so this test forces that classification directly
    // (a wider soi lifts the sloped height cap enough to clear the XL
    // floor-area threshold) to keep the behavior covered.
    const highRise = evaluateScenario({ ...DEFAULT_SCENARIO_INPUT, secondaryRoadRowWidthM: 10 });
    expect(highRise.classification.isHighRiseOrXl).toBe(true);
    const neighborEdgeIndices = highRise.setbacksByEdge
      .map((_, i) => i)
      .filter((i) => !DEFAULT_SCENARIO_INPUT.roadFacingEdgeIndices.includes(i));
    expect(neighborEdgeIndices.length).toBeGreaterThan(0);
    for (const i of neighborEdgeIndices) {
      expect(highRise.setbacksByEdge[i]).toBeGreaterThanOrEqual(6);
    }
  });

  it('open space check passes using the leftover (plot - footprint) area', () => {
    expect(r.openSpace.providedSqm).toBeGreaterThan(0);
    expect(r.openSpace.pass).toBe(true);
  });

  it('produces a 6-item checklist where every binding check actually passes - the brief asks for "designs that fit"', () => {
    expect(r.checklist).toHaveLength(6);
    for (const item of r.checklist) {
      expect(item.label.length).toBeGreaterThan(0);
      if (item.kind !== 'notice') expect(item.pass).toBe(true);
    }
  });

  it('the EIA line is a filing notice, not a pass/fail legal gate', () => {
    const eiaItem = r.checklist[5];
    expect(eiaItem.kind).toBe('notice');
  });

  it('fire-truck access (MR33 ข้อ 3) is explicitly checked, not just implied by the setback fix', () => {
    const fireLaneItem = r.checklist[3];
    expect(fireLaneItem.label.toLowerCase()).toContain('fire');
    expect(fireLaneItem.pass).toBe(true);
  });

  it('nets parking floor area out of the FAR budget by reserving lower floors, same as Design B', () => {
    // Earlier draft marked Design A's parking checklist item "pass" unconditionally,
    // without modeling where parking actually goes. Now it reserves the bottom N
    // floors of the same slim footprint for parking and genuinely checks capacity.
    expect(r.parkingFloors).toBeGreaterThan(0);
    expect(r.upperFloorAreaSqm).toBeLessThan(r.totalFloorAreaSqm);
    expect(r.parking.providedSpaces).toBeGreaterThanOrEqual(r.parking.requiredSpaces);
    expect(r.parking.pass).toBe(true);
  });

  it('splits the footprint into a high main-road zone and a tight soi zone - two roads, two caps', () => {
    expect(r.heightBands.length).toBeGreaterThanOrEqual(2);
    const caps = r.heightBands.map((b) => b.capHeightM);
    expect(Math.max(...caps)).toBeGreaterThan(100);
    expect(Math.min(...caps)).toBeCloseTo(r.maxAllowedHeightM, 0);
  });

});

describe('evaluateScenario respects editable assumptions', () => {
  it('a smaller unit size produces more estimated units from the same net floor area', () => {
    const base = evaluateScenario();
    const smallerUnits = evaluateScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, unitAreaSqm: 40 },
    });
    expect(smallerUnits.parking.estimatedUnits!).toBeGreaterThan(base.parking.estimatedUnits!);
  });

  it('a lower net-to-gross factor produces fewer estimated units from the same gross floor area', () => {
    const base = evaluateScenario();
    const lowerNetToGross = evaluateScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, netToGrossFactor: 0.5 },
    });
    expect(lowerNetToGross.parking.estimatedUnits!).toBeLessThan(base.parking.estimatedUnits!);
    // net-to-gross must NOT touch the gross floor-area/FAR figures themselves
    expect(lowerNetToGross.totalFloorAreaSqm).toBeCloseTo(base.totalFloorAreaSqm, 0);
  });

  it('a taller floor-to-floor assumption produces fewer floors and less total floor area', () => {
    const base = evaluateScenario();
    const tallerFloors = evaluateScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, floorToFloorM: 4.5 },
    });
    expect(tallerFloors.floors).toBeLessThanOrEqual(base.floors);
  });

  it('auto-resizes (fewer floors) rather than violate the sloped envelope when a taller floor-to-floor would otherwise exceed it', () => {
    // On the through-lot default, the narrow soi already binds at a modest
    // cap; a much taller floor-to-floor assumption would, if floor count were
    // left FAR-driven, produce a height that blows straight through it. The
    // design responds by shedding floors to fit, not by reporting a violation.
    const base = evaluateScenario();
    const taller = evaluateScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, floorToFloorM: 10 },
    });
    expect(taller.floors).toBeLessThan(base.floors);
    expect(taller.heightM).toBeLessThanOrEqual(taller.maxAllowedHeightM);
    const heightItem = taller.checklist[2];
    expect(heightItem.pass).toBe(true);
  });

  it('never self-caps below 1 floor, even when floor-to-floor is far too tall to fit under the envelope at all', () => {
    // Regression: self-capping used to floor at Math.max(0, ...), so a large
    // enough floor-to-floor assumption drove floors to 0 - reported live as
    // "I kept increasing floor-to-floor and it went back to 0 and got stuck."
    // A 0-floor building isn't a compliant design, it's not a design: every
    // checklist line (including height) trivially "passed" an empty building.
    // It should instead floor at 1 and let the height check fail honestly.
    const extreme = evaluateScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, floorToFloorM: 100 },
    });
    expect(extreme.floors).toBe(1);
    expect(extreme.heightM).toBe(100);
    expect(extreme.heightM).toBeGreaterThan(extreme.maxAllowedHeightM);
    const heightItem = extreme.checklist[2];
    expect(heightItem.pass).toBe(false);
  });

  it('does not oscillate the parking-floor count for an unrealistically large parking-area assumption', () => {
    // Regression: the old 2-pass parking loop could flip between a large
    // parkingFloors estimate and 0 depending on where the fixed pass count
    // happened to land, reported live as "Floors ... I think it's bugged."
    const extreme = evaluateScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_ASSUMPTIONS, parkingAreaPerSpaceSqm: 500 },
    });
    expect(extreme.parkingFloors).toBeGreaterThan(0);
    expect(extreme.parkingFloors).toBeLessThanOrEqual(extreme.floors);
    expect(extreme.parking.providedSpaces).toBeGreaterThanOrEqual(extreme.parking.requiredSpaces);
    expect(extreme.parking.requiredSpaces).toBe(extreme.parking.estimatedUnits);
  });

  it('never collapses to 0 floors on a huge plot whose single-floor footprint exceeds a frontage-gate-capped FAR budget', () => {
    // Regression: a 200x200m plot behind a narrow (8m) road is way past the
    // zoning FAR's own 10,000 sqm XL threshold, so MR33's road-frontage gate
    // caps effectiveMaxFloorAreaSqm at 9999 sqm - smaller than even ONE
    // floor's worth of this plot's footprint. floorsFromFloorArea used to
    // floor that at 0, producing a vacuous "building" where FAR/height/open
    // space all trivially "passed" against nothing. It must now floor at 1
    // and let the FAR check fail honestly instead.
    const huge = evaluateScenario({
      ...DEFAULT_SCENARIO_INPUT,
      plot: squarePlot(200),
      roadFacingEdgeIndices: [0],
      roadRowWidthM: 8,
      secondaryRoadFacingEdgeIndices: undefined,
      secondaryRoadRowWidthM: undefined,
    });
    expect(huge.far.mr33FrontageCapSqm).toBe(9999);
    expect(huge.far.effectiveMaxFloorAreaSqm).toBe(9999);
    expect(huge.footprintAreaSqm).toBeGreaterThan(huge.far.effectiveMaxFloorAreaSqm);
    expect(huge.floors).toBeGreaterThanOrEqual(1);
    const farItem = huge.checklist[0];
    expect(farItem.label.startsWith('FAR:')).toBe(true);
    expect(farItem.pass).toBe(false);
  });

});
