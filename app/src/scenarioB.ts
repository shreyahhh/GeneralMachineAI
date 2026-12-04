import type { Feature, Polygon } from 'geojson';
import {
  computeMaxFloorArea,
  computeZoningOsr,
  computeBylawOpenSpace,
  computeHighRiseOpenSpace,
  worstCaseOpenSpace,
  effectiveRoadSetback,
  effectiveNeighborSetback,
  perimeterSetback,
  openingSetback,
  parkingSpacesRequired,
  officeParkingSpacesRequired,
  eiaRequired,
} from './rules/engine';
import { polygonAreaSqm, insetPolygonVariable, shrinkToArea, floorsFromFloorArea } from './geometry/envelope';
import { slopedHeightBands, worstBandCapHeightM, type HeightBand } from './geometry/slopedEnvelope';
import type { ChecklistItem, ScenarioInput } from './scenario';
import { DEFAULT_SCENARIO_INPUT } from './scenario';

const ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M = 30;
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
  podiumHeightBands: HeightBand[];
  towerHeightBands: HeightBand[];
  openSpace: { requiredSqm: number; providedAtGradeSqm: number; pass: boolean };
  parking: { requiredSpaces: number; providedSpaces: number; estimatedUnits: number | null; pass: boolean };
  eia: { required: boolean | null };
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
  const { plot, roadFacingEdgeIndices, roadRowWidthM, buildingType } = input;
  const { unitAreaSqm, floorToFloorM, parkingAreaPerSpaceSqm, netToGrossFactor } = input.assumptions;
  const isResidential = buildingType === 'residential';
  const plotAreaSqm = polygonAreaSqm(plot);
  const road = { rowWidthM: roadRowWidthM };

  const far = computeMaxFloorArea(plotAreaSqm, road);
  const isHighRiseOrXlByFloorArea = far.effectiveMaxFloorAreaSqm >= 10000;

  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  const roadSetback = effectiveRoadSetback(road.rowWidthM, isHighRiseOrXlByFloorArea);
  const neighborSetback = effectiveNeighborSetback(
    Math.max(
      perimeterSetback(ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M, plotAreaSqm),
      openingSetback(ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M)
    ),
    isHighRiseOrXlByFloorArea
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
  const bylawOsr = computeBylawOpenSpace(plotAreaSqm, isResidential);
  const requiredOpenSpaceSqm = worstCaseOpenSpace([
    computeZoningOsr(far.effectiveMaxFloorAreaSqm),
    bylawOsr,
    computeHighRiseOpenSpace(plotAreaSqm, isResidential, true),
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
  let upperFloorAreaSqm = far.effectiveMaxFloorAreaSqm;
  let podiumFloors = 0;
  let parkingFloorAreaSqm = 0;
  let requiredSpaces = 0;
  for (let pass = 0; pass < 2; pass++) {
    // Net-to-gross applies ONLY to the unit-count estimate, not to the gross
    // floor area the law itself defines and measures FAR/parking ratio against.
    const netUpperFloorAreaSqm = upperFloorAreaSqm * netToGrossFactor;
    requiredSpaces = isResidential
      ? parkingSpacesRequired(
          Array.from({ length: Math.floor(netUpperFloorAreaSqm / unitAreaSqm) }, () => ({
            areaSqm: unitAreaSqm,
          }))
        )
      : officeParkingSpacesRequired(upperFloorAreaSqm);
    const neededParkingAreaSqm = requiredSpaces * parkingAreaPerSpaceSqm;
    podiumFloors = podiumFootprintAreaSqm > 0 ? Math.ceil(neededParkingAreaSqm / podiumFootprintAreaSqm) : 0;
    parkingFloorAreaSqm = podiumFloors * podiumFootprintAreaSqm;
    upperFloorAreaSqm = Math.max(0, far.effectiveMaxFloorAreaSqm - parkingFloorAreaSqm);
  }
  const providedParkingSpaces = podiumFootprintAreaSqm > 0
    ? Math.floor((podiumFloors * podiumFootprintAreaSqm) / parkingAreaPerSpaceSqm)
    : 0;

  const towerFloors = floorsFromFloorArea(upperFloorAreaSqm, towerFootprintAreaSqm);
  const towerHeightM = towerFloors * floorToFloorM;
  const podiumHeightM = podiumFloors * floorToFloorM;
  const totalHeightM = podiumHeightM + towerHeightM;

  const actualUpperFloorAreaSqm = towerFloors * towerFootprintAreaSqm;
  const totalFloorAreaSqm = parkingFloorAreaSqm + actualUpperFloorAreaSqm;
  const estimatedUnits = isResidential
    ? Math.floor((actualUpperFloorAreaSqm * netToGrossFactor) / unitAreaSqm)
    : null;

  // ข้อ 49 is sloped, evaluated per point - apply it to both volumes
  // independently: the podium against its own height, and the tower against
  // its absolute height from ground (podium + tower stacked), since that's
  // the real height "at that point" once the tower sits on the podium.
  // Evaluating them independently (rather than modeling how the tower's
  // further-back position would relax ITS OWN cap further) is conservative,
  // not under-restrictive - a reasonable scoped approximation, not a guess.
  const podiumHeightBands = podiumFootprint
    ? slopedHeightBands(podiumFootprint, roadFacingEdgeIndices, roadSetback, road.rowWidthM, podiumHeightM)
    : [];
  const towerHeightBands = towerFootprint
    ? slopedHeightBands(towerFootprint, roadFacingEdgeIndices, roadSetback, road.rowWidthM, totalHeightM)
    : [];
  const podiumCapM = worstBandCapHeightM(podiumHeightBands);
  const towerCapM = worstBandCapHeightM(towerHeightBands);
  const maxAllowedHeightM = Math.min(podiumCapM, towerCapM);
  const heightPass = podiumHeightM <= podiumCapM && totalHeightM <= towerCapM;
  const eia = { required: isResidential ? eiaRequired(estimatedUnits!, actualUpperFloorAreaSqm) : null };

  const openSpacePass = providedOpenSpaceAtGradeSqm >= requiredOpenSpaceSqm;
  const parkingPass = providedParkingSpaces >= requiredSpaces;
  const openSpacePercent = isResidential
    ? 'residential: 30% of plot (ข้อ 52(1)/MR33 ข้อ 6(1))'
    : 'office/non-residential: 10% of plot (ข้อ 52(2)/MR33 ข้อ 6(2))';
  const upperUseLabel = isResidential ? 'residential' : 'office';

  const checklist: ChecklistItem[] = [
    {
      label: `FAR: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm (parking ${parkingFloorAreaSqm.toFixed(0)} + ${upperUseLabel} ${actualUpperFloorAreaSqm.toFixed(0)})`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail: 'zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5 - parking floor area netted out of the budget here',
    },
    {
      label: `Open space at grade: ${providedOpenSpaceAtGradeSqm.toFixed(0)} / ${requiredOpenSpaceSqm.toFixed(0)} sqm required (${openSpacePercent})`,
      pass: openSpacePass,
      detail: 'zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6 - the bigger podium footprint costs ground-level open space vs. Design A',
    },
    {
      label: `Height: podium ${podiumHeightM.toFixed(1)}/${podiumCapM === Infinity ? '∞' : podiumCapM.toFixed(0)}m, tower top ${totalHeightM.toFixed(1)}/${towerCapM === Infinity ? '∞' : towerCapM.toFixed(0)}m vs sloped opposite-road envelope`,
      pass: heightPass,
      detail: `bma_bylaw_2544 ข้อ 49 (height <= 2x distance to the opposite curb, evaluated per point, not one flat number); floor-to-floor is a ${floorToFloorM}m design assumption (editable) - legal minimum is ${isResidential ? '2.60m' : '3.00m'} floor-to-floor, mr55_2543 ข้อ 22`,
    },
    isResidential
      ? {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${podiumFloors} podium floors vs ${requiredSpaces} required`,
          pass: parkingPass,
          detail: `bma_bylaw_2544 ข้อ 83(3), 84(3); unit size ${unitAreaSqm} sqm and ${parkingAreaPerSpaceSqm} sqm/space are editable assumptions (ข้อ 86 cites only the 12 sqm bay itself)`,
        }
      : {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${podiumFloors} podium floors vs ${requiredSpaces} required (office, area-based)`,
          pass: parkingPass,
          detail: `bma_bylaw_2544 ข้อ 83(6), 84(6) - 1 space per 60 sqm office floor area; ${parkingAreaPerSpaceSqm} sqm/space is an editable assumption (ข้อ 86 cites only the 12 sqm bay itself)`,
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
    residentialFloorAreaSqm: actualUpperFloorAreaSqm,
    totalFloorAreaSqm,
    maxAllowedHeightM,
    podiumHeightBands,
    towerHeightBands,
    openSpace: { requiredSqm: requiredOpenSpaceSqm, providedAtGradeSqm: providedOpenSpaceAtGradeSqm, pass: openSpacePass },
    parking: { requiredSpaces, providedSpaces: providedParkingSpaces, estimatedUnits, pass: parkingPass },
    eia,
    checklist,
  };
}
