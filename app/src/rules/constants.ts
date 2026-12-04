// Sourced from ../../../docs/rules.json - every value here cites its clause there.
// Zone Y.8, Bangkok Comprehensive Plan B.E. 2556; Bangkok Building Control Bylaw B.E. 2544;
// Ministerial Regulation No. 33 (B.E. 2535).

export const ZONE_Y8 = {
  farMax: 6, // zoning_plan_2556 ข้อ 15(1)
  osrPercentOfFloorArea: 5, // zoning_plan_2556 ข้อ 15(2) - % of TOTAL FLOOR AREA, not plot
  osrLandscapedFraction: 0.5, // >=50% of that open space must be water-permeable/landscaped
} as const;

export const BYLAW_OPEN_SPACE_TO_PLOT = {
  residentialPercent: 30, // ข้อ 52(1)
  nonResidentialPercent: 10, // ข้อ 52(2)
} as const;

export const MR33 = {
  highRiseHeightThresholdM: 23, // ข้อ 1 - height >= 23m, no storey count
  xlSingleOrTotalFloorAreaSqm: 10000, // ข้อ 1 - total OR any single floor >= 10,000 sqm
  farCeiling: 10, // ข้อ 5 - hard ceiling regardless of zoning
  openSpaceResidentialPercent: 30, // ข้อ 6(1) - % of PLOT area
  openSpaceNonResidentialPercent: 10, // ข้อ 6(2)
  highRiseSetbackM: 6, // ข้อ 4 - from every property line/road, once high-rise/XL
  fireTruckAccessRoadWidthM: 6, // ข้อ 3
  frontage: {
    // ข้อ 2 - road-frontage gate for high-rise OR XL buildings (either trigger applies)
    smallBuilding: { maxTotalFloorAreaSqm: 30000, minPlotSideM: 12, minRoadRowM: 10 },
    largeBuilding: { minPlotSideM: 12, minRoadRowM: 18 }, // when total floor area > 30,000 sqm
  },
} as const;

export type RoadSetbackTier =
  | { maxRoadWidthM: number; setbackM: number; referenceLine: 'centerline' | 'boundary' }
  | { maxRoadWidthM: number; setbackFraction: number; referenceLine: 'centerline' | 'boundary' };

export const BYLAW_ROAD_SETBACK_TIERS: RoadSetbackTier[] = [
  // ข้อ 50 - ordinary (non-high-rise-specific) setback from road
  { maxRoadWidthM: 10, setbackM: 6, referenceLine: 'centerline' },
  { maxRoadWidthM: 20, setbackFraction: 0.1, referenceLine: 'boundary' }, // 1/10 of road width
  { maxRoadWidthM: Infinity, setbackM: 2, referenceLine: 'boundary' },
];

export interface OpeningSetbackTier {
  maxHeightM: number;
  minDistanceM: number;
}

export const BYLAW_OPENING_SETBACK: OpeningSetbackTier[] = [
  // ข้อ 54 - openings (windows/doors/vents) facing a private boundary.
  // Clause states "floor <=2 OR height <=9m" / "floor >=3 OR height >9m" - floor and
  // height describe the same physical point, so height is used as the sole authoritative
  // determinant here (avoids a contradictory AND/OR reading of the two).
  { maxHeightM: 9, minDistanceM: 2 },
  { maxHeightM: Infinity, minDistanceM: 3 },
];

export interface PerimeterSetbackTier {
  maxHeightM: number;
  minDistanceM: number;
  smallHouseExemptSqm?: number;
}

export const BYLAW_PERIMETER_SETBACK: [PerimeterSetbackTier, PerimeterSetbackTier] = [
  // ข้อ 55 - flat open space around the whole building
  { maxHeightM: 15, minDistanceM: 1, smallHouseExemptSqm: 300 },
  { maxHeightM: Infinity, minDistanceM: 2 },
];

export const PARKING = {
  // ข้อ 83(3), 84(3) - condo/apartment units
  triggerUnitAreaSqm: 60,
  spacesPerUnit: 1,
  bayWidthM: 2.4,
  bayLengthPerpendicularM: 5.0,
  drivewayTwoWayM: 6.0,
  drivewayOneWayM: 3.5,
  // Gross floor area budgeted per parking space when sizing a podium: bay area
  // is cited (ข้อ 86); the aisle/circulation share is an uncited industry
  // rule-of-thumb (no Thai regulation found that fixes total area per space
  // including circulation - see docs/rules.json condo_and_parking).
  bayAreaSqm: 12, // 2.4 x 5.0, ข้อ 86
  assumedAisleShareSqm: 18, // NOT cited - flagged assumption
  // ข้อ 83(6), 84(6) - office ("สำนักงาน"), ratio is per floor area, not per unit
  officeSqmPerSpace: 60,
  officeTriggerFloorAreaSqm: 300,
} as const;

export const MIN_ROOM_HEIGHT = {
  // mr55_2543 ข้อ 22 - legal minimum CLEAR floor-to-floor height by room use.
  // A verified citation, not an assumption. Residential value used below.
  residentialClearHeightM: 2.6,
} as const;

// 2.60m cited legal minimum (MIN_ROOM_HEIGHT.residentialClearHeightM) plus a
// ~0.6m allowance for slab/beam depth and MEP space above the ceiling - a
// typical construction figure for a Bangkok residential tower, NOT itself
// cited to a specific clause. See docs/rules.json minimum_room_height.
export const ASSUMED_STRUCTURAL_MEP_ALLOWANCE_M = 0.6;
export const FLOOR_TO_FLOOR_M = MIN_ROOM_HEIGHT.residentialClearHeightM + ASSUMED_STRUCTURAL_MEP_ALLOWANCE_M;

export const EIA_TRIGGER = {
  // Notification of Ministry of Natural Resources and Environment B.E. 2561
  minUnits: 80,
  minFloorAreaSqm: 4000,
} as const;

export const FAR_BONUS_CAP_PERCENT = 20; // zoning_plan_2556 ข้อ 51-57, optional, stacked, capped

export const SITE = {
  name: 'Krung Thon Buri Road, Khlong San',
  zone: 'Y.8',
  lat: 13.7196,
  lon: 100.5106,
  roadRowWidthM: 73.37, // user-measured; see docs/decisions.md for the judgment call on counting the canal
} as const;
