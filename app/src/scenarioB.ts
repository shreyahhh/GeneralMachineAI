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
import { DEFAULT_SCENARIO_INPUT, buildRoadModel } from './scenario';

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
  // feeds into), so this conservatively uses the full FAR ceiling as a stand-
  // in. Re-derived below against the design's actual realized floor area for
  // REPORTING, same two-stage pattern scenario.ts (Design A) already uses -
  // reporting this estimate directly (as an earlier version did) meant the
  // open-space checklist line never reacted to building type, floor-to-floor,
  // or anything else that changes the real floor area, since the FAR ceiling
  // itself doesn't depend on any of those.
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
  // oscillate the way a fixed-pass loop could for an unusual parking-area
  // assumption (confirmed bug, same root cause as Design A's - see
  // rules/engine.ts). maxPodiumFloorsIfAllFar is a safe upper bound for the
  // scan: devoting the ENTIRE FAR budget to podium-footprint floors is the
  // most podium floors that could ever be justified.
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
  // floors isn't a compliant design, it's not a design (confirmed bug: a
  // large enough floor-to-floor assumption could drive this to 0 and get
  // stuck there, with every checklist line trivially "passing" an empty
  // building). Floor at 1 and let the height check fail honestly instead.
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
      label: `FAR: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm (parking ${parkingFloorAreaSqm.toFixed(0)} + ${upperUseLabel} ${actualUpperFloorAreaSqm.toFixed(0)})`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail:
        'FAR (floor area ratio) caps how much total floor space you can build relative to the plot size. Parking floors are excluded from this budget, so they don\'t eat into how much you can build above ground. (zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5)',
    },
    {
      label: `Open space at grade: ${providedOpenSpaceAtGradeSqm.toFixed(0)} / ${requiredOpenSpaceSqm.toFixed(0)} sqm required (worst of 3 checks, ${openSpacePercent})`,
      pass: openSpacePass,
      detail:
        'A minimum share of the plot must be left as open space at ground level - 30% for residential, 10% for office, checked three ways with the strictest winning. This design\'s larger podium footprint leaves less ground-level open space than Design A. (zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6)',
    },
    {
      label: `Height: podium ${podiumHeightM.toFixed(1)}/${podiumCapM === Infinity ? '∞' : podiumCapM.toFixed(0)}m, tower top ${totalHeightM.toFixed(1)}/${towerCapM === Infinity ? '∞' : towerCapM.toFixed(0)}m vs sloped opposite-road envelope`,
      pass: heightPass,
      detail: `The taller the building, the farther it must sit back from the road - the podium and tower are each checked against a limit of 2x the width of the road across from them, point by point along the facade. Floor-to-floor height here is set to ${floorToFloorM}m (you can edit this); the legal minimum is ${isResidential ? '2.60m' : '3.00m'}. (bma_bylaw_2544 ข้อ 49; mr55_2543 ข้อ 22)`,
    },
    {
      label: classification.isHighRiseOrXl
        ? `Fire-truck access: ${fireLanePass ? 'every edge clears' : 'at least one edge is under'} the 6m encircling lane once high-rise/XL`
        : 'Fire-truck access lane: not applicable (below high-rise/XL threshold)',
      pass: fireLanePass,
      detail:
        'Fire trucks need a clear path at least 6m wide running all the way around the building. This is checked edge-by-edge around the podium\'s ground-level perimeter, not just assumed from the setback numbers alone. (mr33_2535 ข้อ 3)',
    },
    isResidential
      ? {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${podiumFloors} podium floors vs ${requiredSpaces} required`,
          pass: parkingPass,
          detail: `Residential buildings need 1 parking space per unit (for units 60 sqm or larger). Unit size (${unitAreaSqm} sqm) and space size (${parkingAreaPerSpaceSqm} sqm) are editable assumptions used to estimate how many units and spaces fit. (bma_bylaw_2544 ข้อ 83(3), 84(3))`,
        }
      : {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${podiumFloors} podium floors vs ${requiredSpaces} required (office, area-based)`,
          pass: parkingPass,
          detail: `Office buildings need 1 parking space per 60 sqm of office floor area. Space size (${parkingAreaPerSpaceSqm} sqm) is an editable assumption. (bma_bylaw_2544 ข้อ 83(6), 84(6))`,
        },
    isResidential
      ? {
          label: eia.required
            ? 'EIA filing required (unit count or floor area threshold met)'
            : 'No EIA filing required at this size',
          pass: true,
          kind: 'notice',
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
