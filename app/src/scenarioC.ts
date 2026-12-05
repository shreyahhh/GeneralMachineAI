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
import { polygonAreaSqm, insetPolygonVariable, shrinkToArea, floorsFromFloorAreaAtLeastOne } from './geometry/envelope';
import { slopedHeightBandsMultiRoad, worstBandCapHeightM, type HeightBand } from './geometry/slopedEnvelope';
import type { ChecklistItem, CourtyardShapeKind, ScenarioInput } from './scenario';
import { DEFAULT_SCENARIO_INPUT, buildRoadModel, sharedRuleChecklistItems } from './scenario';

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
  /** The actual courtyard hole used (user override or generated preset) -
   * exposed so the UI can load it into Terra Draw as its own editable
   * feature. Null whenever courtyardFormed is false. */
  courtyardPolygon: Feature<Polygon | MultiPolygon> | null;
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

/** A regular N-sided polygon centered at `center`, vertices at `radiusM`
 * from it - used for the ngon3-ngon6 courtyard presets. First vertex points
 * due north from center; the whole shape gets rotated to the building's
 * front bearing by the caller afterward, same as the rectangle preset. */
function regularPolygonAt(center: [number, number], radiusM: number, sides: number): Feature<Polygon> {
  const coords: [number, number][] = [];
  for (let i = 0; i < sides; i++) {
    const bearingDeg = (360 * i) / sides;
    const pt = turf.destination(turf.point(center), radiusM, bearingDeg, { units: 'meters' });
    coords.push(pt.geometry.coordinates as [number, number]);
  }
  coords.push(coords[0]);
  return turf.polygon([coords]);
}

/**
 * Generates the courtyard PRESET for a given shape kind, oriented to the
 * building's own front (the primary road-facing edge's bearing) rather than
 * a shape that just mirrors the outer footprint's own outline - a real
 * perimeter block's court is typically a simple geometric shape even on an
 * irregular site, not a scaled copy of the plot's silhouette.
 *
 * Every shape kind shares the same sizing method so `ringDepthM` means the
 * same thing regardless of which one is picked: rotate the footprint so the
 * front bearing lines up with north, take its axis-aligned bounding box in
 * that rotated frame (equivalent to an oriented bounding box in the real
 * frame), inset that box by `ringDepthM` on every side - for 'rectangle'
 * that inset box IS the court; for 'circle'/'ngonN' a circle/regular polygon
 * is inscribed inside it instead, using half its shorter side as the radius.
 * The result is then rotated back and intersected with the real footprint,
 * since an oriented shape's corners/edge can fall outside an
 * irregular/concave footprint even though its center doesn't.
 *
 * Returns null (fall back to no court) if any step degenerates or the
 * result is too small to be a meaningful court - a concave/narrow plot can
 * legitimately produce no sensible shape at this depth.
 */
function buildCourtyardPreset(
  outerFootprint: Feature<Polygon>,
  orientationBearingDeg: number,
  ringDepthM: number,
  shapeKind: CourtyardShapeKind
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

  let shapeInRotatedFrame: Feature<Polygon> | null = insetRect;
  if (shapeKind !== 'rectangle') {
    try {
      const [minX, minY, maxX, maxY] = turf.bbox(insetRect);
      const center: [number, number] = [(minX + maxX) / 2, (minY + maxY) / 2];
      const widthM = turf.distance(turf.point([minX, center[1]]), turf.point([maxX, center[1]]), { units: 'meters' });
      const heightM = turf.distance(turf.point([center[0], minY]), turf.point([center[0], maxY]), { units: 'meters' });
      const radiusM = Math.min(widthM, heightM) / 2;
      if (radiusM <= 0) return null;
      shapeInRotatedFrame =
        shapeKind === 'circle'
          ? (turf.circle(center, radiusM, { units: 'meters', steps: 48 }) as Feature<Polygon>)
          : regularPolygonAt(center, radiusM, shapeKind === 'ngon3' ? 3 : shapeKind === 'ngon4' ? 4 : shapeKind === 'ngon5' ? 5 : 6);
    } catch {
      return null;
    }
  }
  if (!shapeInRotatedFrame) return null;

  let rotatedBack: Feature<Polygon> | null;
  try {
    rotatedBack = turf.transformRotate(shapeInRotatedFrame, orientationBearingDeg, { pivot }) as Feature<Polygon>;
  } catch {
    return null;
  }
  if (!rotatedBack) return null;

  // Clip to the real (possibly irregular/concave) footprint - the rotated
  // shape's corners/edge aren't guaranteed to stay inside it.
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
  // edge's bearing, taken from the ORIGINAL plot, not the footprint (its
  // edge indices can differ in count/order from the plot's after insetting).
  // Falls back to 0 (true-north-aligned) if, unusually, no road edge is
  // selected at all - validateRoadSelection normally prevents that in the
  // UI, but this function should still produce something sane either way.
  const primaryEdgeIndex = input.roadFacingEdgeIndices[0];
  const orientationBearingDeg =
    primaryEdgeIndex !== undefined && primaryEdgeIndex >= 0 && primaryEdgeIndex < edgeCount
      ? turf.bearing(turf.point(ring[primaryEdgeIndex]), turf.point(ring[primaryEdgeIndex + 1]))
      : 0;

  // Carve the courtyard. Three ways to get its shape, tried in order:
  // 1. The user's own dragged/edited shape (courtyardOverride), if present
  //    and not self-intersecting - clipped to the footprint since a hand-
  //    edited shape isn't guaranteed to stay fully inside it.
  // 2. Otherwise, generate a preset (rectangle/circle/ngonN) oriented to the
  //    building's front, sized by the editable courtyardRingDepthM.
  // Either way, degrades to "no court" (solid outer footprint) if the result
  // degenerates or is too small to be meaningful - never a crash, never a
  // forced degenerate court.
  let courtyardFormed = false;
  let courtyardAreaSqm = 0;
  let innerHole: Feature<Polygon | MultiPolygon> | null = null;
  let footprint: Feature<Polygon | MultiPolygon> | null = outerFootprint;
  if (outerFootprint) {
    let candidateCourt: Feature<Polygon | MultiPolygon> | null = null;

    const override = input.courtyardOverride;
    if (override) {
      let overrideSelfIntersects = true;
      try {
        overrideSelfIntersects = turf.kinks(override).features.length > 0;
      } catch {
        overrideSelfIntersects = true;
      }
      if (!overrideSelfIntersects) {
        candidateCourt = safeIntersect(outerFootprint, override);
      }
    }

    if (!candidateCourt) {
      const shapeKind = input.courtyardShapeKind ?? 'rectangle';
      candidateCourt = buildCourtyardPreset(outerFootprint, orientationBearingDeg, courtyardRingDepthM, shapeKind);
    }

    if (candidateCourt && polygonAreaSqm(candidateCourt) >= MIN_MEANINGFUL_COURTYARD_SQM) {
      const carved = safeDifference(outerFootprint, candidateCourt);
      if (carved) {
        footprint = carved;
        innerHole = candidateCourt;
        courtyardFormed = true;
        courtyardAreaSqm = polygonAreaSqm(candidateCourt);
      }
    }
  }
  let footprintAreaSqm = footprint ? polygonAreaSqm(footprint) : 0;

  let floors = floorsFromFloorAreaAtLeastOne(far.effectiveMaxFloorAreaSqm, footprintAreaSqm);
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
      label: `How much can you build (total floor space)?: ${totalFloorAreaSqm.toFixed(0)} / ${far.effectiveMaxFloorAreaSqm.toFixed(0)} sqm used`,
      pass: totalFloorAreaSqm <= far.effectiveMaxFloorAreaSqm,
      detail: `The law caps your total floor space at a multiple of your plot size. Of the ${totalFloorAreaSqm.toFixed(0)} sqm used here, ${(parkingFloors * footprintAreaSqm).toFixed(0)} sqm is parking and ${upperFloorAreaSqm.toFixed(0)} sqm is ${upperUseLabel} space - the courtyard's own open area is never counted as floor space, and parking doesn't count against your limit either. (zoning_plan_2556 ข้อ 15(1); mr33_2535 ข้อ 2, 5)`,
    },
    {
      label: `How much open space must you leave?: ${providedOpenSpaceSqm.toFixed(0)} / ${worstOsr.requiredOpenSpaceSqm.toFixed(0)} sqm required`,
      pass: providedOpenSpaceSqm >= worstOsr.requiredOpenSpaceSqm,
      detail: `A minimum share of the plot must be left unbuilt - ${openSpacePercent}, checked three ways with the strictest one used here. ${courtyardNote} (zoning_plan_2556 ข้อ 15(2); bma_bylaw_2544 ข้อ 52; mr33_2535 ข้อ 6)`,
    },
    {
      label: `How tall can you build?: ${heightM.toFixed(1)} / ${maxAllowedHeightM === Infinity ? '∞' : maxAllowedHeightM.toFixed(0)} m allowed`,
      pass: heightM <= maxAllowedHeightM,
      detail: `The closer to the road you build, the shorter it must be - checked against the block's outer edge (the courtyard void in the middle doesn't change how far out that edge sits). Each floor here is ${floorToFloorM}m tall (you can edit this); the legal minimum is ${isResidential ? '2.60m' : '3.00m'}. (bma_bylaw_2544 ข้อ 49; mr55_2543 ข้อ 22)`,
    },
    {
      label: classification.isHighRiseOrXl
        ? `Can a fire truck drive all the way around the building?: ${fireLanePass ? 'Yes, there is a clear 6m path on every side' : 'No - at least one side is too narrow'}`
        : 'Does the building need a fire-truck access lane?: No - it isn\'t tall or large enough to require one',
      pass: fireLanePass,
      detail:
        'Once a building is tall or large enough, fire trucks need a clear path at least 6m wide running all the way around the OUTSIDE of the block - checked side by side on the actual shape, not assumed from the setback numbers alone. (mr33_2535 ข้อ 3)',
    },
    isResidential
      ? {
          label: `Do you have enough parking?: ${providedParkingSpaces} spaces available (you need ${requiredSpaces} for ~${estimatedUnits} homes)`,
          pass: parkingPass,
          detail: `Housing needs 1 parking space per home (for homes 60 sqm or larger). The size of a home (${unitAreaSqm} sqm) and of a parking space (${parkingAreaPerSpaceSqm} sqm) are both editable estimates. (bma_bylaw_2544 ข้อ 83(3), 84(3))`,
        }
      : {
          label: `Do you have enough parking?: ${providedParkingSpaces} spaces available (you need ${requiredSpaces} for this much office space)`,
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
            'This is a paperwork requirement, not a design limit. Large housing projects (80+ homes or 4,000+ sqm) must file an Environmental Impact Assessment with the government before construction starts. (MONRE Notification B.E. 2561)',
        }
      : {
          label: 'Do you need government environmental approval?: Unknown - no confirmed rule found for office buildings',
          pass: true,
          kind: 'notice',
          detail:
            'The housing-project threshold (80 homes / 4,000 sqm) doesn\'t apply to office buildings, and no office-specific rule could be confirmed. Flagged here rather than guessed.',
        },
    ...sharedRuleChecklistItems(far, setbacksByEdge, classification, floorToFloorM, isResidential),
  ];

  return {
    plotAreaSqm,
    far,
    footprint,
    footprintAreaSqm,
    courtyardFormed,
    courtyardAreaSqm,
    courtyardPolygon: innerHole,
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
