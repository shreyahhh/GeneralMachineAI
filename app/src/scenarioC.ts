import * as turf from '@turf/turf';
import type { Feature, Point, Polygon, MultiPolygon } from 'geojson';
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
import { polygonAreaSqm, insetPolygonVariable, shrinkToArea, floorsFromFloorArea } from './geometry/envelope';
import { slopedHeightBandsMultiRoad, worstBandCapHeightM, type HeightBand } from './geometry/slopedEnvelope';
import type { ChecklistItem, ScenarioInput } from './scenario';
import { DEFAULT_SCENARIO_INPUT, buildRoadModel } from './scenario';

const ASSUMED_HEIGHT_FOR_NEIGHBOR_SETBACK_TIER_M = 30;
// Below this, a "courtyard" would be a sliver, not a usable open court - skip
// forming one rather than carve a cosmetically pointless hole.
const MIN_MEANINGFUL_COURTYARD_SQM = 15;

export interface MassingBand {
  footprint: Feature<Polygon | MultiPolygon>;
  capHeightM: number;
}

export interface CourtyardResult {
  plotAreaSqm: number;
  far: ReturnType<typeof computeMaxFloorArea>;
  footprint: Feature<Polygon | MultiPolygon> | null; // the actual ring/perimeter-block footprint (with court carved, if formed)
  footprintAreaSqm: number;
  courtyardFormed: boolean;
  courtyardAreaSqm: number;
  floors: number;
  parkingFloors: number;
  upperFloorAreaSqm: number;
  heightM: number;
  totalFloorAreaSqm: number;
  classification: ReturnType<typeof classifyBuilding>;
  maxAllowedHeightM: number;
  heightBands: HeightBand[]; // the outer (solid) massing's cap bands - what actually governs ข้อ 49
  massingBands: MassingBand[]; // same bands with the courtyard void subtracted, for rendering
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

function safeDifference(
  a: Feature<Polygon | MultiPolygon>,
  b: Feature<Polygon | MultiPolygon>
): Feature<Polygon | MultiPolygon> | null {
  try {
    return (turf.difference(turf.featureCollection([a, b])) as Feature<Polygon | MultiPolygon>) ?? null;
  } catch {
    return null;
  }
}

function safeBuffer(polygon: Feature<Polygon>, distanceM: number): Feature<Polygon> | null {
  try {
    return (turf.buffer(polygon, -distanceM / 1000, { units: 'kilometers' }) as Feature<Polygon>) ?? null;
  } catch {
    return null;
  }
}

function safeIntersect(
  a: Feature<Polygon | MultiPolygon>,
  b: Feature<Polygon | MultiPolygon>
): Feature<Polygon | MultiPolygon> | null {
  try {
    return (turf.intersect(turf.featureCollection([a, b])) as Feature<Polygon | MultiPolygon>) ?? null;
  } catch {
    return null;
  }
}

/**
 * A rectangular court, oriented to the building's own front (the primary
 * road-facing edge's bearing) rather than a shape that just mirrors the
 * outer footprint's own outline - a real perimeter block's court is
 * typically a simple rectangle even on an irregular site, not a scaled copy
 * of the plot's silhouette. Built by rotating the footprint so that bearing
 * lines up with north, taking its axis-aligned bounding box in that rotated
 * frame (now equivalent to an oriented bounding box in the real frame),
 * insetting that box by `ringDepthM` on every side, then rotating back.
 * Finally intersected with the real footprint, since the oriented bounding
 * box's corners can fall outside an irregular/concave footprint even though
 * its center doesn't - without this, the "court" could poke outside the
 * actual building outline on a non-rectangular plot.
 *
 * Returns null (fall back to no court, same as the ring-buffer approach
 * before it) if any step degenerates or the result is too small to be a
 * meaningful court - a concave/narrow plot can legitimately produce no
 * sensible rectangle at this depth.
 */
function buildRectangularCourtyard(
  outerFootprint: Feature<Polygon>,
  orientationBearingDeg: number,
  ringDepthM: number
): Feature<Polygon | MultiPolygon> | null {
  let pivot: Feature<Point>;
  try {
    pivot = turf.centroid(outerFootprint);
  } catch {
    return null;
  }

  let rotated: Feature<Polygon> | null;
  try {
    rotated = turf.transformRotate(outerFootprint, -orientationBearingDeg, { pivot }) as Feature<Polygon>;
  } catch {
    return null;
  }
  if (!rotated) return null;

  let bboxRect: Feature<Polygon>;
  try {
    bboxRect = turf.bboxPolygon(turf.bbox(rotated));
  } catch {
    return null;
  }

  const insetRect = safeBuffer(bboxRect, ringDepthM);
  if (!insetRect || polygonAreaSqm(insetRect) <= 0) return null;

  let rotatedBack: Feature<Polygon> | null;
  try {
    rotatedBack = turf.transformRotate(insetRect, orientationBearingDeg, { pivot }) as Feature<Polygon>;
  } catch {
    return null;
  }
  if (!rotatedBack) return null;

  // Clip to the real (possibly irregular/concave) footprint - the rotated
  // rectangle's corners aren't guaranteed to stay inside it.
  const clipped = safeIntersect(outerFootprint, rotatedBack);
  if (!clipped || polygonAreaSqm(clipped) <= 0) return null;
  return clipped;
}

/**
 * Design C: a perimeter block (Design A's same setback-compliant outer
 * footprint) with an open courtyard carved out of the middle, at an editable
 * ring depth (`assumptions.courtyardRingDepthM`) - the classic Bangkok "ring
 * block" shape. The
 * court's own area counts directly toward the open-space requirement: the
 * floor footprint used for FAR/floors/parking is the RING's own area (outer
 * minus the court), computed via turf.area on a polygon-with-hole, which is
 * exactly plotAreaSqm minus this ring area more open space than Design A's
 * solid footprint leaves, for free, by construction. On a plot too small or
 * too narrow for a meaningful court (the ring buffer collapses to near-zero
 * or the subtraction degenerates), this gracefully falls back to the solid
 * outer footprint - same massing as Design A - rather than force a
 * degenerate court or crash; `courtyardFormed` reports which happened.
 *
 * The sloped ข้อ 49 height cap is computed against the OUTER (solid)
 * footprint, not the ring: the rule measures distance from the building MASS
 * to the opposite road, and a void in the middle of the floor plate doesn't
 * change where that mass's outer edge sits relative to the road. The
 * courtyard hole is subtracted from each band's footprint separately, only
 * for the rendered 3D massing.
 */
export function evaluateCourtyardScenario(input: ScenarioInput = DEFAULT_SCENARIO_INPUT): CourtyardResult {
  const { plot, roadRowWidthM, buildingType } = input;
  const { unitAreaSqm, floorToFloorM, parkingAreaPerSpaceSqm, netToGrossFactor, courtyardRingDepthM } = input.assumptions;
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

  // Same outer-footprint sizing as Design A: inset for setbacks, then shrink
  // further if that alone would already leave too little open space - the
  // court (below) is additional credit on top of this baseline, never a
  // substitute for it.
  let outerFootprint = insetPolygonVariable(plot, setbacksByEdge);
  let outerFootprintAreaSqm = outerFootprint ? polygonAreaSqm(outerFootprint) : 0;

  const zoningOsrAtTarget = computeZoningOsr(far.effectiveMaxFloorAreaSqm);
  const bylawOsr = computeBylawOpenSpace(plotAreaSqm, isResidential);
  const highRiseOsrAtTarget = computeHighRiseOpenSpace(plotAreaSqm, isResidential, true);
  const requiredOpenSpaceSqmForSizing = worstCaseOpenSpace([
    zoningOsrAtTarget,
    bylawOsr,
    highRiseOsrAtTarget,
  ]).requiredOpenSpaceSqm;

  const targetOuterFootprintAreaSqm = Math.max(0, plotAreaSqm - requiredOpenSpaceSqmForSizing) * 0.98;
  if (outerFootprint && outerFootprintAreaSqm > targetOuterFootprintAreaSqm) {
    outerFootprint = shrinkToArea(outerFootprint, targetOuterFootprintAreaSqm);
    outerFootprintAreaSqm = outerFootprint ? polygonAreaSqm(outerFootprint) : 0;
  }

  // Orient the court to the building's own front - the primary road-facing
  // edge's bearing, taken from the ORIGINAL plot (not the footprint: its
  // edge indices can differ in count/order from the plot's after insetting,
  // the same mismatch already found and fixed in slopedHeightBandsMultiRoad).
  // Falls back to 0 (true-north-aligned) if, unusually, no road edge is
  // selected at all - validateRoadSelection normally prevents that in the
  // UI, but this function should still produce something sane either way.
  const primaryEdgeIndex = input.roadFacingEdgeIndices[0];
  const orientationBearingDeg =
    primaryEdgeIndex !== undefined && primaryEdgeIndex >= 0 && primaryEdgeIndex < edgeCount
      ? turf.bearing(turf.point(ring[primaryEdgeIndex]), turf.point(ring[primaryEdgeIndex + 1]))
      : 0;

  // Carve the courtyard: a rectangle oriented to the building's front,
  // inset from the footprint's own oriented bounding box by the editable
  // courtyardRingDepthM assumption - a real perimeter block's court is
  // typically a simple rectangle, not a scaled copy of an irregular plot's
  // silhouette. Degrades to "no court" (solid outer footprint) if any step
  // degenerates or the resulting court is too small to be meaningful.
  let courtyardFormed = false;
  let courtyardAreaSqm = 0;
  let innerHole: Feature<Polygon | MultiPolygon> | null = null;
  let footprint: Feature<Polygon | MultiPolygon> | null = outerFootprint;
  if (outerFootprint) {
    const rectangularCourt = buildRectangularCourtyard(outerFootprint, orientationBearingDeg, courtyardRingDepthM);
    if (rectangularCourt && polygonAreaSqm(rectangularCourt) >= MIN_MEANINGFUL_COURTYARD_SQM) {
      const carved = safeDifference(outerFootprint, rectangularCourt);
      if (carved) {
        footprint = carved;
        innerHole = rectangularCourt;
        courtyardFormed = true;
        courtyardAreaSqm = polygonAreaSqm(rectangularCourt);
      }
    }
  }
  let footprintAreaSqm = footprint ? polygonAreaSqm(footprint) : 0;

  let floors = floorsFromFloorArea(far.effectiveMaxFloorAreaSqm, footprintAreaSqm);
  let heightM = floors * floorToFloorM;

  let heightBands = outerFootprint ? slopedHeightBandsMultiRoad(outerFootprint, roadGroups, heightM) : [];
  let maxAllowedHeightM = worstBandCapHeightM(heightBands);

  if (outerFootprint && heightM > maxAllowedHeightM && floorToFloorM > 0) {
    const cappedFloors = Math.max(1, Math.floor(maxAllowedHeightM / floorToFloorM));
    if (cappedFloors < floors) {
      floors = cappedFloors;
      heightM = floors * floorToFloorM;
      heightBands = slopedHeightBandsMultiRoad(outerFootprint, roadGroups, heightM);
      maxAllowedHeightM = worstBandCapHeightM(heightBands);
    }
  }
  const totalFloorAreaSqm = floors * footprintAreaSqm;

  const massingBands: MassingBand[] = heightBands.map((b) => {
    if (!courtyardFormed || !innerHole) return b;
    const withHole = safeDifference(b.footprint, innerHole);
    return withHole ? { footprint: withHole, capHeightM: b.capHeightM } : b;
  });

  const classification = classifyBuilding(heightM, totalFloorAreaSqm, footprintAreaSqm);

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
  // Includes the courtyard's own area automatically: footprintAreaSqm is the
  // ring's net area (turf.area already subtracts the hole), so the margin
  // outside the outer footprint AND the court inside it both count.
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

  const courtyardNote = courtyardFormed
    ? `${courtyardAreaSqm.toFixed(0)} sqm open court carved from the middle (${courtyardRingDepthM}m ring depth) counts directly toward this.`
    : 'Plot too small/narrow for a meaningful court at this ring depth - falls back to a solid block, same footprint as Design A.';

  const checklist: ChecklistItem[] = [
    {
      label: `FAR: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm (parking ${(parkingFloors * footprintAreaSqm).toFixed(0)} + ${upperUseLabel} ${upperFloorAreaSqm.toFixed(0)})`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail:
        'FAR (floor area ratio) caps how much total floor space you can build relative to the plot size. The courtyard\'s own floor area is never counted - each floor\'s usable area is only the ring around it. (zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5)',
    },
    {
      label: `Open space: ${providedOpenSpaceSqm.toFixed(0)} / ${worstOsr.requiredOpenSpaceSqm.toFixed(0)} sqm required (worst of 3 checks, ${openSpacePercent})`,
      pass: providedOpenSpaceSqm >= worstOsr.requiredOpenSpaceSqm,
      detail: `A minimum share of the plot must be left as open space - 30% for residential, 10% for office, checked three ways with the strictest winning. ${courtyardNote} (zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6)`,
    },
    {
      label: `Height: ${heightM.toFixed(1)} / ${maxAllowedHeightM === Infinity ? '∞' : maxAllowedHeightM.toFixed(0)} m allowed, worst point of ${heightBands.length}-band sloped opposite-road envelope`,
      pass: heightM <= maxAllowedHeightM,
      detail: `The taller the building, the farther it must sit back from the road - checked against the block's outer massing (the courtyard void doesn't change how far out the building's edge sits). Floor-to-floor height here is set to ${floorToFloorM}m (you can edit this); the legal minimum is ${isResidential ? '2.60m' : '3.00m'}. (bma_bylaw_2544 ข้อ 49; mr55_2543 ข้อ 22)`,
    },
    {
      label: classification.isHighRiseOrXl
        ? `Fire-truck access: ${fireLanePass ? 'every edge clears' : 'at least one edge is under'} the 6m encircling lane once high-rise/XL`
        : 'Fire-truck access lane: not applicable (below high-rise/XL threshold)',
      pass: fireLanePass,
      detail:
        'Fire trucks need a clear path at least 6m wide running all the way around the OUTSIDE of the block. This is checked edge-by-edge on the actual shape, not just assumed from the setback numbers alone. (mr33_2535 ข้อ 3)',
    },
    isResidential
      ? {
          label: `Parking: ${providedParkingSpaces} spaces provided across ${parkingFloors} floors vs ${requiredSpaces} required for ~${estimatedUnits} estimated units`,
          pass: parkingPass,
          detail: `Residential buildings need 1 parking space per unit (for units 60 sqm or larger). Unit size (${unitAreaSqm} sqm) and space size (${parkingAreaPerSpaceSqm} sqm) are editable assumptions. (bma_bylaw_2544 ข้อ 83(3), 84(3))`,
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
          kind: 'notice',
          detail:
            'This is a filing requirement, not a pass/fail design limit. Large residential/condo projects (80+ units or 4,000+ sqm) must file an Environmental Impact Assessment with the government before construction. (MONRE Notification B.E. 2561)',
        }
      : {
          label: 'EIA trigger not modeled for office buildings',
          pass: true,
          kind: 'notice',
          detail:
            'The residential EIA threshold (80 units / 4,000 sqm) does not apply to office buildings. This tool could not confirm an office-specific threshold, so it\'s flagged here rather than guessed.',
        },
  ];

  return {
    plotAreaSqm,
    far,
    footprint,
    footprintAreaSqm,
    courtyardFormed,
    courtyardAreaSqm,
    floors,
    parkingFloors,
    upperFloorAreaSqm,
    heightM,
    totalFloorAreaSqm,
    classification,
    maxAllowedHeightM,
    heightBands,
    massingBands,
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
