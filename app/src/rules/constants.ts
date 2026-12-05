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

// Design default for the editable "parking area per space" input (App.tsx) -
// bayAreaSqm (cited, ข้อ 86) + assumedAisleShareSqm (NOT cited, see above).
export const DEFAULT_PARKING_AREA_PER_SPACE_SQM = PARKING.bayAreaSqm + PARKING.assumedAisleShareSqm;

// Design default for the editable "unit size" input (App.tsx) - not cited to
// any clause; a plausible 1-2BR Bangkok condo unit size used only to turn a
// floor-area budget into an estimated unit count for parking/EIA purposes.
export const DEFAULT_UNIT_AREA_SQM = 65;

// Design default for the editable "net-to-gross factor" input (App.tsx) - the
// share of a floor's GROSS area (the legally-defined "พื้นที่อาคาร" used for
// FAR/parking-ratio math) that ends up as NET sellable/usable unit area once
// corridors, cores, risers and walls are subtracted. Not cited to any clause;
// a typical mid-to-high-rise Bangkok residential figure. Applied ONLY when
// estimating unit count (and the EIA/parking-count math derived from it) -
// never to the gross floor-area figures the law itself defines and measures
// FAR/parking ratios against.
export const DEFAULT_NET_TO_GROSS_FACTOR = 0.8;

export const MIN_ROOM_HEIGHT = {
  // mr55_2543 ข้อ 22 - legal minimum vertical clearance by room use. The
  // clause's own closing line says "ระยะดิ่งตามวรรคหนึ่งให้วัดจากพื้นถึงพื้น"
  // (measured FLOOR TO FLOOR) - this is already a complete floor-to-floor
  // figure, not a clear-ceiling-height-excluding-slab figure. An earlier
  // draft wrongly added a further ~0.6m "structural/MEP" allowance on top of
  // it, double-counting what the clause already includes. Corrected.
  residentialFloorToFloorM: 2.6,
  officeFloorToFloorM: 3.0, // same clause, same table, row 2 ("สำนักงาน")
} as const;

// Design default for the editable "floor-to-floor height" input (App.tsx) -
// a design assumption, not a decomposition of the cited legal minimum above.
// It happens to exceed both legal minimums (2.6/3.0m), which is realistic -
// real towers build taller than the bare legal minimum - but the tool does
// NOT compute it as "minimum + allowance"; it's a single assumed value the
// user can edit, with the cited minimum shown alongside it for reference.
export const DEFAULT_FLOOR_TO_FLOOR_M = 3.2;

export const EIA_TRIGGER = {
  // Notification of Ministry of Natural Resources and Environment B.E. 2561
  minUnits: 80,
  minFloorAreaSqm: 4000,
} as const;

// zoning_plan_2556 ข้อ 51-57 - optional incentive FAR bonuses, each opt-in and
// off by default (docs/rules.json's far_bonus_system). Every category is
// individually capped at FAR_BONUS_CAP_PERCENT of the plot's base zoning FAR
// entitlement, and the STACKED total across every selected category is also
// capped at the same FAR_BONUS_CAP_PERCENT - not each category's cap summed,
// since the clause caps the combined bonus, not each source independently.
export const FAR_BONUS_CAP_PERCENT = 20;

export const FAR_BONUS = {
  // ข้อ 52 - affordable/existing-resident housing: bonus floor area <= 4x the
  // affordable floor area actually provided.
  affordableHousingMultiplier: 4,
  // ข้อ 53 - public open space/plaza: bonus floor area <= 5x the public space
  // provided. Only available in zones Y.8-Y.10 and พ.2-พ.5 (docs/rules.json) -
  // this tool's site is Y.8, so it's offered; a different zone would need its
  // own zone check before offering this checkbox.
  publicOpenSpaceMultiplier: 5,
  publicOpenSpaceEligibleZones: ['Y.8', 'Y.9', 'Y.10', 'พ.2', 'พ.3', 'พ.4', 'พ.5'],
  // ข้อ 54 - transit-area public parking: bonus floor area <= 30 sqm per
  // extra car space provided, near a named BTS/MRT station only (not
  // geometrically checkable here - left to the user to confirm before
  // opting in, same as the other site-specific judgment calls this tool
  // already surfaces rather than silently assumes).
  transitParkingSqmPerSpace: 30,
  // ข้อ 55 - stormwater retention: >=1 cbm retained per 50 sqm of plot area
  // unlocks the bonus. docs/rules.json's sourcing didn't resolve a finer
  // scaling curve above that threshold (only "based on >=1 cbm/50 sqm, up to
  // +20%") - modeled here as a threshold-gated bonus at the full cap once
  // met, an explicit judgment call pending a finer-grained source.
  waterRetentionCbmPer50Sqm: 1,
  // ข้อ 56 - green-building certification, tiered +5% to +20% by level. The
  // exact tier-name-to-percent table wasn't re-verified for this feature (the
  // primary source wasn't re-read), so this exposes the documented RANGE as
  // a direct percent input rather than fabricating named tiers (e.g.
  // "Gold" = X%) without a citation backing the mapping.
  greenBuildingMinPercent: 5,
  greenBuildingMaxPercent: 20,
} as const;

// Design C (Courtyard/L-block) massing assumption: how deep the perimeter
// block is, i.e. how far in from the outer footprint edge the courtyard void
// starts. Not a cited legal minimum - a realistic double-loaded-corridor
// block depth (one row of rooms + a corridor on each side), same "design
// choice, not legal minimum" status as floor-to-floor height or unit size.
// This is only the DEFAULT - it's an editable assumption (ScenarioAssumptions
// .courtyardRingDepthM), same pattern as the other three.
export const DEFAULT_COURTYARD_RING_DEPTH_M = 11;

export const SITE = {
  name: 'Krung Thon Buri Road near Soi Krung Thonburi 6, Khlong San',
  zone: 'Y.8',
  lat: 13.7196,
  lon: 100.5106,
  // Superseded 2026-12-04: new default site is a through lot between Krung
  // Thon Buri Road (main, north edge) and Soi Krung Thonburi 6 (south edge).
  // 77.70m is the user's own satellite property-line-to-property-line
  // measurement (±3m) at this specific location - a different methodology
  // than the earlier 73.37m Google-Maps-tool reading at a different point
  // along the same road. See docs/decisions.md for both measurements and why
  // the gap between them doesn't change any rule outcome on this site.
  roadRowWidthM: 77.7,
  // Soi Krung Thonburi 6 - measured via Google Maps, building-line to
  // building-line.
  soiRowWidthM: 4,
} as const;
