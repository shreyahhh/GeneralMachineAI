import type { Feature, Polygon } from 'geojson';
import { SAMPLE_PLOT, ROAD_FACING_EDGE_INDICES } from './data/samplePlot';
import { SITE, FLOOR_TO_FLOOR_M } from './rules/constants';
import {
  computeMaxFloorArea,
  computeZoningOsr,
  computeBylawOpenSpace,
  computeHighRiseOpenSpace,
  worstCaseOpenSpace,
  classifyBuilding,
  effectiveRoadSetback,
  perimeterSetback,
  openingSetback,
  allowedHeightByOppositeRoad,
  parkingSpacesRequired,
  officeParkingSpacesRequired,
  eiaRequired,
} from './rules/engine';
import {
  polygonAreaSqm,
  insetPolygonVariable,
  floorsFromFloorArea,
  shrinkToArea,
} from './geometry/envelope';

const ASSUMED_UNIT_AREA_SQM = 65;
// Neighbor-edge setback tiers (perimeter >15m, opening >9m) both max out well
// below any realistic tower height, so a conservative "assume tall" guess here
// avoids a full footprint<->height fixed-point iteration for v1. Verified by
// the scenario test asserting the resulting height does land above 15m.
const ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M = 30;

export interface ChecklistItem {
  label: string;
  pass: boolean;
  detail: string;
}

export type BuildingType = 'residential' | 'office';

export interface ScenarioResult {
  plotAreaSqm: number;
  far: ReturnType<typeof computeMaxFloorArea>;
  setbacksByEdge: number[];
  footprint: Feature<Polygon> | null;
  footprintAreaSqm: number;
  floors: number;
  heightM: number;
  totalFloorAreaSqm: number;
  classification: ReturnType<typeof classifyBuilding>;
  maxAllowedHeightM: number;
  openSpace: {
    zoning: ReturnType<typeof computeZoningOsr>;
    bylaw: ReturnType<typeof computeBylawOpenSpace>;
    highRise: ReturnType<typeof computeHighRiseOpenSpace>;
    worst: ReturnType<typeof worstCaseOpenSpace>;
    providedSqm: number;
    pass: boolean;
  };
  parking: { requiredSpaces: number; estimatedUnits: number | null };
  eia: { required: boolean | null };
  checklist: ChecklistItem[];
}

export interface ScenarioInput {
  plot: Feature<Polygon>;
  roadFacingEdgeIndices: number[];
  roadRowWidthM: number;
  buildingType: BuildingType;
}

export const DEFAULT_SCENARIO_INPUT: ScenarioInput = {
  plot: SAMPLE_PLOT,
  roadFacingEdgeIndices: ROAD_FACING_EDGE_INDICES,
  roadRowWidthM: SITE.roadRowWidthM,
  buildingType: 'residential',
};

/**
 * Parameterized so a future plot-drawing UI can pass in a user-drawn polygon
 * and edge selection instead of the hardcoded sample - everything below this
 * point is already generic per-edge geometry, not specific to one plot shape.
 */
export function evaluateScenario(input: ScenarioInput = DEFAULT_SCENARIO_INPUT): ScenarioResult {
  const { plot, roadFacingEdgeIndices, roadRowWidthM, buildingType } = input;
  const isResidential = buildingType === 'residential';
  const plotAreaSqm = polygonAreaSqm(plot);
  const road = { rowWidthM: roadRowWidthM };

  const far = computeMaxFloorArea(plotAreaSqm, road);
  // XL status is decidable from floor area alone, before height is known -
  // FAR(6) x this plot size already clears the 10,000 sqm XL threshold.
  const isHighRiseOrXlByFloorArea = far.effectiveMaxFloorAreaSqm >= 10000;

  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  const roadSetback = effectiveRoadSetback(road.rowWidthM, isHighRiseOrXlByFloorArea);
  const neighborSetback = Math.max(
    perimeterSetback(ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M, plotAreaSqm),
    openingSetback(ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M)
  );
  const setbacksByEdge = Array.from({ length: edgeCount }, (_, i) =>
    roadFacingEdgeIndices.includes(i) ? roadSetback : neighborSetback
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

  const floors = floorsFromFloorArea(far.effectiveMaxFloorAreaSqm, footprintAreaSqm);
  const heightM = floors * FLOOR_TO_FLOOR_M;
  const totalFloorAreaSqm = floors * footprintAreaSqm;

  const classification = classifyBuilding(heightM, totalFloorAreaSqm, footprintAreaSqm);
  const maxAllowedHeightM = allowedHeightByOppositeRoad(roadSetback + road.rowWidthM);

  const zoningOsr = computeZoningOsr(totalFloorAreaSqm);
  const highRiseOsr = computeHighRiseOpenSpace(plotAreaSqm, isResidential, classification.isHighRiseOrXl);
  const worstOsr = worstCaseOpenSpace([zoningOsr, bylawOsr, highRiseOsr]);
  const providedOpenSpaceSqm = plotAreaSqm - footprintAreaSqm;

  const estimatedUnits = isResidential ? Math.floor(totalFloorAreaSqm / ASSUMED_UNIT_AREA_SQM) : null;
  const requiredSpaces = isResidential
    ? parkingSpacesRequired(Array.from({ length: estimatedUnits! }, () => ({ areaSqm: ASSUMED_UNIT_AREA_SQM })))
    : officeParkingSpacesRequired(totalFloorAreaSqm);
  const eia = { required: isResidential ? eiaRequired(estimatedUnits!, totalFloorAreaSqm) : null };

  const openSpacePercent = isResidential
    ? 'residential: 30% of plot (ข้อ 52(1)/MR33 ข้อ 6(1))'
    : 'office/non-residential: 10% of plot (ข้อ 52(2)/MR33 ข้อ 6(2))';

  const checklist: ChecklistItem[] = [
    {
      label: `FAR: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm (${far.bindingConstraint})`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail: 'zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5',
    },
    {
      label: `Open space: ${providedOpenSpaceSqm.toFixed(0)} / ${worstOsr.requiredOpenSpaceSqm.toFixed(0)} sqm required (worst of 3 checks, ${openSpacePercent})`,
      pass: providedOpenSpaceSqm >= worstOsr.requiredOpenSpaceSqm,
      detail: 'zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6',
    },
    {
      label: `Height: ${heightM.toFixed(1)} / ${maxAllowedHeightM.toFixed(0)} m allowed by opposite-road rule`,
      pass: heightM <= maxAllowedHeightM,
      detail: 'bma_bylaw_2544 ข้อ 49; floor-to-floor assumes mr55_2543 ข้อ 22 (2.6m cited min. clear height) + 0.6m structural/MEP allowance (assumption)',
    },
    isResidential
      ? {
          label: `Parking: ${requiredSpaces} spaces required for ~${estimatedUnits} estimated units`,
          pass: true,
          detail: 'bma_bylaw_2544 ข้อ 83(3), 84(3) - 1 space per unit (unit >=60 sqm)',
        }
      : {
          label: `Parking: ${requiredSpaces} spaces required (office, area-based)`,
          pass: true,
          detail: 'bma_bylaw_2544 ข้อ 83(6), 84(6) - 1 space per 60 sqm of office floor area',
        },
    isResidential
      ? {
          label: eia.required
            ? 'EIA filing required (unit count or floor area threshold met)'
            : 'No EIA filing required at this size',
          pass: true,
          detail: 'MONRE Notification B.E. 2561 (residential/condo threshold)',
        }
      : {
          label: 'EIA trigger not modeled for office buildings',
          pass: true,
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
    heightM,
    totalFloorAreaSqm,
    classification,
    maxAllowedHeightM,
    openSpace: {
      zoning: zoningOsr,
      bylaw: bylawOsr,
      highRise: highRiseOsr,
      worst: worstOsr,
      providedSqm: providedOpenSpaceSqm,
      pass: providedOpenSpaceSqm >= worstOsr.requiredOpenSpaceSqm,
    },
    parking: { requiredSpaces, estimatedUnits },
    eia,
    checklist,
  };
}
