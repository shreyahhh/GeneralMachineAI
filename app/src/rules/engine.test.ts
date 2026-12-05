import { describe, it, expect } from 'vitest';
import {
  computeMaxFloorArea,
  computeFarBonus,
  computeZoningOsr,
  computeBylawOpenSpace,
  computeHighRiseOpenSpace,
  worstCaseOpenSpace,
  classifyBuilding,
  bylawRoadSetback,
  effectiveRoadSetback,
  effectiveNeighborSetback,
  openingSetback,
  perimeterSetback,
  allowedHeightByOppositeRoad,
  parkingSpacesRequired,
  eiaRequired,
  estimateResidentialUnits,
  fireTruckAccessSatisfied,
  solveParkingFloors,
} from './engine';

describe('computeMaxFloorArea', () => {
  it('uses zoning FAR when the wide Krung Thon Buri frontage clears every MR33 tier', () => {
    const r = computeMaxFloorArea(2000, { rowWidthM: 73.37 });
    expect(r.zoningMaxFloorAreaSqm).toBe(12000);
    expect(r.mr33FrontageCapSqm).toBeNull();
    expect(r.effectiveMaxFloorAreaSqm).toBe(12000);
    expect(r.bindingConstraint).toBe('zoning_far');
  });

  it('blocks going high-rise/XL when the road is under 10m, but still allows an ordinary low-rise building', () => {
    // MR33's frontage gate only restricts a building that is ITSELF
    // high-rise/XL (ข้อ 2's own text names both explicitly) - an ordinary
    // building on the same narrow-road plot is unaffected. A plot whose full
    // zoning entitlement (12,000 sqm here) would itself be XL can still
    // legally build, just capped at just under the XL threshold instead of 0.
    const r = computeMaxFloorArea(2000, { rowWidthM: 8 });
    expect(r.mr33FrontageCapSqm).toBe(9999);
    expect(r.effectiveMaxFloorAreaSqm).toBe(9999);
    expect(r.bindingConstraint).toBe('mr33_frontage_cap');
  });

  it('ignores road width entirely when the plot is too small to reach the XL threshold anyway', () => {
    // 1000 sqm x FAR 6 = 6000 sqm, already under the 10,000 sqm XL floor-area
    // trigger - MR33 (frontage gate, FAR ceiling) never applies here, no
    // matter how narrow the road is, since the building can't be XL by floor
    // area and MR33 only restricts high-rise/XL buildings in the first place.
    const r = computeMaxFloorArea(1000, { rowWidthM: 5 });
    expect(r.zoningMaxFloorAreaSqm).toBe(6000);
    expect(r.mr33FrontageCapSqm).toBeNull();
    expect(r.effectiveMaxFloorAreaSqm).toBe(6000);
    expect(r.bindingConstraint).toBe('zoning_far');
  });

  it('caps at 30,000 sqm when the road is 10-18m and zoning would allow more', () => {
    const r = computeMaxFloorArea(10000, { rowWidthM: 14 });
    expect(r.zoningMaxFloorAreaSqm).toBe(60000);
    expect(r.mr33FrontageCapSqm).toBe(30000);
    expect(r.effectiveMaxFloorAreaSqm).toBe(30000);
    expect(r.bindingConstraint).toBe('mr33_frontage_cap');
  });

  it('is unaffected by the new optional FAR-bonus parameter when it is omitted (every pre-existing caller)', () => {
    const withoutArg = computeMaxFloorArea(2000, { rowWidthM: 73.37 });
    const withUndefined = computeMaxFloorArea(2000, { rowWidthM: 73.37 }, undefined);
    expect(withoutArg.effectiveMaxFloorAreaSqm).toBe(withUndefined.effectiveMaxFloorAreaSqm);
    expect(withoutArg.farBonus).toEqual({ items: [], totalBonusAreaSqm: 0, totalBonusPercent: 0 });
  });

  it('adds an opted-in bonus on top of the zoning entitlement', () => {
    // plotAreaSqm=2000, FAR 6 -> base zoning 12,000 sqm. 500 sqm of affordable
    // housing provided -> 4x bonus = 2000 sqm, well under the 20% cap (2400 sqm).
    const r = computeMaxFloorArea(2000, { rowWidthM: 73.37 }, {
      affordableHousing: { enabled: true, areaProvidedSqm: 500 },
    });
    expect(r.zoningMaxFloorAreaSqm).toBe(12000); // base figure unchanged
    expect(r.farBonus.totalBonusAreaSqm).toBeCloseTo(2000, 5);
    expect(r.effectiveMaxFloorAreaSqm).toBeCloseTo(14000, 5);
  });
});

describe('computeFarBonus', () => {
  const BASE_SQM = 10000; // round number for easy percent math
  const PLOT_SQM = 2000;

  it('returns no items and a zero bonus when every category is left disabled (the default)', () => {
    const r = computeFarBonus(BASE_SQM, PLOT_SQM);
    expect(r.items).toEqual([]);
    expect(r.totalBonusAreaSqm).toBe(0);
    expect(r.totalBonusPercent).toBe(0);
  });

  it('affordable housing: bonus area is 4x what was provided, under the cap', () => {
    const r = computeFarBonus(BASE_SQM, PLOT_SQM, {
      affordableHousing: { enabled: true, areaProvidedSqm: 100 },
    });
    expect(r.items).toHaveLength(1);
    expect(r.items[0].bonusAreaSqm).toBeCloseTo(400, 5); // 4 x 100
  });

  it('affordable housing: a huge area provided is capped at 20% of base, not left uncapped', () => {
    const r = computeFarBonus(BASE_SQM, PLOT_SQM, {
      affordableHousing: { enabled: true, areaProvidedSqm: 100000 },
    });
    expect(r.items[0].bonusAreaSqm).toBeCloseTo(2000, 5); // 20% of 10,000
  });

  it('public open space: bonus area is 5x what was provided', () => {
    const r = computeFarBonus(BASE_SQM, PLOT_SQM, {
      publicOpenSpace: { enabled: true, areaProvidedSqm: 100 },
    });
    expect(r.items[0].bonusAreaSqm).toBeCloseTo(500, 5); // 5 x 100
  });

  it('transit parking: bonus area is 30 sqm per extra space provided', () => {
    const r = computeFarBonus(BASE_SQM, PLOT_SQM, {
      transitParking: { enabled: true, extraSpacesProvided: 10 },
    });
    expect(r.items[0].bonusAreaSqm).toBeCloseTo(300, 5); // 30 x 10
  });

  it('water retention: below the 1 cbm/50sqm threshold gets nothing, meeting it unlocks the full 20% cap', () => {
    const requiredCbm = (PLOT_SQM / 50) * 1; // 40 cbm for a 2000 sqm plot
    const short = computeFarBonus(BASE_SQM, PLOT_SQM, {
      waterRetention: { enabled: true, retentionProvidedCbm: requiredCbm - 1 },
    });
    expect(short.items[0].bonusAreaSqm).toBe(0);

    const met = computeFarBonus(BASE_SQM, PLOT_SQM, {
      waterRetention: { enabled: true, retentionProvidedCbm: requiredCbm },
    });
    expect(met.items[0].bonusAreaSqm).toBeCloseTo(2000, 5); // the full 20% cap
  });

  it('green building: percent is clamped to the documented 5-20% range', () => {
    const tooLow = computeFarBonus(BASE_SQM, PLOT_SQM, {
      greenBuilding: { enabled: true, bonusPercent: 1 },
    });
    expect(tooLow.items[0].bonusAreaSqm).toBeCloseTo(500, 5); // clamped up to 5%

    const tooHigh = computeFarBonus(BASE_SQM, PLOT_SQM, {
      greenBuilding: { enabled: true, bonusPercent: 50 },
    });
    expect(tooHigh.items[0].bonusAreaSqm).toBeCloseTo(2000, 5); // clamped down to 20%
  });

  it('stacks multiple selected bonuses, but caps the STACKED total at 20% - not each category\'s own cap summed', () => {
    const r = computeFarBonus(BASE_SQM, PLOT_SQM, {
      affordableHousing: { enabled: true, areaProvidedSqm: 100000 }, // alone would hit the 20% cap
      publicOpenSpace: { enabled: true, areaProvidedSqm: 100000 }, // alone would also hit the 20% cap
    });
    expect(r.items).toHaveLength(2);
    expect(r.totalBonusAreaSqm).toBeCloseTo(2000, 5); // still just 20% of base, not 40%
    expect(r.totalBonusPercent).toBeCloseTo(20, 5);
  });

  // Regression: confirmed live - the UI patches `{ enabled: true }` alone the
  // moment a checkbox is first ticked, before the revealed number input has
  // a value typed into it, so the matching numeric field is genuinely absent
  // (not just zero) at that instant. `Math.max(0, undefined)` is `NaN`, which
  // silently propagated through floor count -> height -> the sloped-envelope
  // geometry engine and crashed there ("distance is required", from turf's
  // own required-argument check, which treats NaN as equivalent to missing)
  // - reported live as "if i select any option it just throws this error."
  // Every category must degrade to "contributes zero bonus" when enabled
  // with its number missing, never NaN, and must never throw either way.
  describe('an enabled category with its numeric field missing (the exact first-toggle UI state)', () => {
    it('affordable housing', () => {
      expect(() =>
        computeFarBonus(BASE_SQM, PLOT_SQM, { affordableHousing: { enabled: true } as any })
      ).not.toThrow();
      const r = computeFarBonus(BASE_SQM, PLOT_SQM, { affordableHousing: { enabled: true } as any });
      expect(r.items[0].bonusAreaSqm).toBe(0);
      expect(Number.isFinite(r.totalBonusAreaSqm)).toBe(true);
    });

    it('public open space', () => {
      const r = computeFarBonus(BASE_SQM, PLOT_SQM, { publicOpenSpace: { enabled: true } as any });
      expect(r.items[0].bonusAreaSqm).toBe(0);
      expect(Number.isFinite(r.totalBonusAreaSqm)).toBe(true);
    });

    it('transit parking', () => {
      const r = computeFarBonus(BASE_SQM, PLOT_SQM, { transitParking: { enabled: true } as any });
      expect(r.items[0].bonusAreaSqm).toBe(0);
      expect(Number.isFinite(r.totalBonusAreaSqm)).toBe(true);
    });

    it('water retention', () => {
      const r = computeFarBonus(BASE_SQM, PLOT_SQM, { waterRetention: { enabled: true } as any });
      expect(r.items[0].bonusAreaSqm).toBe(0);
      expect(Number.isFinite(r.totalBonusAreaSqm)).toBe(true);
    });

    it('green building - clamps the missing percent into the valid range rather than propagating NaN', () => {
      const r = computeFarBonus(BASE_SQM, PLOT_SQM, { greenBuilding: { enabled: true } as any });
      expect(Number.isFinite(r.items[0].bonusAreaSqm)).toBe(true);
      expect(Number.isFinite(r.totalBonusAreaSqm)).toBe(true);
    });

    it('feeds cleanly into computeMaxFloorArea end to end - the actual crash site was several layers downstream of here', () => {
      expect(() =>
        computeMaxFloorArea(PLOT_SQM, { rowWidthM: 20 }, { greenBuilding: { enabled: true } as any })
      ).not.toThrow();
      const result = computeMaxFloorArea(PLOT_SQM, { rowWidthM: 20 }, { greenBuilding: { enabled: true } as any });
      expect(Number.isFinite(result.effectiveMaxFloorAreaSqm)).toBe(true);
    });
  });
});

describe('open space checks', () => {
  it('zoning OSR (5% of floor area) and Bylaw OSR (30% of plot) coincide exactly at max FAR for Y.8', () => {
    const plotAreaSqm = 2000;
    const totalFloorAreaSqm = plotAreaSqm * 6; // max FAR
    const zoningOsr = computeZoningOsr(totalFloorAreaSqm);
    const bylawOsr = computeBylawOpenSpace(plotAreaSqm, true);
    expect(zoningOsr.requiredOpenSpaceSqm).toBe(600);
    expect(bylawOsr.requiredOpenSpaceSqm).toBe(600);
    expect(zoningOsr.requiredOpenSpaceSqm).toBe(bylawOsr.requiredOpenSpaceSqm);
  });

  it('requires 50% of the zoning open space to be landscaped/permeable', () => {
    const osr = computeZoningOsr(12000);
    expect(osr.requiredOpenSpaceSqm).toBe(600);
    expect(osr.requiredLandscapedSqm).toBe(300);
  });

  it('high-rise open space only applies once the building is high-rise or XL', () => {
    expect(computeHighRiseOpenSpace(2000, true, false)).toBeNull();
    const r = computeHighRiseOpenSpace(2000, true, true);
    expect(r?.requiredOpenSpaceSqm).toBe(600);
  });

  it('worstCaseOpenSpace picks the single largest requirement across all applicable checks', () => {
    const checks = [
      computeZoningOsr(12000), // 600
      computeBylawOpenSpace(2000, true), // 600
      computeHighRiseOpenSpace(2000, true, true), // 600
      computeBylawOpenSpace(2000, false), // 200 - should lose
    ];
    const worst = worstCaseOpenSpace(checks);
    expect(worst.requiredOpenSpaceSqm).toBe(600);
  });
});

describe('classifyBuilding', () => {
  it('flags high-rise purely on height, no storey count involved', () => {
    expect(classifyBuilding(23, 5000, 2000).isHighRise).toBe(true);
    expect(classifyBuilding(22.9, 5000, 2000).isHighRise).toBe(false);
  });

  it('flags XL on total floor area OR any single floor, independent of height', () => {
    expect(classifyBuilding(10, 15000, 2000).isXl).toBe(true);
    expect(classifyBuilding(10, 5000, 10000).isXl).toBe(true);
    expect(classifyBuilding(10, 5000, 2000).isXl).toBe(false);
  });
});

describe('bylawRoadSetback', () => {
  it('uses the centerline for narrow roads and the boundary for wider ones', () => {
    expect(bylawRoadSetback(8)).toEqual({ setbackM: 6, referenceLine: 'centerline' });
    expect(bylawRoadSetback(15)).toEqual({ setbackM: 1.5, referenceLine: 'boundary' });
    expect(bylawRoadSetback(73.37)).toEqual({ setbackM: 2, referenceLine: 'boundary' });
  });
});

describe('effectiveRoadSetback', () => {
  it('uses the larger of the ordinary and high-rise-specific setback', () => {
    expect(effectiveRoadSetback(73.37, false)).toBe(2);
    expect(effectiveRoadSetback(73.37, true)).toBe(6);
  });
});

describe('effectiveNeighborSetback', () => {
  it('MR33 ข้อ 4 floors every edge (not just road-facing ones) at 6m once high-rise/XL', () => {
    // a neighbor edge's ordinary setback (perimeter/opening) is often <6m -
    // the high-rise floor must still raise it to 6m, same as a road edge does.
    expect(effectiveNeighborSetback(3, false)).toBe(3);
    expect(effectiveNeighborSetback(3, true)).toBe(6);
    expect(effectiveNeighborSetback(8, true)).toBe(8); // already above the 6m floor
  });
});

describe('openingSetback / perimeterSetback', () => {
  it('steps from 2m to 3m above 9m height', () => {
    expect(openingSetback(9)).toBe(2);
    expect(openingSetback(9.01)).toBe(3);
  });

  it('steps from 1m to 2m above 15m height, with a small-house exemption', () => {
    expect(perimeterSetback(15, 2000)).toBe(1);
    expect(perimeterSetback(16, 2000)).toBe(2);
    expect(perimeterSetback(10, 250)).toBe(0);
  });
});

describe('allowedHeightByOppositeRoad', () => {
  it('reflects the ~150m allowance on the Krung Thon Buri frontage', () => {
    // building face sits at the 2m ordinary setback; opposite curb is the full 73.37m away
    const distanceToOppositeCurbM = 2 + 73.37;
    expect(allowedHeightByOppositeRoad(distanceToOppositeCurbM)).toBeCloseTo(150.74, 1);
  });
});

describe('parkingSpacesRequired', () => {
  it('requires one space per unit >=60 sqm, and none for smaller studio units', () => {
    const units = [{ areaSqm: 65 }, { areaSqm: 90 }, { areaSqm: 45 }];
    expect(parkingSpacesRequired(units)).toBe(2);
  });
});

describe('solveParkingFloors', () => {
  const unitsRequiringOneSpaceEach = (count: number) =>
    parkingSpacesRequired(Array.from({ length: count }, () => ({ areaSqm: 65 })));

  it('finds the smallest parking-floor count whose supply covers demand, for an ordinary assumption', () => {
    // 10 floors total, 1260 sqm footprint, 65 sqm units, 0.8 net-to-gross, 30 sqm/space -
    // same numbers as the real default site, where 3 parking floors is already known-correct.
    const solution = solveParkingFloors(
      10,
      (pf) => pf * 1260,
      (pf) => (10 - pf) * 1260,
      30,
      (areaSqm) => unitsRequiringOneSpaceEach(Math.floor((areaSqm * 0.8) / 65))
    );
    expect(solution.parkingFloors).toBe(3);
    expect(solution.providedSpaces).toBeGreaterThanOrEqual(solution.requiredSpaces);
  });

  it('does not oscillate for an unrealistically large parking-area-per-space assumption', () => {
    // Regression: the fixed 2-pass loop this replaced could flip between a
    // large parkingFloors estimate and 0 forever for a large enough
    // parking-area assumption, because demand collapses to 0 once
    // upperFloorAreaSqm is clamped to 0 (reported as "the Floors stat looks
    // bugged" by a user testing the live UI). The monotonic scan always
    // settles on a single consistent answer instead.
    const solution = solveParkingFloors(
      10,
      (pf) => pf * 1260,
      (pf) => (10 - pf) * 1260,
      500, // unrealistically large sqm/space
      (areaSqm) => unitsRequiringOneSpaceEach(Math.floor((areaSqm * 0.8) / 65))
    );
    expect(solution.parkingFloors).toBeGreaterThan(0);
    expect(solution.parkingFloors).toBeLessThanOrEqual(10);
    expect(solution.providedSpaces).toBeGreaterThanOrEqual(solution.requiredSpaces);
  });

  it('never returns more parking floors than are physically available', () => {
    const solution = solveParkingFloors(
      5,
      (pf) => pf * 1000,
      (pf) => (5 - pf) * 1000,
      1000, // demand would need far more floors than exist
      (areaSqm) => unitsRequiringOneSpaceEach(Math.floor(areaSqm / 65))
    );
    expect(solution.parkingFloors).toBeLessThanOrEqual(5);
  });
});

describe('eiaRequired', () => {
  it('triggers on unit count OR floor area, either alone', () => {
    expect(eiaRequired(80, 1000)).toBe(true);
    expect(eiaRequired(10, 4000)).toBe(true);
    expect(eiaRequired(10, 1000)).toBe(false);
  });
});

describe('estimateResidentialUnits', () => {
  it('is the single shared formula both designs use - net-to-gross first, then divide by unit size', () => {
    expect(estimateResidentialUnits(10000, 0.8, 65)).toBe(Math.floor((10000 * 0.8) / 65));
    expect(estimateResidentialUnits(10000, 1.0, 65)).toBeGreaterThan(estimateResidentialUnits(10000, 0.8, 65));
  });
});

describe('fireTruckAccessSatisfied', () => {
  it('is trivially satisfied below high-rise/XL - ข้อ 3 only applies once that threshold is crossed', () => {
    expect(fireTruckAccessSatisfied([2, 3, 2], false)).toBe(true);
  });

  it('requires EVERY edge to clear 6m once high-rise/XL, not just a setback somewhere', () => {
    expect(fireTruckAccessSatisfied([6, 6, 6, 6], true)).toBe(true);
    expect(fireTruckAccessSatisfied([6, 6, 3, 6], true)).toBe(false); // one edge under 6m breaks the loop
  });
});
