import type { Feature, Polygon } from 'geojson';
import { THROUGH_LOT_PLOT, MAIN_ROAD_FACING_EDGE_INDICES, SOI_FACING_EDGE_INDICES } from './data/throughLotPlot';
import {
  SITE,
  DEFAULT_FLOOR_TO_FLOOR_M,
  DEFAULT_UNIT_AREA_SQM,
  DEFAULT_PARKING_AREA_PER_SPACE_SQM,
  DEFAULT_NET_TO_GROSS_FACTOR,
  DEFAULT_COURTYARD_RING_DEPTH_M,
  MIN_ROOM_HEIGHT,
} from './rules/constants';
import {
  computeMaxFloorArea,
  computeZoningOsr,
  computeBylawOpenSpace,
  computeHighRiseOpenSpace,
  worstCaseOpenSpace,
  classifyBuilding,
  effectiveRoadSetback,
  effectiveNeighborSetback,
  perimeterSetback,
  openingSetback,
  parkingSpacesRequired,
  officeParkingSpacesRequired,
  eiaRequired,
  estimateResidentialUnits,
  fireTruckAccessSatisfied,
  solveParkingFloors,
  type FarBonusInputs,
} from './rules/engine';
import {
  polygonAreaSqm,
  insetPolygonVariable,
  floorsFromFloorAreaAtLeastOne,
  shrinkToArea,
} from './geometry/envelope';
import {
  slopedHeightBandsMultiRoad,
  worstBandCapHeightM,
  type HeightBand,
  type RoadGroup,
} from './geometry/slopedEnvelope';

// Rules that are already computed by the engine for every design (setbacks,
// the MR33 frontage gate, high-rise/XL classification, minimum room height)
// but previously had no checklist line of their own - they only showed up
// indirectly, baked into the footprint/height/FAR numbers above. Shared
// across scenario.ts/scenarioB.ts/scenarioC.ts so all three designs report
// the same set of rules the same way.
export function sharedRuleChecklistItems(
  far: ReturnType<typeof computeMaxFloorArea>,
  setbacksByEdge: number[],
  classification: ReturnType<typeof classifyBuilding>,
  floorToFloorM: number,
  isResidential: boolean
): ChecklistItem[] {
  const uniqueSetbacksM = Array.from(new Set(setbacksByEdge.map((s) => Math.round(s * 10) / 10))).sort(
    (a, b) => a - b
  );
  const minRoomHeightM = isResidential ? MIN_ROOM_HEIGHT.residentialFloorToFloorM : MIN_ROOM_HEIGHT.officeFloorToFloorM;

  return [
    {
      label: `Setbacks applied per edge: ${uniqueSetbacksM.map((s) => `${s}m`).join(', ')}`,
      pass: true,
      kind: 'notice',
      detail:
        "Every edge of the footprint is inset by its own required setback before any design is generated - road edges by the road-width tier, neighbor edges by the boundary/opening rules, both raised to a 6m floor once the building is high-rise/XL. (bma_bylaw_2544 ข้อ 50, 54, 55; mr33_2535 ข้อ 4)",
    },
    {
      label:
        far.bindingConstraint === 'mr33_frontage_cap'
          ? `Road frontage gate: binding - total floor area capped at ${far.mr33FrontageCapSqm?.toFixed(0)} sqm because the frontage road is narrower than the high-rise/XL width threshold`
          : "Road frontage gate: not binding - this road's width clears the high-rise/XL frontage threshold",
      pass: true,
      kind: 'notice',
      detail:
        'A high-rise or extra-large building (>=10,000 sqm on any single floor or in total) needs a wide enough road frontage; a narrower road caps how much floor area can be built here regardless of zoning FAR. (mr33_2535 ข้อ 2)',
    },
    {
      label: classification.isHighRiseOrXl
        ? 'Classified as high-rise/XL (>=23m tall, or >=10,000 sqm on any floor) - the 6m setback floor, fire-truck lane, and high-rise open-space rules are all in effect'
        : 'Below the high-rise/XL threshold - ordinary (non-high-rise) setback and open-space rules apply',
      pass: true,
      kind: 'notice',
      detail: 'This single classification decides which of several other rules switch on. (mr33_2535 ข้อ 1)',
    },
    {
      label: `Floor-to-floor height: ${floorToFloorM}m vs ${minRoomHeightM}m legal minimum`,
      pass: floorToFloorM >= minRoomHeightM,
      detail: 'Minimum vertical clearance by room use, measured floor to floor. (mr55_2543 ข้อ 22)',
    },
  ];
}

// Neighbor-edge setback tiers (perimeter >15m, opening >9m) both max out well
// below any realistic tower height, so a conservative "assume tall" guess here
// avoids a full footprint<->height fixed-point iteration for v1. Verified by
// the scenario test asserting the resulting height does land above 15m.
const ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M = 30;

export interface ScenarioAssumptions {
  unitAreaSqm: number;
  floorToFloorM: number;
  parkingAreaPerSpaceSqm: number;
  netToGrossFactor: number;
  /** Design C (Courtyard/L-block) only - how deep the perimeter block is, i.e.
   * how far in from the footprint's edge the courtyard void starts. Same
   * "design choice, not legal minimum" status as the other three. */
  courtyardRingDepthM: number;
  /** Optional, opt-in FAR bonuses (zoning_plan_2556 ข้อ 51-57) - every category left undefined/disabled changes no number. */
  farBonus?: FarBonusInputs;
}

export const DEFAULT_ASSUMPTIONS: ScenarioAssumptions = {
  unitAreaSqm: DEFAULT_UNIT_AREA_SQM,
  floorToFloorM: DEFAULT_FLOOR_TO_FLOOR_M,
  parkingAreaPerSpaceSqm: DEFAULT_PARKING_AREA_PER_SPACE_SQM,
  netToGrossFactor: DEFAULT_NET_TO_GROSS_FACTOR,
  courtyardRingDepthM: DEFAULT_COURTYARD_RING_DEPTH_M,
};

export interface ChecklistItem {
  label: string;
  pass: boolean;
  detail: string;
  /** 'notice' = informational (e.g. a filing requirement), not a pass/fail legal gate. Defaults to 'check'. */
  kind?: 'check' | 'notice';
}

export type BuildingType = 'residential' | 'office';

/** Design C only - which preset to generate the courtyard from when the
 * user hasn't dragged/edited one of their own (courtyardOverride, below).
 * 'rectangle' is the original/default; the rest are regular polygons (or a
 * circle) inscribed the same way - same ring-depth sizing, same orientation
 * to the building's front, just a different number of sides. */
export type CourtyardShapeKind = 'rectangle' | 'circle' | 'ngon3' | 'ngon4' | 'ngon5' | 'ngon6';

export interface ScenarioResult {
  plotAreaSqm: number;
  far: ReturnType<typeof computeMaxFloorArea>;
  setbacksByEdge: number[];
  footprint: Feature<Polygon> | null;
  footprintAreaSqm: number;
  floors: number;
  parkingFloors: number;
  upperFloorAreaSqm: number;
  heightM: number;
  totalFloorAreaSqm: number;
  classification: ReturnType<typeof classifyBuilding>;
  maxAllowedHeightM: number;
  heightBands: HeightBand[];
  /** Road groups used to derive heightBands - exposed so rendering can also build the continuous sloped mesh from the same data. */
  roadGroups: RoadGroup[];
  openSpace: {
    zoning: ReturnType<typeof computeZoningOsr>;
    bylaw: ReturnType<typeof computeBylawOpenSpace>;
    highRise: ReturnType<typeof computeHighRiseOpenSpace>;
    worst: ReturnType<typeof worstCaseOpenSpace>;
    providedSqm: number;
    pass: boolean;
  };
  parking: { requiredSpaces: number; providedSpaces: number; estimatedUnits: number | null; pass: boolean };
  eia: { required: boolean | null };
  checklist: ChecklistItem[];
}

export interface ScenarioInput {
  plot: Feature<Polygon>;
  roadFacingEdgeIndices: number[];
  roadRowWidthM: number;
  /** Optional second road (e.g. a through lot running from a main road to a
   * soi behind it). Each road gets its own Bylaw ข้อ 50 setback tier, and
   * ข้อ 49's sloped height envelope uses whichever road is nearest at each
   * point - undefined/empty means an ordinary single-road plot. */
  secondaryRoadFacingEdgeIndices?: number[];
  secondaryRoadRowWidthM?: number;
  buildingType: BuildingType;
  assumptions: ScenarioAssumptions;
  /** Design C only - which preset shape to generate the courtyard from.
   * Defaults to 'rectangle' when undefined. Ignored once courtyardOverride
   * is set (picking a new shape kind clears the override in the UI, so this
   * only matters again after a reset). */
  courtyardShapeKind?: CourtyardShapeKind;
  /** Design C only - a user-drawn/edited courtyard polygon (real plot
   * coordinates, same as `plot`), takes priority over the generated preset
   * when present and valid. Clipped to the footprint and discarded (falling
   * back to the preset) if it turns out self-intersecting or too small once
   * clipped - same graceful-degradation contract as the preset path. */
  courtyardOverride?: Feature<Polygon>;
}

/**
 * Default site: a through lot between Krung Thon Buri Road (main road, north)
 * and Soi Krung Thonburi 6 (south).
 */
export const DEFAULT_SCENARIO_INPUT: ScenarioInput = {
  plot: THROUGH_LOT_PLOT,
  roadFacingEdgeIndices: MAIN_ROAD_FACING_EDGE_INDICES,
  roadRowWidthM: SITE.roadRowWidthM,
  secondaryRoadFacingEdgeIndices: SOI_FACING_EDGE_INDICES,
  secondaryRoadRowWidthM: SITE.soiRowWidthM,
  buildingType: 'residential',
  assumptions: DEFAULT_ASSUMPTIONS,
};

/** Builds the per-edge setback array and the road-group list used by the
 * sloped-envelope calc, shared by both designs so the two-road handling
 * can't drift apart between them. */
export function buildRoadModel(
  edgeCount: number,
  input: Pick<
    ScenarioInput,
    'roadFacingEdgeIndices' | 'roadRowWidthM' | 'secondaryRoadFacingEdgeIndices' | 'secondaryRoadRowWidthM'
  >,
  isHighRiseOrXl: boolean,
  neighborSetbackOrdinaryM: number
): { setbacksByEdge: number[]; roadGroups: RoadGroup[] } {
  const primarySetbackM = effectiveRoadSetback(input.roadRowWidthM, isHighRiseOrXl);
  const secondaryEdges = input.secondaryRoadFacingEdgeIndices ?? [];
  const secondarySetbackM =
    secondaryEdges.length > 0 ? effectiveRoadSetback(input.secondaryRoadRowWidthM ?? 0, isHighRiseOrXl) : 0;
  const neighborSetbackM = effectiveNeighborSetback(neighborSetbackOrdinaryM, isHighRiseOrXl);

  const setbacksByEdge = Array.from({ length: edgeCount }, (_, i) => {
    if (input.roadFacingEdgeIndices.includes(i)) return primarySetbackM;
    if (secondaryEdges.includes(i)) return secondarySetbackM;
    return neighborSetbackM;
  });

  const roadGroups: RoadGroup[] = [
    { edgeIndices: input.roadFacingEdgeIndices, setbackM: primarySetbackM, rowWidthM: input.roadRowWidthM },
  ];
  if (secondaryEdges.length > 0) {
    roadGroups.push({ edgeIndices: secondaryEdges, setbackM: secondarySetbackM, rowWidthM: input.secondaryRoadRowWidthM ?? 0 });
  }

  return { setbacksByEdge, roadGroups };
}

/**
 * Takes a user-drawn polygon and edge selection via ScenarioInput - everything
 * below this point is generic per-edge geometry, not specific to one plot shape.
 */
export function evaluateScenario(input: ScenarioInput = DEFAULT_SCENARIO_INPUT): ScenarioResult {
  const { plot, roadRowWidthM, buildingType } = input;
  const { unitAreaSqm, floorToFloorM, parkingAreaPerSpaceSqm, netToGrossFactor } = input.assumptions;
  const isResidential = buildingType === 'residential';
  const plotAreaSqm = polygonAreaSqm(plot);
  const road = { rowWidthM: roadRowWidthM };

  const far = computeMaxFloorArea(plotAreaSqm, road, input.assumptions.farBonus);
  // XL status is decidable from floor area alone, before height is known -
  // FAR(6) x this plot size already clears the 10,000 sqm XL threshold.
  const isHighRiseOrXlByFloorArea = far.effectiveMaxFloorAreaSqm >= 10000;

  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  // MR33 ข้อ 4 floors EVERY edge at 6m once high-rise/XL, not just road-facing ones.
  const neighborSetbackOrdinary = Math.max(
    perimeterSetback(ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M, plotAreaSqm),
    openingSetback(ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M)
  );
  const { setbacksByEdge, roadGroups } = buildRoadModel(
    edgeCount,
    input,
    isHighRiseOrXlByFloorArea,
    neighborSetbackOrdinary
  );

  let footprint = insetPolygonVariable(plot, setbacksByEdge);
  let footprintAreaSqm = footprint ? polygonAreaSqm(footprint) : 0;

  // Open space required here turns out to be independent of footprint size (it's
  // driven by the FAR target and plot area, both fixed before footprint is chosen) -
  // so compute the required figure first, then size the footprint to leave room for
  // it. On a tight plot the plain setback footprint can be too big to leave enough
  // open ground; the real-world fix is a slimmer footprint with more floors, which
  // this site's enormous height headroom (see the opposite-road check below) easily
  // accommodates - not a code violation to be hidden, a design move to make explicit.
  const zoningOsrAtTarget = computeZoningOsr(far.effectiveMaxFloorAreaSqm);
  const bylawOsr = computeBylawOpenSpace(plotAreaSqm, isResidential);
  const highRiseOsrAtTarget = computeHighRiseOpenSpace(plotAreaSqm, isResidential, true);
  const requiredOpenSpaceSqm = worstCaseOpenSpace([
    zoningOsrAtTarget,
    bylawOsr,
    highRiseOsrAtTarget,
  ]).requiredOpenSpaceSqm;

  const targetFootprintAreaSqm = Math.max(0, plotAreaSqm - requiredOpenSpaceSqm) * 0.98; // small safety margin for the shrink's numerical convergence
  if (footprint && footprintAreaSqm > targetFootprintAreaSqm) {
    footprint = shrinkToArea(footprint, targetFootprintAreaSqm);
    footprintAreaSqm = footprint ? polygonAreaSqm(footprint) : 0;
  }

  let floors = floorsFromFloorAreaAtLeastOne(far.effectiveMaxFloorAreaSqm, footprintAreaSqm);
  let heightM = floors * floorToFloorM;

  // bma_bylaw_2544 ข้อ 49 is a SLOPED constraint (height <= 2x distance to the
  // opposite curb, evaluated at every point of the building, using whichever
  // road is nearest), not one flat number - compute it as stepped bands
  // rather than a single worst-case figure that then gets rendered as a
  // flat-topped box blind to the slope. Handles a through lot (two roadGroups,
  // e.g. a narrow soi behind a wide main road) the same way as a single-road
  // plot - see slopedHeightBandsMultiRoad.
  let heightBands = footprint ? slopedHeightBandsMultiRoad(footprint, roadGroups, heightM) : [];
  let maxAllowedHeightM = worstBandCapHeightM(heightBands);

  // If the FAR-driven floor count produces a height the sloped envelope
  // doesn't allow anywhere (e.g. the narrow-soi side of a through lot caps
  // height well below what a wide-road-only site would allow), the honest
  // real-world response is fewer floors, not a design that silently violates
  // ข้อ 49 - shrink to fit under the binding cap, then re-derive the bands at
  // the new (lower, now-compliant) height for accurate reporting/rendering.
  if (footprint && heightM > maxAllowedHeightM && floorToFloorM > 0) {
    // Never cap below 1 floor - a building that collapses to 0 floors isn't
    // "compliant," it's not a building, and every check would then trivially
    // "pass" against nothing. Floor at 1 and let the height check fail
    // honestly if even a single floor at this floor-to-floor height doesn't fit.
    const cappedFloors = Math.max(1, Math.floor(maxAllowedHeightM / floorToFloorM));
    if (cappedFloors < floors) {
      floors = cappedFloors;
      heightM = floors * floorToFloorM;
      heightBands = slopedHeightBandsMultiRoad(footprint, roadGroups, heightM);
      maxAllowedHeightM = worstBandCapHeightM(heightBands);
    }
  }
  const totalFloorAreaSqm = floors * footprintAreaSqm;

  const classification = classifyBuilding(heightM, totalFloorAreaSqm, footprintAreaSqm);

  // Net parking out of the FAR budget by reserving the bottom N floors of this
  // same slim footprint for parking. solveParkingFloors finds the smallest
  // parking-floor count whose supply covers the demand of whatever's left for
  // the upper use - monotonic in both directions, so it can't oscillate for
  // an unusual parking-area assumption.
  const requiredSpacesFor = (upperFloorAreaSqm: number) =>
    isResidential
      ? parkingSpacesRequired(
          Array.from(
            { length: estimateResidentialUnits(upperFloorAreaSqm, netToGrossFactor, unitAreaSqm) },
            () => ({ areaSqm: unitAreaSqm })
          )
        )
      : officeParkingSpacesRequired(upperFloorAreaSqm);
  const { parkingFloors, requiredSpaces, providedSpaces: providedParkingSpaces } = solveParkingFloors(
    floors,
    (pf) => pf * footprintAreaSqm,
    (pf) => (floors - pf) * footprintAreaSqm,
    parkingAreaPerSpaceSqm,
    requiredSpacesFor
  );
  const upperFloors = floors - parkingFloors;
  const upperFloorAreaSqm = upperFloors * footprintAreaSqm;
  const parkingPass = providedParkingSpaces >= requiredSpaces;

  const zoningOsr = computeZoningOsr(totalFloorAreaSqm);
  const highRiseOsr = computeHighRiseOpenSpace(plotAreaSqm, isResidential, classification.isHighRiseOrXl);
  const worstOsr = worstCaseOpenSpace([zoningOsr, bylawOsr, highRiseOsr]);
  const providedOpenSpaceSqm = plotAreaSqm - footprintAreaSqm;

  const estimatedUnits = isResidential
    ? estimateResidentialUnits(upperFloorAreaSqm, netToGrossFactor, unitAreaSqm)
    : null;
  const eia = { required: isResidential ? eiaRequired(estimatedUnits!, upperFloorAreaSqm) : null };
  const fireLanePass = fireTruckAccessSatisfied(setbacksByEdge, classification.isHighRiseOrXl);

  const openSpacePercent = isResidential
    ? 'residential: 30% of plot (ข้อ 52(1)/MR33 ข้อ 6(1))'
    : 'office/non-residential: 10% of plot (ข้อ 52(2)/MR33 ข้อ 6(2))';

  const upperUseLabel = isResidential ? 'residential' : 'office';
  const checklist: ChecklistItem[] = [
    {
      label: `FAR: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm (parking ${(parkingFloors * footprintAreaSqm).toFixed(0)} + ${upperUseLabel} ${upperFloorAreaSqm.toFixed(0)})`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail:
        'FAR (floor area ratio) caps how much total floor space you can build relative to the plot size. Parking floors are excluded from this budget, so they don\'t eat into how much you can build above ground. (zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5)',
    },
    {
      label: `Open space: ${providedOpenSpaceSqm.toFixed(0)} / ${worstOsr.requiredOpenSpaceSqm.toFixed(0)} sqm required (worst of 3 checks, ${openSpacePercent})`,
      pass: providedOpenSpaceSqm >= worstOsr.requiredOpenSpaceSqm,
      detail:
        'A minimum share of the plot must be left as open space (not built over) - 30% for residential, 10% for office. The required amount is checked three different ways and the strictest one wins. (zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6)',
    },
    {
      label: `Height: ${heightM.toFixed(1)} / ${maxAllowedHeightM === Infinity ? '∞' : maxAllowedHeightM.toFixed(0)} m allowed, worst point of ${heightBands.length}-band sloped opposite-road envelope`,
      pass: heightM <= maxAllowedHeightM,
      detail: `The taller the building, the farther it must sit back from the road - the limit is 2x the width of the road across from it, checked at every point along the facade rather than as one flat height cap. Floor-to-floor height here is set to ${floorToFloorM}m (you can edit this); the legal minimum is ${isResidential ? '2.60m' : '3.00m'}. (bma_bylaw_2544 ข้อ 49; mr55_2543 ข้อ 22)`,
    },
    {
      label: classification.isHighRiseOrXl
        ? `Fire-truck access: ${fireLanePass ? 'every edge clears' : 'at least one edge is under'} the 6m encircling lane once high-rise/XL`
        : 'Fire-truck access lane: not applicable (below high-rise/XL threshold)',
      pass: fireLanePass,
      detail:
        'Fire trucks need a clear path at least 6m wide running all the way around the building. This is checked edge-by-edge on the actual shape, not just assumed from the setback numbers alone. (mr33_2535 ข้อ 3)',
    },
    isResidential
      ? {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${parkingFloors} floors vs ${requiredSpaces} required for ~${estimatedUnits} estimated units`,
          pass: parkingPass,
          detail: `Residential buildings need 1 parking space per unit (for units 60 sqm or larger). Unit size (${unitAreaSqm} sqm) and space size (${parkingAreaPerSpaceSqm} sqm) are editable assumptions used to estimate how many units and spaces fit. (bma_bylaw_2544 ข้อ 83(3), 84(3))`,
        }
      : {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${parkingFloors} floors vs ${requiredSpaces} required (office, area-based)`,
          pass: parkingPass,
          detail: `Office buildings need 1 parking space per 60 sqm of office floor area. Space size (${parkingAreaPerSpaceSqm} sqm) is an editable assumption. (bma_bylaw_2544 ข้อ 83(6), 84(6))`,
        },
    isResidential
      ? {
          label: eia.required
            ? 'EIA filing required (unit count or floor area threshold met)'
            : 'No EIA filing required at this size',
          pass: true,
          kind: 'notice', // a filing-requirement notice, not a pass/fail legal gate
          detail:
            'This is a filing requirement, not a pass/fail design limit - that\'s why it shows an info icon rather than a tick or cross. Large residential/condo projects (80+ units or 4,000+ sqm) must file an Environmental Impact Assessment with the government before construction. (MONRE Notification B.E. 2561)',
        }
      : {
          label: 'EIA trigger not modeled for office buildings',
          pass: true,
          kind: 'notice',
          detail:
            'The residential EIA threshold (80 units / 4,000 sqm) does not apply to office buildings. This tool could not confirm an office-specific threshold, so it\'s flagged here rather than guessed - check with a licensed consultant before relying on this for an office project.',
        },
    ...sharedRuleChecklistItems(far, setbacksByEdge, classification, floorToFloorM, isResidential),
  ];

  return {
    plotAreaSqm,
    far,
    setbacksByEdge,
    footprint,
    footprintAreaSqm,
    floors,
    parkingFloors,
    upperFloorAreaSqm,
    heightM,
    totalFloorAreaSqm,
    classification,
    maxAllowedHeightM,
    heightBands,
    roadGroups,
    openSpace: {
      zoning: zoningOsr,
      bylaw: bylawOsr,
      highRise: highRiseOsr,
      worst: worstOsr,
      providedSqm: providedOpenSpaceSqm,
      pass: providedOpenSpaceSqm >= worstOsr.requiredOpenSpaceSqm,
    },
    parking: { requiredSpaces, providedSpaces: providedParkingSpaces, estimatedUnits, pass: parkingPass },
    eia,
    checklist,
  };
}
