import {
  ZONE_Y8,
  BYLAW_OPEN_SPACE_TO_PLOT,
  MR33,
  BYLAW_ROAD_SETBACK_TIERS,
  BYLAW_OPENING_SETBACK,
  BYLAW_PERIMETER_SETBACK,
  PARKING,
  EIA_TRIGGER,
} from './constants';

export interface RoadFrontage {
  rowWidthM: number;
}

export interface FarResult {
  zoningMaxFloorAreaSqm: number;
  mr33FrontageCapSqm: number | null;
  mr33FarCeilingSqm: number;
  effectiveMaxFloorAreaSqm: number;
  bindingConstraint: 'zoning_far' | 'mr33_frontage_cap' | 'mr33_far_ceiling';
}

export function computeMaxFloorArea(plotAreaSqm: number, road: RoadFrontage): FarResult {
  const zoningMaxFloorAreaSqm = plotAreaSqm * ZONE_Y8.farMax;
  const mr33FarCeilingSqm = plotAreaSqm * MR33.farCeiling;

  let mr33FrontageCapSqm: number | null = null;
  if (road.rowWidthM < MR33.frontage.largeBuilding.minRoadRowM) {
    if (road.rowWidthM < MR33.frontage.smallBuilding.minRoadRowM) {
      mr33FrontageCapSqm = 0; // no high-rise/XL building allowed at all on this frontage
    } else {
      mr33FrontageCapSqm = MR33.frontage.smallBuilding.maxTotalFloorAreaSqm;
    }
  }

  const candidates: Array<[FarResult['bindingConstraint'], number]> = [
    ['zoning_far', zoningMaxFloorAreaSqm],
    ['mr33_far_ceiling', mr33FarCeilingSqm],
  ];
  if (mr33FrontageCapSqm !== null) candidates.push(['mr33_frontage_cap', mr33FrontageCapSqm]);

  const [bindingConstraint, effectiveMaxFloorAreaSqm] = candidates.reduce((min, cur) =>
    cur[1] < min[1] ? cur : min
  );

  return {
    zoningMaxFloorAreaSqm,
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
