import { describe, it, expect } from 'vitest';
import { evaluateScenario } from './scenario';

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
});
