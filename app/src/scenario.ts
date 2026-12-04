import type { Feature, Polygon } from 'geojson';
import { THROUGH_LOT_PLOT, MAIN_ROAD_FACING_EDGE_INDICES, SOI_FACING_EDGE_INDICES } from './data/throughLotPlot';
import {
  SITE,
  DEFAULT_FLOOR_TO_FLOOR_M,
  DEFAULT_UNIT_AREA_SQM,
  DEFAULT_PARKING_AREA_PER_SPACE_SQM,
  DEFAULT_NET_TO_GROSS_FACTOR,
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
} from './rules/engine';
import {
  polygonAreaSqm,
  insetPolygonVariable,
  floorsFromFloorArea,
  shrinkToArea,
} from './geometry/envelope';
import {
  slopedHeightBandsMultiRoad,
  worstBandCapHeightM,
  type HeightBand,
  type RoadGroup,
} from './geometry/slopedEnvelope';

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
}

export const DEFAULT_ASSUMPTIONS: ScenarioAssumptions = {
  unitAreaSqm: DEFAULT_UNIT_AREA_SQM,
  floorToFloorM: DEFAULT_FLOOR_TO_FLOOR_M,
  parkingAreaPerSpaceSqm: DEFAULT_PARKING_AREA_PER_SPACE_SQM,
  netToGrossFactor: DEFAULT_NET_TO_GROSS_FACTOR,
};

export interface ChecklistItem {
  label: string;
  pass: boolean;
  detail: string;
  /** 'notice' = informational (e.g. a filing requirement), not a pass/fail legal gate. Defaults to 'check'. */
  kind?: 'check' | 'notice';
}

export type BuildingType = 'residential' | 'office';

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
   * point - undefined/empty means an ordinary single-road plot, unchanged
   * from before this was added. */
  secondaryRoadFacingEdgeIndices?: number[];
  secondaryRoadRowWidthM?: number;
  buildingType: BuildingType;
  assumptions: ScenarioAssumptions;
}

/**
 * Default site as of 2026-12-04: a through lot between Krung Thon Buri Road
 * (main road, north) and Soi Krung Thonburi 6 (south) - replacing the earlier
 * single-frontage pentagon (still available as SAMPLE_PLOT/ROAD_FACING_EDGE_INDICES
 * for anything that still wants the old single-road fixture).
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
 * Parameterized so a future plot-drawing UI can pass in a user-drawn polygon
 * and edge selection instead of the hardcoded sample - everything below this
 * point is already generic per-edge geometry, not specific to one plot shape.
 */
export function evaluateScenario(input: ScenarioInput = DEFAULT_SCENARIO_INPUT): ScenarioResult {
  const { plot, roadRowWidthM, buildingType } = input;
  const { unitAreaSqm, floorToFloorM, parkingAreaPerSpaceSqm, netToGrossFactor } = input.assumptions;
  const isResidential = buildingType === 'residential';
  const plotAreaSqm = polygonAreaSqm(plot);
  const road = { rowWidthM: roadRowWidthM };

  const far = computeMaxFloorArea(plotAreaSqm, road);
  // XL status is decidable from floor area alone, before height is known -
  // FAR(6) x this plot size already clears the 10,000 sqm XL threshold.
  const isHighRiseOrXlByFloorArea = far.effectiveMaxFloorAreaSqm >= 10000;

  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  // MR33 ข้อ 4 floors EVERY edge at 6m once high-rise/XL, not just road-facing
  // ones - an earlier draft only applied the 6m floor via effectiveRoadSetback.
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

  let floors = floorsFromFloorArea(far.effectiveMaxFloorAreaSqm, footprintAreaSqm);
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
    const cappedFloors = Math.max(0, Math.floor(maxAllowedHeightM / floorToFloorM));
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
  // same slim footprint for parking, rather than leaving parking's location
  // unmodeled (as an earlier draft did, marking the parking checklist item
  // "pass" unconditionally). Same two-pass convergence as Design B's podium
  // sizing: estimate upper-floor area assuming no parking floors yet, derive
  // required spaces, convert to a parking-floor count, subtract from the
  // fixed total floor budget, repeat once more.
  let upperFloors = floors;
  let parkingFloors = 0;
  let requiredSpaces = 0;
  for (let pass = 0; pass < 2; pass++) {
    const upperFloorAreaAtPass = upperFloors * footprintAreaSqm;
    requiredSpaces = isResidential
      ? parkingSpacesRequired(
          Array.from(
            { length: estimateResidentialUnits(upperFloorAreaAtPass, netToGrossFactor, unitAreaSqm) },
            () => ({ areaSqm: unitAreaSqm })
          )
        )
      : officeParkingSpacesRequired(upperFloorAreaAtPass);
    const neededParkingAreaSqm = requiredSpaces * parkingAreaPerSpaceSqm;
    parkingFloors = footprintAreaSqm > 0 ? Math.ceil(neededParkingAreaSqm / footprintAreaSqm) : 0;
    upperFloors = Math.max(0, floors - parkingFloors);
  }
  // requiredSpaces above is one pass stale (computed from upperFloors BEFORE
  // this loop's last update), so it doesn't match the final upperFloorAreaSqm/
  // estimatedUnits reported below - re-derive it once more from the final
  // upperFloors so "N required" always matches "~M estimated units" on screen.
  // parkingFloors/providedParkingSpaces are left as sized (always >= this
  // final figure in practice; already demonstrably sufficient capacity).
  const upperFloorAreaSqm = upperFloors * footprintAreaSqm;
  requiredSpaces = isResidential
    ? parkingSpacesRequired(
        Array.from(
          { length: estimateResidentialUnits(upperFloorAreaSqm, netToGrossFactor, unitAreaSqm) },
          () => ({ areaSqm: unitAreaSqm })
        )
      )
    : officeParkingSpacesRequired(upperFloorAreaSqm);
  const providedParkingSpaces = footprintAreaSqm > 0
    ? Math.floor((parkingFloors * footprintAreaSqm) / parkingAreaPerSpaceSqm)
    : 0;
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
      detail: 'zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5 - parking floor area netted out of the budget here',
    },
    {
      label: `Open space: ${providedOpenSpaceSqm.toFixed(0)} / ${worstOsr.requiredOpenSpaceSqm.toFixed(0)} sqm required (worst of 3 checks, ${openSpacePercent})`,
      pass: providedOpenSpaceSqm >= worstOsr.requiredOpenSpaceSqm,
      detail: 'zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6',
    },
    {
      label: `Height: ${heightM.toFixed(1)} / ${maxAllowedHeightM === Infinity ? '∞' : maxAllowedHeightM.toFixed(0)} m allowed, worst point of ${heightBands.length}-band sloped opposite-road envelope`,
      pass: heightM <= maxAllowedHeightM,
      detail: `bma_bylaw_2544 ข้อ 49 (height <= 2x distance to the opposite curb, evaluated per point, not one flat number); floor-to-floor is a ${floorToFloorM}m design assumption (editable) - legal minimum is ${isResidential ? '2.60m' : '3.00m'} floor-to-floor, mr55_2543 ข้อ 22`,
    },
    {
      label: classification.isHighRiseOrXl
        ? `Fire-truck access: ${fireLanePass ? 'every edge clears' : 'at least one edge is under'} the 6m encircling lane once high-rise/XL`
        : 'Fire-truck access lane: not applicable (below high-rise/XL threshold)',
      pass: fireLanePass,
      detail: 'mr33_2535 ข้อ 3 - a continuous >=6m-wide clear path must encircle the building, not just a setback distance on paper; checked across every edge, not assumed from the setback fix alone',
    },
    isResidential
      ? {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${parkingFloors} floors vs ${requiredSpaces} required for ~${estimatedUnits} estimated units`,
          pass: parkingPass,
          detail: `bma_bylaw_2544 ข้อ 83(3), 84(3) - 1 space per unit (unit >=60 sqm); unit size ${unitAreaSqm} sqm and ${parkingAreaPerSpaceSqm} sqm/space are editable assumptions (ข้อ 86 cites only the 12 sqm bay itself)`,
        }
      : {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${parkingFloors} floors vs ${requiredSpaces} required (office, area-based)`,
          pass: parkingPass,
          detail: `bma_bylaw_2544 ข้อ 83(6), 84(6) - 1 space per 60 sqm of office floor area; ${parkingAreaPerSpaceSqm} sqm/space is an editable assumption (ข้อ 86 cites only the 12 sqm bay itself)`,
        },
    isResidential
      ? {
          label: eia.required
            ? 'EIA filing required (unit count or floor area threshold met)'
            : 'No EIA filing required at this size',
          pass: true,
          kind: 'notice', // a filing-requirement notice, not a pass/fail legal gate
          detail: 'MONRE Notification B.E. 2561 (residential/condo threshold)',
        }
      : {
          label: 'EIA trigger not modeled for office buildings',
          pass: true,
          kind: 'notice',
          detail: 'Residential EIA threshold (80 units / 4,000 sqm) does not apply to office use; no office-specific threshold was confirmed in this research pass - flagged, not guessed',
        },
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
