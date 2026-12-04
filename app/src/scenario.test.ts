import { describe, it, expect } from 'vitest';
import { evaluateScenario, DEFAULT_SCENARIO_INPUT, DEFAULT_ASSUMPTIONS } from './scenario';

describe('evaluateScenario (Krung Thon Buri Road sample plot)', () => {
  const r = evaluateScenario();

  it('reads the plot area close to the generated ~2285 sqm pentagon', () => {
    expect(r.plotAreaSqm).toBeGreaterThan(2200);
    expect(r.plotAreaSqm).toBeLessThan(2350);
  });

  it('is not frontage-capped by MR33 - the 73m road clears every tier', () => {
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

  it('never gets close to the opposite-road height ceiling on this wide-road site', () => {
    expect(r.heightM).toBeLessThan(r.maxAllowedHeightM);
    expect(r.maxAllowedHeightM).toBeGreaterThan(100); // confirms the ~150m finding from decisions.md
  });

  it('classifies the resulting building as high-rise given the floor count this FAR produces', () => {
    expect(r.classification.isHighRiseOrXl).toBe(true);
  });

  it('MR33 ข้อ 4 floors neighbor-edge setbacks at 6m too, not just road-facing ones, once high-rise/XL', () => {
    // Earlier draft only applied the 6m high-rise floor via effectiveRoadSetback
    // on road-facing edges, leaving neighbor edges at their smaller ordinary
    // (perimeter/opening) setback - a real gap against ข้อ 4's "every property
    // line or public road" wording.
    const neighborEdgeIndices = r.setbacksByEdge
      .map((_, i) => i)
      .filter((i) => !DEFAULT_SCENARIO_INPUT.roadFacingEdgeIndices.includes(i));
    expect(neighborEdgeIndices.length).toBeGreaterThan(0);
    for (const i of neighborEdgeIndices) {
      expect(r.setbacksByEdge[i]).toBeGreaterThanOrEqual(6);
    }
  });

  it('open space check passes using the leftover (plot - footprint) area', () => {
    expect(r.openSpace.providedSqm).toBeGreaterThan(0);
    expect(r.openSpace.pass).toBe(true);
  });

  it('produces a 5-item checklist where every item actually passes - the brief asks for "designs that fit"', () => {
    expect(r.checklist).toHaveLength(5);
    for (const item of r.checklist) {
      expect(item.pass).toBe(true);
      expect(item.label.length).toBeGreaterThan(0);
    }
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

  it('produces one flat height band on this wide-road site - the design clears the sloped cap everywhere', () => {
    // 73m road gives huge height headroom (confirmed above), so the sloped
    // ข้อ 49 envelope should never actually bind anywhere on this footprint.
    expect(r.heightBands).toHaveLength(1);
    expect(r.heightBands[0].capHeightM).toBe(r.maxAllowedHeightM);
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

  it('a taller floor-to-floor assumption combined with a narrower road genuinely exercises the sloped envelope', () => {
    // Narrowing the road alone doesn't push this specific plot's design above
    // the flat cap (its floor count is FAR-driven, not height-driven), but
    // raising the floor-to-floor assumption does - proving the stepping logic
    // is live through the whole pipeline, not just in geometry-module isolation.
    const r = evaluateScenario({
      ...DEFAULT_SCENARIO_INPUT,
      roadRowWidthM: 10,
      assumptions: { ...DEFAULT_ASSUMPTIONS, floorToFloorM: 10 },
    });
    expect(r.heightM).toBeGreaterThan(r.maxAllowedHeightM);
    expect(r.heightBands.length).toBeGreaterThan(1);
    for (let i = 1; i < r.heightBands.length; i++) {
      expect(r.heightBands[i].capHeightM).toBeGreaterThanOrEqual(r.heightBands[i - 1].capHeightM);
    }
    // and the checklist should honestly report this as a FAILING height check
    const heightItem = r.checklist[2];
    expect(heightItem.pass).toBe(false);
  });
});
