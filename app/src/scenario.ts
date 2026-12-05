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
  MR33,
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
  longestEdgeLengthM,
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

// The EIA notice line is identical in structure across all three designs
// (a notice, not a pass/fail gate) - shared here so the wording can't drift
// between them the way it previously had (Design C's text was a shorter,
// slightly different cut of the same two messages).
export function buildEiaChecklistItem(isResidential: boolean, eiaRequired: boolean): ChecklistItem {
  if (isResidential) {
    return {
      label: eiaRequired
        ? 'Do you need government environmental approval?: Yes - this project is large enough to require an Environmental Impact Assessment (EIA) filing before construction'
        : 'Do you need government environmental approval?: No - this project is below the size that requires one',
      pass: true,
      kind: 'notice',
      detail:
        "This is a paperwork requirement, not a design limit - that's why it shows an info icon rather than a tick or cross. Large housing projects (80+ homes or 4,000+ sqm) must file an Environmental Impact Assessment with the government before construction starts. (MONRE Notification B.E. 2561)",
    };
  }
  return {
    label: 'Do you need government environmental approval?: Unknown - no confirmed rule found for office buildings',
    pass: true,
    kind: 'notice',
    detail:
      "The housing-project threshold (80 homes / 4,000 sqm) doesn't apply to office buildings, and no office-specific rule could be confirmed from the sources checked. Flagged here rather than guessed - check with a licensed consultant before relying on this for an office project.",
  };
}

export function sharedRuleChecklistItems(
  far: ReturnType<typeof computeMaxFloorArea>,
  setbacksByEdge: number[],
  classification: ReturnType<typeof classifyBuilding>,
  floorToFloorM: number,
  isResidential: boolean,
  longestRoadFrontageM: number
): ChecklistItem[] {
  const uniqueSetbacksM = Array.from(new Set(setbacksByEdge.map((s) => Math.round(s * 10) / 10))).sort(
    (a, b) => a - b
  );
  const minRoomHeightM = isResidential ? MIN_ROOM_HEIGHT.residentialFloorToFloorM : MIN_ROOM_HEIGHT.officeFloorToFloorM;
  const minFrontageM = MR33.frontage.smallBuilding.minPlotSideM;
  const hasQualifyingFrontage = longestRoadFrontageM >= minFrontageM;

  return [
    {
      label: `How far back from the edges you must build: ${uniqueSetbacksM.map((s) => `${s}m`).join(', ')}`,
      pass: true,
      kind: 'notice',
      detail:
        "You can't build right up to the edge of your plot. Each side has its own required gap - a bigger gap next to a road than next to a neighbor, and a bigger gap still once the building counts as a high-rise. These gaps are already carved out of the shape you see on the map. (bma_bylaw_2544 ข้อ 50, 54, 55; mr33_2535 ข้อ 4)",
    },
    {
      label:
        far.bindingConstraint === 'mr33_frontage_cap'
          ? `Is the road wide enough for a tall/large building?: No - that limits this plot to ${far.mr33FrontageCapSqm?.toFixed(0)} sqm of total floor area, even though the zoning rules would otherwise allow more`
          : 'Is the road wide enough for a tall/large building?: Yes - this road is wide enough that it does not limit how much you can build here',
      pass: true,
      kind: 'notice',
      detail:
        "A really tall or really large building needs to front a wide enough public road, so fire trucks and traffic can actually reach it. If the road is too narrow, the law caps how big the building can be here, no matter what the zoning otherwise allows. (mr33_2535 ข้อ 2)",
    },
    {
      label: classification.isHighRiseOrXl
        ? 'Is this a "high-rise" building under Thai law?: Yes - it is 23m tall or more (or very large on one floor), so extra rules kick in: bigger setbacks, a fire-truck lane all the way around, and more open space'
        : 'Is this a "high-rise" building under Thai law?: No - it stays under the legal size/height that triggers those extra rules',
      pass: true,
      kind: 'notice',
      detail:
        "This one yes/no answer decides whether several stricter rules apply at all - the setbacks, the fire-truck lane, and the open-space percentage above all change once a building crosses this line. (mr33_2535 ข้อ 1) Known gap: the setbacks above are sized from an earlier floor-area estimate, before this real height-based answer is known. On most plots they agree; on some mid-size plots they can disagree, and if they do, the fire-truck-lane check above will honestly fail rather than silently passing - treat that as this gap surfacing, not a separate bug.",
    },
    {
      label: `Ceiling height per floor: ${floorToFloorM}m (the legal minimum is ${minRoomHeightM}m)`,
      pass: floorToFloorM >= minRoomHeightM,
      detail:
        'This is the distance from one floor to the next - it decides how many floors fit into the building\'s total height, and the law sets a minimum so rooms aren\'t built uncomfortably short. (mr55_2543 ข้อ 22)',
    },
    classification.isHighRiseOrXl
      ? {
          label: hasQualifyingFrontage
            ? `Does the plot have enough road frontage for a high-rise/XL building?: Yes - its longest road-facing edge is ${longestRoadFrontageM.toFixed(1)}m (needs ${minFrontageM}m)`
            : `Does the plot have enough road frontage for a high-rise/XL building?: No - its longest road-facing edge is only ${longestRoadFrontageM.toFixed(1)}m (needs ${minFrontageM}m)`,
          pass: hasQualifyingFrontage,
          detail:
            "A high-rise or extra-large building needs at least one side of the plot, 12m or more, fronting a qualifying public road - measured on the plot's own boundary, not the setback-inset footprint. (mr33_2535 ข้อ 2)",
        }
      : {
          label: 'Does the plot have enough road frontage for a high-rise/XL building?: Not applicable - below the high-rise/XL threshold',
          pass: true,
          kind: 'notice',
          detail: 'This frontage-length rule only applies once a building is high-rise or XL. (mr33_2535 ข้อ 2)',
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
      label: `How much can you build (total floor space)?: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm used`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail: `The law caps your total floor space at a multiple of your plot size. Of the ${totalFloorAreaSqm.toFixed(0)} sqm used here, ${(parkingFloors * footprintAreaSqm).toFixed(0)} sqm is parking and ${upperFloorAreaSqm.toFixed(0)} sqm is ${upperUseLabel} space - parking floors count toward this limit too, the same as any other floor; no exemption was found for them. (zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5)`,
    },
    {
      label: `How much open space must you leave?: ${providedOpenSpaceSqm.toFixed(0)} / ${worstOsr.requiredOpenSpaceSqm.toFixed(0)} sqm required`,
      pass: providedOpenSpaceSqm >= worstOsr.requiredOpenSpaceSqm,
      detail: `A minimum share of the plot must be left unbuilt - ${openSpacePercent}. There are three separate ways to calculate this requirement, and the strictest one is used here. (zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6)`,
    },
    {
      label: `How tall can you build?: ${heightM.toFixed(1)} / ${maxAllowedHeightM === Infinity ? '∞' : maxAllowedHeightM.toFixed(0)} m allowed`,
      pass: heightM <= maxAllowedHeightM,
      detail: `The closer to the road you build, the shorter it must be - you're allowed up to 2x the width of the road across from you, checked all along the front of the building (not just one flat cap for the whole thing). Each floor here is ${floorToFloorM}m tall (you can edit this); the legal minimum is ${isResidential ? '2.60m' : '3.00m'}. (bma_bylaw_2544 ข้อ 49; mr55_2543 ข้อ 22)`,
    },
    {
      label: classification.isHighRiseOrXl
        ? `Can a fire truck drive all the way around the building?: ${fireLanePass ? 'Yes, there is a clear 6m path on every side' : 'No - at least one side is too narrow'}`
        : 'Does the building need a fire-truck access lane?: No - it isn\'t tall or large enough to require one',
      pass: fireLanePass,
      detail:
        'Once a building is tall or large enough, fire trucks need a clear path at least 6m wide running all the way around it - checked side by side on the actual shape, not assumed from the setback numbers alone. (mr33_2535 ข้อ 3)',
    },
    isResidential
      ? {
          label: `Do you have enough parking?: ${providedParkingSpaces} spaces available (you need ${requiredSpaces} for ~${estimatedUnits} homes)`,
          pass: parkingPass,
          detail: `Housing needs 1 parking space per home (for homes 60 sqm or larger). The size of a home (${unitAreaSqm} sqm) and of a parking space (${parkingAreaPerSpaceSqm} sqm) are both editable estimates used to work out how many of each fit. (bma_bylaw_2544 ข้อ 83(3), 84(3))${unitAreaSqm < 60 ? ' Below 60 sqm this clause requires no parking at all; a possible floor-area-based alternative minimum for smaller units was not found and is not modeled here - do not treat 0 required spaces as verified.' : ''}`,
        }
      : {
          label: `Do you have enough parking?: ${providedParkingSpaces} spaces available (you need ${requiredSpaces} for this much office space)`,
          pass: parkingPass,
          detail: `Offices need 1 parking space per 60 sqm of office floor space. The size of a parking space (${parkingAreaPerSpaceSqm} sqm) is an editable estimate. (bma_bylaw_2544 ข้อ 83(6), 84(6))`,
        },
    buildEiaChecklistItem(isResidential, eia.required ?? false),
    ...sharedRuleChecklistItems(
      far,
      setbacksByEdge,
      classification,
      floorToFloorM,
      isResidential,
      longestEdgeLengthM(ring, [...input.roadFacingEdgeIndices, ...(input.secondaryRoadFacingEdgeIndices ?? [])])
    ),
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
