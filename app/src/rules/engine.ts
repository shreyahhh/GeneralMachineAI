import {
  ZONE_Y8,
  BYLAW_OPEN_SPACE_TO_PLOT,
  MR33,
  BYLAW_ROAD_SETBACK_TIERS,
  BYLAW_OPENING_SETBACK,
  BYLAW_PERIMETER_SETBACK,
  PARKING,
  EIA_TRIGGER,
  FAR_BONUS,
  FAR_BONUS_CAP_PERCENT,
} from './constants';

export interface RoadFrontage {
  rowWidthM: number;
}

export interface FarResult {
  zoningMaxFloorAreaSqm: number;
  farBonus: FarBonusResult;
  mr33FrontageCapSqm: number | null;
  mr33FarCeilingSqm: number;
  effectiveMaxFloorAreaSqm: number;
  bindingConstraint: 'zoning_far' | 'mr33_frontage_cap' | 'mr33_far_ceiling';
}

export interface FarBonusInputs {
  affordableHousing?: { enabled: boolean; areaProvidedSqm: number };
  publicOpenSpace?: { enabled: boolean; areaProvidedSqm: number };
  transitParking?: { enabled: boolean; extraSpacesProvided: number };
  waterRetention?: { enabled: boolean; retentionProvidedCbm: number };
  greenBuilding?: { enabled: boolean; bonusPercent: number };
}

export interface FarBonusItem {
  key: 'affordableHousing' | 'publicOpenSpace' | 'transitParking' | 'waterRetention' | 'greenBuilding';
  label: string;
  clause: string;
  bonusAreaSqm: number;
}

export interface FarBonusResult {
  items: FarBonusItem[];
  /** Stacked bonus, already capped at FAR_BONUS_CAP_PERCENT of baseZoningFloorAreaSqm. */
  totalBonusAreaSqm: number;
  totalBonusPercent: number;
}

/**
 * zoning_plan_2556 ข้อ 51-57: optional, opt-in, off-by-default FAR bonuses,
 * each citing its own clause. Every category is individually capped at
 * FAR_BONUS_CAP_PERCENT of the plot's base zoning entitlement (each clause's
 * own "up to +20%" language), and the combined stacked total is ALSO capped
 * at FAR_BONUS_CAP_PERCENT (the clause set's own stacking cap) - so selecting
 * several at once can't exceed the single +20% ceiling the law actually
 * allows. All inputs default to disabled; calling this with no inputs at all
 * (every existing caller before this feature existed) returns a zero bonus,
 * changing nothing about any previously-computed FAR number.
 */
/** Reads a numeric field off a FAR-bonus category input, defaulting to 0 for
 * anything that isn't a finite number - a category can be `enabled: true`
 * with its numeric field still absent/undefined the moment the checkbox is
 * first ticked (confirmed live: the UI patches `{ enabled: true }` alone on
 * that first toggle, before the user has typed anything into the revealed
 * number input), and `Math.max(0, undefined)` is `NaN`, not 0. That NaN was
 * silently reaching `computeMaxFloorArea` -> floor count -> height -> the
 * sloped-envelope geometry engine, which has no way to inset a polygon by a
 * NaN distance and threw ("distance is required", from turf's own
 * `!value && value !== 0` style required-argument check, which treats NaN as
 * equivalent to missing). Guarding it here, at the one place every FAR-bonus
 * number is read, fixes the crash for whichever category is enabled first -
 * the UI's own missing default was only one of potentially several ways a
 * caller could hand this function an incomplete input.
 */
function numericOrZero(value: number | undefined): number {
  return Number.isFinite(value) ? (value as number) : 0;
}

export function computeFarBonus(
  baseZoningFloorAreaSqm: number,
  plotAreaSqm: number,
  inputs: FarBonusInputs = {}
): FarBonusResult {
  const perCategoryCapSqm = baseZoningFloorAreaSqm * (FAR_BONUS_CAP_PERCENT / 100);
  const items: FarBonusItem[] = [];

  if (inputs.affordableHousing?.enabled) {
    const rawSqm =
      Math.max(0, numericOrZero(inputs.affordableHousing.areaProvidedSqm)) * FAR_BONUS.affordableHousingMultiplier;
    items.push({
      key: 'affordableHousing',
      label: 'Affordable / existing-resident housing provided',
      clause: 'zoning_plan_2556 ข้อ 52',
      bonusAreaSqm: Math.min(rawSqm, perCategoryCapSqm),
    });
  }
  if (inputs.publicOpenSpace?.enabled) {
    const rawSqm =
      Math.max(0, numericOrZero(inputs.publicOpenSpace.areaProvidedSqm)) * FAR_BONUS.publicOpenSpaceMultiplier;
    items.push({
      key: 'publicOpenSpace',
      label: 'Public open space / plaza provided',
      clause: 'zoning_plan_2556 ข้อ 53 (Y.8-Y.10, พ.2-พ.5 only)',
      bonusAreaSqm: Math.min(rawSqm, perCategoryCapSqm),
    });
  }
  if (inputs.transitParking?.enabled) {
    const rawSqm =
      Math.max(0, numericOrZero(inputs.transitParking.extraSpacesProvided)) * FAR_BONUS.transitParkingSqmPerSpace;
    items.push({
      key: 'transitParking',
      label: 'Extra public parking near a named BTS/MRT station',
      clause: 'zoning_plan_2556 ข้อ 54 (transit-area sites only)',
      bonusAreaSqm: Math.min(rawSqm, perCategoryCapSqm),
    });
  }
  if (inputs.waterRetention?.enabled) {
    const requiredCbm = plotAreaSqm > 0 ? (plotAreaSqm / 50) * FAR_BONUS.waterRetentionCbmPer50Sqm : Infinity;
    const meetsThreshold = Math.max(0, numericOrZero(inputs.waterRetention.retentionProvidedCbm)) >= requiredCbm;
    items.push({
      key: 'waterRetention',
      label: 'Stormwater retention capacity provided',
      clause: 'zoning_plan_2556 ข้อ 55',
      bonusAreaSqm: meetsThreshold ? perCategoryCapSqm : 0,
    });
  }
  if (inputs.greenBuilding?.enabled) {
    const pct = Math.min(
      FAR_BONUS.greenBuildingMaxPercent,
      Math.max(FAR_BONUS.greenBuildingMinPercent, numericOrZero(inputs.greenBuilding.bonusPercent))
    );
    items.push({
      key: 'greenBuilding',
      label: `Green-building certification (${pct}%)`,
      clause: 'zoning_plan_2556 ข้อ 56',
      bonusAreaSqm: Math.min(baseZoningFloorAreaSqm * (pct / 100), perCategoryCapSqm),
    });
  }

  const rawTotalSqm = items.reduce((sum, item) => sum + item.bonusAreaSqm, 0);
  const totalBonusAreaSqm = Math.min(rawTotalSqm, perCategoryCapSqm);
  return {
    items,
    totalBonusAreaSqm,
    totalBonusPercent: baseZoningFloorAreaSqm > 0 ? (totalBonusAreaSqm / baseZoningFloorAreaSqm) * 100 : 0,
  };
}

export function computeMaxFloorArea(
  plotAreaSqm: number,
  road: RoadFrontage,
  farBonusInputs?: FarBonusInputs
): FarResult {
  const zoningMaxFloorAreaSqm = plotAreaSqm * ZONE_Y8.farMax;
  const farBonus = computeFarBonus(zoningMaxFloorAreaSqm, plotAreaSqm, farBonusInputs);
  const zoningMaxFloorAreaSqmWithBonus = zoningMaxFloorAreaSqm + farBonus.totalBonusAreaSqm;
  const mr33FarCeilingSqm = plotAreaSqm * MR33.farCeiling;

  // MR33's frontage gate (ข้อ 2) and 10:1 FAR ceiling (ข้อ 5) both apply ONLY
  // to a building that is itself high-rise or XL (the clause text names both
  // explicitly - see docs/rules.json's road_frontage_gate_for_high_rise_and_xl).
  // An earlier version applied these unconditionally to every plot, so a
  // narrow-road plot came back with effectiveMaxFloorAreaSqm: 0 - reporting
  // that NOTHING can be built, when the law only bars going high-rise/XL
  // there; an ordinary low-rise building is still fully legal under plain
  // zoning FAR. If the plot's full zoning entitlement doesn't even reach the
  // XL floor-area threshold, a low-rise design can use all of it - MR33 never
  // triggers, frontage width is irrelevant.
  //
  // Height-based high-rise status (>=23m) isn't resolvable here - footprint,
  // floor count, and height are all decided downstream of this function, and
  // would depend circularly on what this function returns. Floor area alone
  // is used as the classification proxy (same simplification the rest of the
  // pipeline already relies on via isHighRiseOrXlByFloorArea in scenario.ts):
  // XL triggers on floor area alone, independent of height, so a project
  // whose full zoning entitlement already clears that threshold is
  // unavoidably XL regardless of what height it ends up at. This is accepted
  // as a documented scoping boundary, not resolved further: a plot that stays
  // under the XL floor-area threshold but is still forced past 23m by a small
  // footprint would not have its frontage re-checked for the height-only
  // high-rise case. Realistic for the large majority of real developments
  // (which build well past 10,000 sqm once a plot is big enough to matter),
  // not airtight for every conceivable plot/footprint combination.
  if (zoningMaxFloorAreaSqmWithBonus < MR33.xlSingleOrTotalFloorAreaSqm) {
    return {
      zoningMaxFloorAreaSqm,
      farBonus,
      mr33FrontageCapSqm: null,
      mr33FarCeilingSqm,
      effectiveMaxFloorAreaSqm: zoningMaxFloorAreaSqmWithBonus,
      bindingConstraint: 'zoning_far',
    };
  }

  let mr33FrontageCapSqm: number | null = null;
  if (road.rowWidthM < MR33.frontage.largeBuilding.minRoadRowM) {
    if (road.rowWidthM < MR33.frontage.smallBuilding.minRoadRowM) {
      // No road here qualifies this plot for a high-rise/XL building at all -
      // but the project can still legally build an ordinary one, by choosing
      // to stay just under the XL floor-area threshold rather than using its
      // full (would-be-XL) zoning entitlement. That voluntary cap, not zero,
      // is the real legal ceiling on this frontage.
      mr33FrontageCapSqm = MR33.xlSingleOrTotalFloorAreaSqm - 1;
    } else {
      mr33FrontageCapSqm = MR33.frontage.smallBuilding.maxTotalFloorAreaSqm;
    }
  }

  const candidates: Array<[FarResult['bindingConstraint'], number]> = [
    ['zoning_far', zoningMaxFloorAreaSqmWithBonus],
    ['mr33_far_ceiling', mr33FarCeilingSqm],
  ];
  if (mr33FrontageCapSqm !== null) candidates.push(['mr33_frontage_cap', mr33FrontageCapSqm]);

  const [bindingConstraint, effectiveMaxFloorAreaSqm] = candidates.reduce((min, cur) =>
    cur[1] < min[1] ? cur : min
  );

  return {
    zoningMaxFloorAreaSqm,
    farBonus,
    mr33FrontageCapSqm,
    mr33FarCeilingSqm,
    effectiveMaxFloorAreaSqm,
    bindingConstraint,
  };
}

export interface OsrResult {
  requiredOpenSpaceSqm: number;
  requiredLandscapedSqm: number;
  basis: 'floor_area' | 'plot_area';
}

export function computeZoningOsr(totalFloorAreaSqm: number): OsrResult {
  const requiredOpenSpaceSqm = totalFloorAreaSqm * (ZONE_Y8.osrPercentOfFloorArea / 100);
  return {
    requiredOpenSpaceSqm,
    requiredLandscapedSqm: requiredOpenSpaceSqm * ZONE_Y8.osrLandscapedFraction,
    basis: 'floor_area',
  };
}

export function computeBylawOpenSpace(plotAreaSqm: number, isResidential: boolean): OsrResult {
  const pct = isResidential
    ? BYLAW_OPEN_SPACE_TO_PLOT.residentialPercent
    : BYLAW_OPEN_SPACE_TO_PLOT.nonResidentialPercent;
  return {
    requiredOpenSpaceSqm: plotAreaSqm * (pct / 100),
    requiredLandscapedSqm: 0,
    basis: 'plot_area',
  };
}

export function computeHighRiseOpenSpace(
  plotAreaSqm: number,
  isResidential: boolean,
  isHighRiseOrXl: boolean
): OsrResult | null {
  if (!isHighRiseOrXl) return null;
  const pct = isResidential
    ? MR33.openSpaceResidentialPercent
    : MR33.openSpaceNonResidentialPercent;
  return {
    requiredOpenSpaceSqm: plotAreaSqm * (pct / 100),
    requiredLandscapedSqm: 0,
    basis: 'plot_area',
  };
}

export function worstCaseOpenSpace(checks: Array<OsrResult | null>): OsrResult {
  const valid = checks.filter((c): c is OsrResult => c !== null);
  return valid.reduce((max, cur) =>
    cur.requiredOpenSpaceSqm > max.requiredOpenSpaceSqm ? cur : max
  );
}

export function classifyBuilding(
  heightM: number,
  totalFloorAreaSqm: number,
  maxSingleFloorAreaSqm: number
) {
  const isHighRise = heightM >= MR33.highRiseHeightThresholdM;
  const isXl =
    totalFloorAreaSqm >= MR33.xlSingleOrTotalFloorAreaSqm ||
    maxSingleFloorAreaSqm >= MR33.xlSingleOrTotalFloorAreaSqm;
  return { isHighRise, isXl, isHighRiseOrXl: isHighRise || isXl };
}

export interface SetbackResult {
  setbackM: number;
  referenceLine: 'centerline' | 'boundary';
}

export function bylawRoadSetback(roadRowWidthM: number): SetbackResult {
  for (const tier of BYLAW_ROAD_SETBACK_TIERS) {
    if (roadRowWidthM < tier.maxRoadWidthM) {
      if ('setbackM' in tier) {
        return { setbackM: tier.setbackM, referenceLine: tier.referenceLine };
      }
      if ('setbackFraction' in tier) {
        return {
          setbackM: roadRowWidthM * tier.setbackFraction,
          referenceLine: tier.referenceLine,
        };
      }
    }
  }
  throw new Error('unreachable: tiers must cover [0, Infinity)');
}

export function effectiveRoadSetback(roadRowWidthM: number, isHighRiseOrXl: boolean): number {
  const ordinary = bylawRoadSetback(roadRowWidthM).setbackM;
  return isHighRiseOrXl ? Math.max(ordinary, MR33.highRiseSetbackM) : ordinary;
}

export function openingSetback(heightM: number): number {
  for (const tier of BYLAW_OPENING_SETBACK) {
    if (heightM <= tier.maxHeightM) return tier.minDistanceM;
  }
  return BYLAW_OPENING_SETBACK[BYLAW_OPENING_SETBACK.length - 1].minDistanceM;
}

export function perimeterSetback(heightM: number, buildingAreaSqm: number): number {
  const [small, large] = BYLAW_PERIMETER_SETBACK;
  if (heightM <= small.maxHeightM) {
    if (small.smallHouseExemptSqm && buildingAreaSqm <= small.smallHouseExemptSqm) return 0;
    return small.minDistanceM;
  }
  return large.minDistanceM;
}

// MR33 ข้อ 4: once a building is high-rise/XL, EVERY outer edge - not just
// the ones facing a public road - must sit >=6m from "เขตที่ดินของผู้อื่นหรือ
// ถนนสาธารณะ" (a neighboring property line OR a public road). An earlier
// draft only applied this floor to road-facing edges via effectiveRoadSetback
// and left neighbor-facing edges governed solely by the ordinary Bylaw
// perimeter/opening setbacks, which can be smaller than 6m - a real bug.
export function effectiveNeighborSetback(ordinaryNeighborSetbackM: number, isHighRiseOrXl: boolean): number {
  return isHighRiseOrXl ? Math.max(ordinaryNeighborSetbackM, MR33.highRiseSetbackM) : ordinaryNeighborSetbackM;
}

export function allowedHeightByOppositeRoad(distanceToOppositeCurbM: number): number {
  return 2 * distanceToOppositeCurbM;
}

export interface Unit {
  areaSqm: number;
}

export function parkingSpacesRequired(units: Unit[]): number {
  return units.filter((u) => u.areaSqm >= PARKING.triggerUnitAreaSqm).length * PARKING.spacesPerUnit;
}

// ข้อ 83(6), 84(6): office parking is area-based, not per-unit, and only
// triggers once total office floor area reaches 300 sqm.
export function officeParkingSpacesRequired(totalFloorAreaSqm: number): number {
  if (totalFloorAreaSqm < PARKING.officeTriggerFloorAreaSqm) return 0;
  return Math.ceil(totalFloorAreaSqm / PARKING.officeSqmPerSpace);
}

export function eiaRequired(unitCount: number, totalFloorAreaSqm: number): boolean {
  return unitCount >= EIA_TRIGGER.minUnits || totalFloorAreaSqm >= EIA_TRIGGER.minFloorAreaSqm;
}

// Shared by both designs - previously each inlined this formula separately,
// which is how they could silently drift apart. Net-to-gross converts the
// legally-defined GROSS floor area (what FAR/parking ratios are measured
// against) into an estimate of net sellable/usable area before dividing by
// an assumed unit size - this is the only place that conversion happens.
export function estimateResidentialUnits(
  grossFloorAreaSqm: number,
  netToGrossFactor: number,
  unitAreaSqm: number
): number {
  return Math.floor((grossFloorAreaSqm * netToGrossFactor) / unitAreaSqm);
}

// MR33 ข้อ 3: once high-rise/XL, a clear 6m-wide fire-truck access route must
// encircle the building. This is a path requirement (vehicle access all the
// way around), not merely "some edge has a 6m setback" - checking the
// MINIMUM setback across every edge once high-rise/XL is the correct proxy
// for whether a continuous 6m-wide clearance exists on all sides.
export function fireTruckAccessSatisfied(setbacksByEdge: number[], isHighRiseOrXl: boolean): boolean {
  if (!isHighRiseOrXl) return true; // ข้อ 3 only applies to high-rise/XL buildings
  return setbacksByEdge.every((s) => s >= MR33.fireTruckAccessRoadWidthM);
}

export interface ParkingFloorSolution {
  parkingFloors: number;
  requiredSpaces: number;
  providedSpaces: number;
}

/**
 * Finds the smallest number of floors to dedicate to parking so the parking
 * it provides covers the demand generated by whatever floor area is left for
 * the upper (residential/office) use - parking floor area counts toward the
 * same fixed FAR/floor-area budget, so devoting more floors to parking both
 * INCREASES supply and DECREASES the upper use's own demand for it.
 *
 * Both designs previously used a fixed 2-pass "estimate upper floor area,
 * derive demand, convert to a parking-floor count, repeat" loop. That can
 * OSCILLATE instead of converge for some assumption values (confirmed bug:
 * an unusually high parking-area-per-space assumption flips between a large
 * parkingFloors estimate and 0 every pass, because demand collapses to 0 the
 * moment upperFloorAreaSqm is clamped to 0, which then says 0 parking floors
 * are "enough," which un-clamps upperFloorAreaSqm back up, repeating forever
 * depending on where the fixed pass count happens to stop).
 *
 * Demand (required spaces, as a function of parkingFloors) is non-increasing
 * and supply (provided spaces) is non-decreasing in parkingFloors, so a
 * direct scan for the smallest parkingFloors where supply first meets demand
 * is well-posed, always terminates within `maxParkingFloors` steps, and never
 * oscillates.
 */
export function solveParkingFloors(
  maxParkingFloors: number,
  parkingFloorAreaSqm: (parkingFloors: number) => number,
  remainingUpperFloorAreaSqm: (parkingFloors: number) => number,
  parkingAreaPerSpaceSqm: number,
  requiredSpacesForUpperFloorArea: (upperFloorAreaSqm: number) => number
): ParkingFloorSolution {
  const solutionAt = (pf: number): ParkingFloorSolution => ({
    parkingFloors: pf,
    requiredSpaces: requiredSpacesForUpperFloorArea(Math.max(0, remainingUpperFloorAreaSqm(pf))),
    providedSpaces:
      parkingAreaPerSpaceSqm > 0 ? Math.floor(parkingFloorAreaSqm(pf) / parkingAreaPerSpaceSqm) : 0,
  });
  for (let pf = 0; pf <= maxParkingFloors; pf++) {
    const solution = solutionAt(pf);
    if (solution.providedSpaces >= solution.requiredSpaces) return solution;
  }
  return solutionAt(maxParkingFloors);
}
