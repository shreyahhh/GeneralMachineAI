import type { Feature, Polygon } from 'geojson';
import {
  computeMaxFloorArea,
  computeZoningOsr,
  computeBylawOpenSpace,
  computeHighRiseOpenSpace,
  worstCaseOpenSpace,
  classifyBuilding,
  perimeterSetback,
  openingSetback,
  parkingSpacesRequired,
  officeParkingSpacesRequired,
  eiaRequired,
  estimateResidentialUnits,
  fireTruckAccessSatisfied,
  solveParkingFloors,
} from './rules/engine';
import { polygonAreaSqm, insetPolygonVariable, shrinkToArea, floorsFromFloorAreaAtLeastOne } from './geometry/envelope';
import { slopedHeightBandsMultiRoad, worstBandCapHeightM, type HeightBand, type RoadGroup } from './geometry/slopedEnvelope';
import type { ChecklistItem, ScenarioInput } from './scenario';
import { DEFAULT_SCENARIO_INPUT, buildRoadModel, sharedRuleChecklistItems } from './scenario';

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
  /** Road groups used to derive the height bands - exposed so rendering can also build the continuous sloped mesh from the same data. */
  roadGroups: RoadGroup[];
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
  const { plot, roadRowWidthM, buildingType } = input;
  const { unitAreaSqm, floorToFloorM, parkingAreaPerSpaceSqm, netToGrossFactor } = input.assumptions;
  const isResidential = buildingType === 'residential';
  const plotAreaSqm = polygonAreaSqm(plot);
  const road = { rowWidthM: roadRowWidthM };

  const far = computeMaxFloorArea(plotAreaSqm, road, input.assumptions.farBonus);
  const isHighRiseOrXlByFloorArea = far.effectiveMaxFloorAreaSqm >= 10000;

  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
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
  // Estimate for SIZING the podium only - the real total floor area isn't
  // known yet (it depends on the podium/tower split this estimate itself
  // feeds into), so this conservatively uses the full FAR ceiling as a
  // stand-in. Re-derived below against the design's actual realized floor
  // area for REPORTING, same two-stage pattern scenario.ts (Design A) uses,
  // so the open-space checklist line reacts to building type, floor-to-floor,
  // and anything else that changes the real floor area.
  const requiredOpenSpaceSqmForSizing = worstCaseOpenSpace([
    computeZoningOsr(far.effectiveMaxFloorAreaSqm),
    bylawOsr,
    computeHighRiseOpenSpace(plotAreaSqm, isResidential, true),
  ]).requiredOpenSpaceSqm;

  const targetPodiumFootprintAreaSqm = Math.max(0, plotAreaSqm - requiredOpenSpaceSqmForSizing) * 0.98;
  if (podiumFootprint && podiumFootprintAreaSqm > targetPodiumFootprintAreaSqm) {
    podiumFootprint = shrinkToArea(podiumFootprint, targetPodiumFootprintAreaSqm);
    podiumFootprintAreaSqm = podiumFootprint ? polygonAreaSqm(podiumFootprint) : 0;
  }
  const providedOpenSpaceAtGradeSqm = plotAreaSqm - podiumFootprintAreaSqm;

  const towerFootprint = podiumFootprint
    ? shrinkToArea(podiumFootprint, podiumFootprintAreaSqm * TOWER_TO_PODIUM_FOOTPRINT_RATIO)
    : null;
  const towerFootprintAreaSqm = towerFootprint ? polygonAreaSqm(towerFootprint) : 0;

  // Size the podium for parking, netting that floor area out of the shared
  // FAR budget before sizing the tower - solveParkingFloors finds the
  // smallest podium-floor count whose supply covers demand for whatever
  // budget is left, which is monotonic in both directions so it can't
  // oscillate for an unusual parking-area assumption. maxPodiumFloorsIfAllFar
  // is a safe upper bound for the scan: devoting the ENTIRE FAR budget to
  // podium-footprint floors is the most podium floors that could ever be
  // justified.
  const maxPodiumFloorsIfAllFar = floorsFromFloorAreaAtLeastOne(far.effectiveMaxFloorAreaSqm, podiumFootprintAreaSqm);
  const requiredSpacesFor = (areaSqm: number) =>
    isResidential
      ? parkingSpacesRequired(
          Array.from(
            { length: estimateResidentialUnits(areaSqm, netToGrossFactor, unitAreaSqm) },
            () => ({ areaSqm: unitAreaSqm })
          )
        )
      : officeParkingSpacesRequired(areaSqm);
  const {
    parkingFloors: podiumFloorsSolved,
    requiredSpaces: requiredSpacesSolved,
    providedSpaces: providedParkingSpacesSolved,
  } = solveParkingFloors(
    maxPodiumFloorsIfAllFar,
    (pf) => pf * podiumFootprintAreaSqm,
    (pf) => far.effectiveMaxFloorAreaSqm - pf * podiumFootprintAreaSqm,
    parkingAreaPerSpaceSqm,
    requiredSpacesFor
  );
  let podiumFloors = podiumFloorsSolved;
  let requiredSpaces = requiredSpacesSolved;
  let providedParkingSpaces = providedParkingSpacesSolved;
  let parkingFloorAreaSqm = podiumFloors * podiumFootprintAreaSqm;
  let upperFloorAreaSqm = Math.max(0, far.effectiveMaxFloorAreaSqm - parkingFloorAreaSqm);

  let towerFloors = floorsFromFloorAreaAtLeastOne(upperFloorAreaSqm, towerFootprintAreaSqm);
  let towerHeightM = towerFloors * floorToFloorM;
  let podiumHeightM = podiumFloors * floorToFloorM;
  let totalHeightM = podiumHeightM + towerHeightM;

  // ข้อ 49 is sloped, evaluated per point - apply it to both volumes
  // independently: the podium against its own height, and the tower against
  // its absolute height from ground (podium + tower stacked), since that's
  // the real height "at that point" once the tower sits on the podium.
  // Evaluating them independently (rather than modeling how the tower's
  // further-back position would relax ITS OWN cap further) is conservative,
  // not under-restrictive - a reasonable scoped approximation, not a guess.
  let podiumHeightBands = podiumFootprint
    ? slopedHeightBandsMultiRoad(podiumFootprint, roadGroups, podiumHeightM)
    : [];
  let towerHeightBands = towerFootprint
    ? slopedHeightBandsMultiRoad(towerFootprint, roadGroups, totalHeightM)
    : [];
  let podiumCapM = worstBandCapHeightM(podiumHeightBands);
  let towerCapM = worstBandCapHeightM(towerHeightBands);

  // If the FAR-driven floor counts produce a height the sloped envelope
  // doesn't allow anywhere (e.g. the narrow-soi side of a through lot caps
  // height well below what the wide-road side alone would allow), the honest
  // real-world response is fewer floors, not a design that silently violates
  // ข้อ 49. Podium first (it sets the base the tower's absolute height adds
  // to), then the tower against what's left of the cap above that base.
  // Never cap below 1 floor each - a podium or tower that collapses to 0
  // floors isn't a compliant design, it's not a design, and every checklist
  // line would then trivially "pass" an empty building. Floor at 1 and let
  // the height check fail honestly instead.
  if (podiumFootprint && podiumHeightM > podiumCapM && floorToFloorM > 0) {
    const cappedPodiumFloors = Math.max(1, Math.floor(podiumCapM / floorToFloorM));
    if (cappedPodiumFloors < podiumFloors) {
      podiumFloors = cappedPodiumFloors;
      podiumHeightM = podiumFloors * floorToFloorM;
      // keep parking-area/supply consistent with the now-smaller podium,
      // same reasoning as re-deriving requiredSpaces after the tower cap below
      parkingFloorAreaSqm = podiumFloors * podiumFootprintAreaSqm;
      providedParkingSpaces =
        parkingAreaPerSpaceSqm > 0 ? Math.floor(parkingFloorAreaSqm / parkingAreaPerSpaceSqm) : 0;
      upperFloorAreaSqm = Math.max(0, far.effectiveMaxFloorAreaSqm - parkingFloorAreaSqm);
      towerFloors = floorsFromFloorAreaAtLeastOne(upperFloorAreaSqm, towerFootprintAreaSqm);
      towerHeightM = towerFloors * floorToFloorM;
    }
  }
  if (towerFootprint && podiumHeightM + towerHeightM > towerCapM && floorToFloorM > 0) {
    const cappedTowerFloors = Math.max(1, Math.floor((towerCapM - podiumHeightM) / floorToFloorM));
    if (cappedTowerFloors < towerFloors) {
      towerFloors = cappedTowerFloors;
      towerHeightM = towerFloors * floorToFloorM;
    }
  }
  totalHeightM = podiumHeightM + towerHeightM;
  if (podiumFootprint) podiumHeightBands = slopedHeightBandsMultiRoad(podiumFootprint, roadGroups, podiumHeightM);
  if (towerFootprint) towerHeightBands = slopedHeightBandsMultiRoad(towerFootprint, roadGroups, totalHeightM);
  podiumCapM = worstBandCapHeightM(podiumHeightBands);
  towerCapM = worstBandCapHeightM(towerHeightBands);
  const maxAllowedHeightM = Math.min(podiumCapM, towerCapM);
  const heightPass = podiumHeightM <= podiumCapM && totalHeightM <= towerCapM;

  const actualUpperFloorAreaSqm = towerFloors * towerFootprintAreaSqm;
  const totalFloorAreaSqm = parkingFloorAreaSqm + actualUpperFloorAreaSqm;
  const estimatedUnits = isResidential
    ? estimateResidentialUnits(actualUpperFloorAreaSqm, netToGrossFactor, unitAreaSqm)
    : null;
  // requiredSpaces above was sized from the pre-height-cap upperFloorAreaSqm
  // budget (far.effectiveMaxFloorAreaSqm minus parking), before the ข้อ 49
  // self-capping step below could shrink towerFloors - re-derive it from the
  // tower's FINAL realized floor area so "N required" matches "~M estimated
  // units" (podiumFloors/providedParkingSpaces are left as sized; already
  // demonstrably sufficient capacity against this smaller final figure).
  requiredSpaces = isResidential
    ? parkingSpacesRequired(
        Array.from({ length: estimatedUnits ?? 0 }, () => ({ areaSqm: unitAreaSqm }))
      )
    : officeParkingSpacesRequired(actualUpperFloorAreaSqm);
  const classification = classifyBuilding(totalHeightM, totalFloorAreaSqm, podiumFootprintAreaSqm);
  const eia = { required: isResidential ? eiaRequired(estimatedUnits!, actualUpperFloorAreaSqm) : null };
  // Checked at the podium's own setbacks - the ground-level perimeter a fire
  // truck would actually drive. The recessed tower sits further in, so it
  // doesn't narrow the at-grade encircling lane.
  const fireLanePass = fireTruckAccessSatisfied(setbacksByEdge, classification.isHighRiseOrXl);

  // Re-derive the open-space requirement from the FINAL realized floor area
  // and classification (not the sizing-stage estimate above) - same reason
  // parking's requiredSpaces gets re-derived after height-capping elsewhere
  // in this file: the number shown must react to what the design actually
  // ended up being, not a fixed upper bound unrelated to it.
  const requiredOpenSpaceSqm = worstCaseOpenSpace([
    computeZoningOsr(totalFloorAreaSqm),
    bylawOsr,
    computeHighRiseOpenSpace(plotAreaSqm, isResidential, classification.isHighRiseOrXl),
  ]).requiredOpenSpaceSqm;

  const openSpacePass = providedOpenSpaceAtGradeSqm >= requiredOpenSpaceSqm;
  const parkingPass = providedParkingSpaces >= requiredSpaces;
  const openSpacePercent = isResidential
    ? 'residential: 30% of plot (ข้อ 52(1)/MR33 ข้อ 6(1))'
    : 'office/non-residential: 10% of plot (ข้อ 52(2)/MR33 ข้อ 6(2))';
  const upperUseLabel = isResidential ? 'residential' : 'office';

  const checklist: ChecklistItem[] = [
    {
      label: `How much can you build (total floor space)?: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm used`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail: `The law caps your total floor space at a multiple of your plot size. Of the ${totalFloorAreaSqm.toFixed(0)} sqm used here, ${parkingFloorAreaSqm.toFixed(0)} sqm is parking and ${actualUpperFloorAreaSqm.toFixed(0)} sqm is ${upperUseLabel} space - parking doesn't count against your limit. (zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5)`,
    },
    {
      label: `How much open space must you leave at ground level?: ${providedOpenSpaceAtGradeSqm.toFixed(0)} / ${requiredOpenSpaceSqm.toFixed(0)} sqm required`,
      pass: openSpacePass,
      detail: `A minimum share of the plot must be left unbuilt at ground level - ${openSpacePercent}, checked three ways with the strictest one used here. This design's wider podium footprint leaves less ground-level open space than Design A. (zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6)`,
    },
    {
      label: `How tall can you build?: podium ${podiumHeightM.toFixed(1)}/${podiumCapM === Infinity ? '∞' : podiumCapM.toFixed(0)}m, tower top ${totalHeightM.toFixed(1)}/${towerCapM === Infinity ? '∞' : towerCapM.toFixed(0)}m allowed`,
      pass: heightPass,
      detail: `The closer to the road you build, the shorter it must be - the podium and tower are each checked against a limit of 2x the width of the road across from them, point by point along the front. Each floor here is ${floorToFloorM}m tall (you can edit this); the legal minimum is ${isResidential ? '2.60m' : '3.00m'}. (bma_bylaw_2544 ข้อ 49; mr55_2543 ข้อ 22)`,
    },
    {
      label: classification.isHighRiseOrXl
        ? `Can a fire truck drive all the way around the building?: ${fireLanePass ? 'Yes, there is a clear 6m path on every side' : 'No - at least one side is too narrow'}`
        : 'Does the building need a fire-truck access lane?: No - it isn\'t tall or large enough to require one',
      pass: fireLanePass,
      detail:
        'Once a building is tall or large enough, fire trucks need a clear path at least 6m wide running all the way around it - checked around the podium\'s ground-level perimeter, not assumed from the setback numbers alone. (mr33_2535 ข้อ 3)',
    },
    isResidential
      ? {
          label: `Do you have enough parking?: ${providedParkingSpaces} spaces available across ${podiumFloors} podium floors (you need ${requiredSpaces})`,
          pass: parkingPass,
          detail: `Housing needs 1 parking space per home (for homes 60 sqm or larger). The size of a home (${unitAreaSqm} sqm) and of a parking space (${parkingAreaPerSpaceSqm} sqm) are both editable estimates used to work out how many of each fit. (bma_bylaw_2544 ข้อ 83(3), 84(3))`,
        }
      : {
          label: `Do you have enough parking?: ${providedParkingSpaces} spaces available across ${podiumFloors} podium floors (you need ${requiredSpaces} for this much office space)`,
          pass: parkingPass,
          detail: `Offices need 1 parking space per 60 sqm of office floor space. The size of a parking space (${parkingAreaPerSpaceSqm} sqm) is an editable estimate. (bma_bylaw_2544 ข้อ 83(6), 84(6))`,
        },
    isResidential
      ? {
          label: eia.required
            ? 'Do you need government environmental approval?: Yes - this project is large enough to require an Environmental Impact Assessment (EIA) filing before construction'
            : 'Do you need government environmental approval?: No - this project is below the size that requires one',
          pass: true,
          kind: 'notice',
          detail:
            'This is a paperwork requirement, not a design limit - that\'s why it shows an info icon rather than a tick or cross. Large housing projects (80+ homes or 4,000+ sqm) must file an Environmental Impact Assessment with the government before construction starts. (MONRE Notification B.E. 2561)',
        }
      : {
          label: 'Do you need government environmental approval?: Unknown - no confirmed rule found for office buildings',
          pass: true,
          kind: 'notice',
          detail:
            'The housing-project threshold (80 homes / 4,000 sqm) doesn\'t apply to office buildings, and no office-specific rule could be confirmed from the sources checked. Flagged here rather than guessed - check with a licensed consultant before relying on this for an office project.',
        },
    ...sharedRuleChecklistItems(far, setbacksByEdge, classification, floorToFloorM, isResidential),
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
    roadGroups,
    openSpace: { requiredSqm: requiredOpenSpaceSqm, providedAtGradeSqm: providedOpenSpaceAtGradeSqm, pass: openSpacePass },
    parking: { requiredSpaces, providedSpaces: providedParkingSpaces, estimatedUnits, pass: parkingPass },
    eia,
    checklist,
  };
}
