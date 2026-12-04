import type { Feature, Polygon } from 'geojson';
import {
  computeMaxFloorArea,
  computeZoningOsr,
  computeBylawOpenSpace,
  computeHighRiseOpenSpace,
  worstCaseOpenSpace,
  effectiveRoadSetback,
  perimeterSetback,
  openingSetback,
  allowedHeightByOppositeRoad,
  parkingSpacesRequired,
  eiaRequired,
} from './rules/engine';
import { polygonAreaSqm, insetPolygonVariable, shrinkToArea, floorsFromFloorArea } from './geometry/envelope';
import type { ChecklistItem, ScenarioInput } from './scenario';
import { DEFAULT_SCENARIO_INPUT } from './scenario';

const FLOOR_TO_FLOOR_M = 3.2;
const ASSUMED_UNIT_AREA_SQM = 65;
const ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M = 30;
// Bay (2.4 x 5m = 12 sqm, per bma_bylaw_2544 ข้อ 86) plus a share of drive aisle/
// circulation space - a common rough rule of thumb for gross parking floor area
// per space, used here only to size the podium, not cited to a specific clause.
const PARKING_AREA_PER_SPACE_SQM = 30;
const TOWER_TO_PODIUM_FOOTPRINT_RATIO = 0.6;

export interface PodiumTowerResult {
  plotAreaSqm: number;
  far: ReturnType<typeof computeMaxFloorArea>;
  podiumFootprint: Feature<Polygon> | null;
  podiumFootprintAreaSqm: number;
  podiumFloors: number;
  podiumHeightM: number;
  towerFootprint: Feature<Polygon> | null;
  towerFootprintAreaSqm: number;
  towerFloors: number;
  towerHeightM: number;
  totalHeightM: number;
  parkingFloorAreaSqm: number;
  residentialFloorAreaSqm: number;
  totalFloorAreaSqm: number;
  maxAllowedHeightM: number;
  openSpace: { requiredSqm: number; providedAtGradeSqm: number; pass: boolean };
  parking: { requiredSpaces: number; providedSpaces: number; estimatedUnits: number; pass: boolean };
  eia: { required: boolean };
  checklist: ChecklistItem[];
}

/**
 * Design B: podium (parking, full setback footprint) + a slimmer residential
 * tower set back further on top. Unlike Design A (scenario.ts, a single uniform
 * slim footprint), this nets parking floor area OUT of the FAR budget before
 * sizing the residential tower - addressing the "parking counts toward FAR"
 * finding from docs/rules.json - at the cost of a bigger footprint at grade,
 * which may fail the open-space check where Design A passes it. Reporting that
 * honestly is the point of having two designs with their own checklists.
 */
export function evaluatePodiumTowerScenario(
  input: ScenarioInput = DEFAULT_SCENARIO_INPUT
): PodiumTowerResult {
  const { plot, roadFacingEdgeIndices, roadRowWidthM } = input;
  const plotAreaSqm = polygonAreaSqm(plot);
  const road = { rowWidthM: roadRowWidthM };

  const far = computeMaxFloorArea(plotAreaSqm, road);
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

  let podiumFootprint = insetPolygonVariable(plot, setbacksByEdge);
  let podiumFootprintAreaSqm = podiumFootprint ? polygonAreaSqm(podiumFootprint) : 0;

  // Same open-space-driven sizing as Design A (scenario.ts): the open space
  // required here is independent of footprint size (driven by the fixed FAR
  // target and plot area), so the podium - not just the tower - has to leave
  // room for it. A podium sized purely for setback compliance can still be
  // too big to leave the required ground-level open space; the brief asks
  // for designs "that fit", so both designs are sized to actually pass this,
  // not just to look bigger for parking at the cost of a checklist failure.
  const bylawOsr = computeBylawOpenSpace(plotAreaSqm, true);
  const requiredOpenSpaceSqm = worstCaseOpenSpace([
    computeZoningOsr(far.effectiveMaxFloorAreaSqm),
    bylawOsr,
    computeHighRiseOpenSpace(plotAreaSqm, true, true),
  ]).requiredOpenSpaceSqm;

  const targetPodiumFootprintAreaSqm = Math.max(0, plotAreaSqm - requiredOpenSpaceSqm) * 0.98;
  if (podiumFootprint && podiumFootprintAreaSqm > targetPodiumFootprintAreaSqm) {
    podiumFootprint = shrinkToArea(podiumFootprint, targetPodiumFootprintAreaSqm);
    podiumFootprintAreaSqm = podiumFootprint ? polygonAreaSqm(podiumFootprint) : 0;
  }
  const providedOpenSpaceAtGradeSqm = plotAreaSqm - podiumFootprintAreaSqm;

  const towerFootprint = podiumFootprint
    ? shrinkToArea(podiumFootprint, podiumFootprintAreaSqm * TOWER_TO_PODIUM_FOOTPRINT_RATIO)
    : null;
  const towerFootprintAreaSqm = towerFootprint ? polygonAreaSqm(towerFootprint) : 0;

  // two-pass netting: size the podium for parking, net that out of the FAR
  // budget, then re-check whether the resulting (smaller) unit count still
  // needs the same amount of parking. Converges in practice within 2 passes
  // for the ratios involved here - not a full fixed-point solve.
  let residentialFloorAreaSqm = far.effectiveMaxFloorAreaSqm;
  let podiumFloors = 0;
  let parkingFloorAreaSqm = 0;
  let requiredSpaces = 0;
  for (let pass = 0; pass < 2; pass++) {
    const estimatedUnits = Math.floor(residentialFloorAreaSqm / ASSUMED_UNIT_AREA_SQM);
    requiredSpaces = parkingSpacesRequired(
      Array.from({ length: estimatedUnits }, () => ({ areaSqm: ASSUMED_UNIT_AREA_SQM }))
    );
    const neededParkingAreaSqm = requiredSpaces * PARKING_AREA_PER_SPACE_SQM;
    podiumFloors = podiumFootprintAreaSqm > 0 ? Math.ceil(neededParkingAreaSqm / podiumFootprintAreaSqm) : 0;
    parkingFloorAreaSqm = podiumFloors * podiumFootprintAreaSqm;
    residentialFloorAreaSqm = Math.max(0, far.effectiveMaxFloorAreaSqm - parkingFloorAreaSqm);
  }
  const estimatedUnits = Math.floor(residentialFloorAreaSqm / ASSUMED_UNIT_AREA_SQM);
  const providedParkingSpaces = podiumFootprintAreaSqm > 0
    ? Math.floor((podiumFloors * podiumFootprintAreaSqm) / PARKING_AREA_PER_SPACE_SQM)
    : 0;

  const towerFloors = floorsFromFloorArea(residentialFloorAreaSqm, towerFootprintAreaSqm);
  const towerHeightM = towerFloors * FLOOR_TO_FLOOR_M;
  const podiumHeightM = podiumFloors * FLOOR_TO_FLOOR_M;
  const totalHeightM = podiumHeightM + towerHeightM;

  const actualResidentialFloorAreaSqm = towerFloors * towerFootprintAreaSqm;
  const totalFloorAreaSqm = parkingFloorAreaSqm + actualResidentialFloorAreaSqm;

  const maxAllowedHeightM = allowedHeightByOppositeRoad(roadSetback + road.rowWidthM);
  const eia = { required: eiaRequired(estimatedUnits, actualResidentialFloorAreaSqm) };

  const openSpacePass = providedOpenSpaceAtGradeSqm >= requiredOpenSpaceSqm;
  const parkingPass = providedParkingSpaces >= requiredSpaces;

  const checklist: ChecklistItem[] = [
    {
      label: `FAR: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm (parking ${parkingFloorAreaSqm.toFixed(0)} + residential ${actualResidentialFloorAreaSqm.toFixed(0)})`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail: 'zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5 - parking floor area netted out of the budget here',
    },
    {
      label: `Open space at grade: ${providedOpenSpaceAtGradeSqm.toFixed(0)} / ${requiredOpenSpaceSqm.toFixed(0)} sqm required`,
      pass: openSpacePass,
      detail: 'zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52(1); mr33_2535 ข้อ 6(1) - the bigger podium footprint costs ground-level open space vs. Design A',
    },
    {
      label: `Height: ${totalHeightM.toFixed(1)} / ${maxAllowedHeightM.toFixed(0)} m allowed by opposite-road rule`,
      pass: totalHeightM <= maxAllowedHeightM,
      detail: 'bma_bylaw_2544 ข้อ 49',
    },
    {
      label: `Parking: ${providedParkingSpaces} spaces provided across ${podiumFloors} podium floors vs ${requiredSpaces} required`,
      pass: parkingPass,
      detail: 'bma_bylaw_2544 ข้อ 83(3), 84(3)',
    },
    {
      label: eia.required
        ? 'EIA filing required (unit count or floor area threshold met)'
        : 'No EIA filing required at this size',
      pass: true,
      detail: 'MONRE Notification B.E. 2561',
    },
  ];

  return {
    plotAreaSqm,
    far,
    podiumFootprint,
    podiumFootprintAreaSqm,
    podiumFloors,
    podiumHeightM,
    towerFootprint,
    towerFootprintAreaSqm,
    towerFloors,
    towerHeightM,
    totalHeightM,
    parkingFloorAreaSqm,
    residentialFloorAreaSqm: actualResidentialFloorAreaSqm,
    totalFloorAreaSqm,
    maxAllowedHeightM,
    openSpace: { requiredSqm: requiredOpenSpaceSqm, providedAtGradeSqm: providedOpenSpaceAtGradeSqm, pass: openSpacePass },
    parking: { requiredSpaces, providedSpaces: providedParkingSpaces, estimatedUnits, pass: parkingPass },
    eia,
    checklist,
  };
}
