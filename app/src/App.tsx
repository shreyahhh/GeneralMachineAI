import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode } from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import * as turf from '@turf/turf';
import type { Feature, Polygon, MultiPolygon } from 'geojson';
import { SITE, MIN_ROOM_HEIGHT, FAR_BONUS, FAR_BONUS_CAP_PERCENT } from './rules/constants';

// Source documents we have a confirmed public URL for (docs/rules.json meta.primary_sources).
// Only add an entry here once you have a real, checked URL - no placeholders.
const SOURCE_URLS: Record<string, string> = {
  zoning_plan_2556: 'https://download.asa.or.th/03media/04law/cpa/mr56-bma.pdf',
};

// Turns any "zoning_plan_2556"-style document id inside a citation string into a link
// to its source PDF, leaving everything else (clause numbers, other doc ids) as plain text.
function linkifyCitation(text: string): ReactNode[] {
  const ids = Object.keys(SOURCE_URLS);
  if (ids.length === 0) return [text];
  const pattern = new RegExp(`(${ids.join('|')})`, 'g');
  return text.split(pattern).map((part, i) =>
    SOURCE_URLS[part] ? (
      <a key={i} href={SOURCE_URLS[part]} target="_blank" rel="noopener noreferrer">
        {part}
      </a>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}
import {
  THROUGH_LOT_PLOT,
  MAIN_ROAD_FACING_EDGE_INDICES,
  SOI_FACING_EDGE_INDICES,
} from './data/throughLotPlot';
import {
  evaluateScenario,
  DEFAULT_ASSUMPTIONS,
  type ScenarioResult,
  type ChecklistItem,
  type BuildingType,
  type ScenarioAssumptions,
  type CourtyardShapeKind,
} from './scenario';
import type { FarBonusInputs } from './rules/engine';
import { evaluatePodiumTowerScenario, type PodiumTowerResult } from './scenarioB';
import { evaluateCourtyardScenario, type CourtyardResult } from './scenarioC';
import { setEdgeLengthM } from './geometry/envelope';
import { validatePlot, validateRoadSelection, validateCourtyardShape } from './geometry/validation';
import './App.css';

const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

// The angled 3D view looks good for reviewing a massing, but at this pitch
// the extrusion can fully hide a road edge directly behind it from the
// camera. Top view flattens the camera so every edge is visible at once,
// for picking/checking roads.
const CAMERA_3D = { pitch: 55, bearing: -20 };
const CAMERA_TOP = { pitch: 0, bearing: 0 };

// Terra Draw rejects addFeatures() calls with coordinates more precise than
// this ("Feature has coordinates with excessive precision") - geodesic-
// math-derived plots (e.g. THROUGH_LOT_PLOT, built with turf's
// translate/distance helpers) routinely have 14+ decimal places, far beyond
// what a real GPS/map-click coordinate would ever have. Must match the
// adapter's own `coordinatePrecision` below.
const TERRA_DRAW_COORDINATE_PRECISION = 9;

// Vite bundles maplibre-gl's worker module inline by default, which breaks the
// `new Worker(...)` construction at runtime in production builds. Serving the
// worker file as a static asset and pointing MapLibre at it directly fixes it.
maplibregl.setWorkerUrl(`${import.meta.env.BASE_URL}maplibre-gl-worker.mjs`);

type Design = 'A' | 'B' | 'C';

interface MassingFeature {
  geometry: Feature<Polygon | MultiPolygon>;
  baseM: number;
  heightM: number;
}

/**
 * Renders each design's sloped-opposite-road height bands (scenario.ts /
 * scenarioB.ts) as adjacent extrusions rather than one flat-topped box. When
 * the design clears the cap everywhere (the common case on this wide-road
 * site), every band's capHeightM >= the proposed height, so this collapses
 * back to a visually flat volume - the stepping only becomes visible once a
 * narrower road (or taller design) actually makes ข้อ 49 bind somewhere,
 * which is exactly when a viewer needs to see it.
 */
function massingFeaturesFor(
  design: Design,
  a: ScenarioResult,
  b: PodiumTowerResult,
  c: CourtyardResult
): MassingFeature[] {
  const capped = (proposedM: number, capM: number) => (capM === Infinity ? proposedM : Math.min(proposedM, capM));
  if (design === 'A') {
    return a.heightBands.map((band) => ({
      geometry: band.footprint,
      baseM: 0,
      heightM: capped(a.heightM, band.capHeightM),
    }));
  }
  if (design === 'C') {
    return c.massingBands.map((band) => ({
      geometry: band.footprint,
      baseM: 0,
      heightM: capped(c.heightM, band.capHeightM),
    }));
  }
  const features: MassingFeature[] = [];
  for (const band of b.podiumHeightBands) {
    features.push({ geometry: band.footprint, baseM: 0, heightM: capped(b.podiumHeightM, band.capHeightM) });
  }
  for (const band of b.towerHeightBands) {
    features.push({
      geometry: band.footprint,
      baseM: b.podiumHeightM,
      heightM: capped(b.totalHeightM, band.capHeightM),
    });
  }
  return features;
}

/** The outermost at-grade footprint for the current design - what a plan-view (top-down) silhouette looks like. */
function groundFootprintFor(
  design: Design,
  a: ScenarioResult,
  b: PodiumTowerResult,
  c: CourtyardResult
): Feature<Polygon> | Feature<Polygon | MultiPolygon> | null {
  if (design === 'A') return a.footprint;
  if (design === 'C') return c.footprint;
  return b.podiumFootprint;
}

function statsFor(design: Design, a: ScenarioResult, b: PodiumTowerResult, c: CourtyardResult) {
  if (design === 'A') {
    return [
      { label: 'Footprint', value: `${a.footprintAreaSqm.toFixed(0)} sqm` },
      { label: 'Floors', value: `${a.floors} (${a.parkingFloors} parking)` },
      { label: 'Height', value: `${a.heightM.toFixed(1)} m` },
      { label: 'Units', value: a.parking.estimatedUnits !== null ? `~${a.parking.estimatedUnits}` : '-' },
    ];
  }
  if (design === 'C') {
    return [
      {
        label: 'Footprint',
        value: `${c.footprintAreaSqm.toFixed(0)} sqm${c.courtyardFormed ? ` (court: ${c.courtyardAreaSqm.toFixed(0)})` : ' (no court)'}`,
      },
      { label: 'Floors', value: `${c.floors} (${c.parkingFloors} parking)` },
      { label: 'Height', value: `${c.heightM.toFixed(1)} m` },
      { label: 'Units', value: c.parking.estimatedUnits !== null ? `~${c.parking.estimatedUnits}` : '-' },
    ];
  }
  return [
    { label: 'Podium footprint', value: `${b.podiumFootprintAreaSqm.toFixed(0)} sqm (${b.podiumFloors} fl)` },
    { label: 'Tower footprint', value: `${b.towerFootprintAreaSqm.toFixed(0)} sqm (${b.towerFloors} fl)` },
    { label: 'Total height', value: `${b.totalHeightM.toFixed(1)} m` },
    { label: 'Units', value: b.parking.estimatedUnits !== null ? `~${b.parking.estimatedUnits}` : '-' },
  ];
}

function checklistFor(design: Design, a: ScenarioResult, b: PodiumTowerResult, c: CourtyardResult): ChecklistItem[] {
  if (design === 'A') return a.checklist;
  if (design === 'C') return c.checklist;
  return b.checklist;
}

function estimatedUnitsFor(design: Design, a: ScenarioResult, b: PodiumTowerResult, c: CourtyardResult): number | null {
  if (design === 'A') return a.parking.estimatedUnits;
  if (design === 'C') return c.parking.estimatedUnits;
  return b.parking.estimatedUnits;
}

/** One row per design for the side-by-side comparison table - floor area,
 * floors, height, units, open space, and a pass/fail count, so a user can
 * scan all three designs at once instead of only ever seeing one at a time. */
function comparisonRowsFor(a: ScenarioResult, b: PodiumTowerResult, c: CourtyardResult) {
  const passCount = (items: ChecklistItem[]) => {
    const checks = items.filter((i) => i.kind !== 'notice');
    return `${checks.filter((i) => i.pass).length}/${checks.length}`;
  };
  return [
    {
      design: 'A' as Design,
      name: 'Full-footprint tower',
      floorAreaSqm: a.totalFloorAreaSqm,
      floors: a.floors,
      heightM: a.heightM,
      units: a.parking.estimatedUnits,
      openSpaceSqm: a.openSpace.providedSqm,
      passCount: passCount(a.checklist),
    },
    {
      design: 'B' as Design,
      name: 'Podium + recessed tower',
      floorAreaSqm: b.totalFloorAreaSqm,
      floors: b.podiumFloors + b.towerFloors,
      heightM: b.totalHeightM,
      units: b.parking.estimatedUnits,
      openSpaceSqm: b.openSpace.providedAtGradeSqm,
      passCount: passCount(b.checklist),
    },
    {
      design: 'C' as Design,
      name: 'Courtyard / L-block',
      floorAreaSqm: c.totalFloorAreaSqm,
      floors: c.floors,
      heightM: c.heightM,
      units: c.parking.estimatedUnits,
      openSpaceSqm: c.openSpace.providedSqm,
      passCount: passCount(c.checklist),
    },
  ];
}

/** A short always-visible line with an optional expandable "why?" for anyone who wants the full detail - keeps the panel scannable for a first-time visitor without losing the detail for a curious/technical one. */
function Aside({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="note-details">
      <summary>{summary}</summary>
      <p className="note" style={{ marginTop: 4 }}>
        {children}
      </p>
    </details>
  );
}

type IconName = 'plot' | 'roads' | 'building' | 'tune' | 'layers' | 'checklist' | 'bonus';

/** Small single-color line icons for section headers, in the spirit of Google
 * Maps' own panel (a plain wall of bold-caps text labels was part of what
 * read as crowded/templated) - simple shapes only, deliberately avoiding
 * complex hand-copied icon paths that are easy to get subtly wrong. */
function Icon({ name }: { name: IconName }) {
  const common = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor' } as const;
  switch (name) {
    case 'plot':
      return (
        <svg {...common} strokeWidth={1.8}>
          <path d="M12 21s7-7.2 7-12a7 7 0 1 0-14 0c0 4.8 7 12 7 12z" strokeLinejoin="round" />
          <circle cx="12" cy="9" r="2.5" />
        </svg>
      );
    case 'roads':
      return (
        <svg {...common} strokeWidth={1.8}>
          <path d="M9 3 4.5 21h4l1-6h5l1 6h4L15 3H9z" strokeLinejoin="round" />
          <line x1="12" y1="7" x2="12" y2="15" strokeDasharray="2 2" />
        </svg>
      );
    case 'building':
      return (
        <svg {...common} strokeWidth={1.8}>
          <rect x="5" y="3" width="14" height="18" rx="1" />
          <line x1="8" y1="7" x2="10" y2="7" />
          <line x1="14" y1="7" x2="16" y2="7" />
          <line x1="8" y1="11" x2="10" y2="11" />
          <line x1="14" y1="11" x2="16" y2="11" />
          <line x1="8" y1="15" x2="10" y2="15" />
          <line x1="14" y1="15" x2="16" y2="15" />
          <line x1="10" y1="21" x2="10" y2="18" />
          <line x1="14" y1="21" x2="14" y2="18" />
        </svg>
      );
    case 'tune':
      return (
        <svg {...common} strokeWidth={1.8}>
          <line x1="4" y1="7" x2="20" y2="7" />
          <circle cx="15" cy="7" r="2" fill="#fff" />
          <line x1="4" y1="14" x2="20" y2="14" />
          <circle cx="9" cy="14" r="2" fill="#fff" />
          <line x1="4" y1="20" x2="20" y2="20" />
          <circle cx="17" cy="20" r="2" fill="#fff" />
        </svg>
      );
    case 'layers':
      return (
        <svg {...common} strokeWidth={1.8} strokeLinejoin="round">
          <path d="M12 3 3 8l9 5 9-5-9-5z" />
          <path d="M3 13l9 5 9-5" />
        </svg>
      );
    case 'checklist':
      return (
        <svg {...common} strokeWidth={1.8}>
          <rect x="4" y="3" width="16" height="18" rx="1.5" />
          <path d="M8 9.5l1.6 1.6L13 7.5" strokeLinecap="round" strokeLinejoin="round" />
          <line x1="8" y1="15" x2="16" y2="15" strokeLinecap="round" />
        </svg>
      );
    case 'bonus':
      return (
        <svg {...common} strokeWidth={1.8}>
          <circle cx="12" cy="12" r="9" />
          <line x1="12" y1="8" x2="12" y2="16" strokeLinecap="round" />
          <line x1="8" y1="12" x2="16" y2="12" strokeLinecap="round" />
        </svg>
      );
  }
}

function SectionHeading({ icon, children }: { icon: IconName; children: ReactNode }) {
  return (
    <h2>
      <Icon name={icon} />
      <span>{children}</span>
    </h2>
  );
}

// Sane real-world bounds for the four editable design assumptions - guards
// against driving the design into degenerate territory (a 0-floor building,
// an oscillating parking count) that a realistic project would never
// consider in the first place. The underlying calculation is robust to any
// value regardless (see rules/engine.ts's solveParkingFloors and scenario.ts's
// floor-count floor of 1), so this is a UX guardrail, not a correctness fix.
type NumericAssumptionKey = Exclude<keyof ScenarioAssumptions, 'farBonus'>;

const ASSUMPTION_BOUNDS: Record<NumericAssumptionKey, { min: number; max: number }> = {
  unitAreaSqm: { min: 15, max: 500 },
  floorToFloorM: { min: 2, max: 6 },
  parkingAreaPerSpaceSqm: { min: 10, max: 100 },
  netToGrossFactor: { min: 0.3, max: 1 },
  // Below ~4m a "court" reads as a light well, not a usable open space; above
  // ~30m there's rarely enough footprint left on a normal plot for a court to
  // form at all (scenarioC.ts's own MIN_MEANINGFUL_COURTYARD_SQM check
  // handles that case gracefully either way, this is just a sane UI range).
  courtyardRingDepthM: { min: 4, max: 30 },
};

/** Edges of a (closed) polygon ring, each with its endpoints and length in meters. */
function plotEdges(plot: Feature<Polygon>): { index: number; lengthM: number }[] {
  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  return Array.from({ length: edgeCount }, (_, i) => ({
    index: i,
    lengthM: turf.distance(turf.point(ring[i]), turf.point(ring[i + 1]), { units: 'kilometers' }) * 1000,
  }));
}

function roadEdgeFeatures(plot: Feature<Polygon>, mainIndices: number[], secondaryIndices: number[]) {
  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  const main = mainIndices
    .filter((i) => i >= 0 && i < edgeCount)
    .map((i) => turf.lineString([ring[i], ring[i + 1]], { group: 'main' }));
  const secondary = secondaryIndices
    .filter((i) => i >= 0 && i < edgeCount)
    .map((i) => turf.lineString([ring[i], ring[i + 1]], { group: 'secondary' }));
  return [...main, ...secondary];
}

/**
 * A numbered label point at each edge's midpoint, color-coded the same as
 * roadEdgeFeatures (red=main, orange=secondary, white=unassigned/neighbor) -
 * drawn directly on the map so "Edge 3" in the side list can be matched to
 * the physical edge on screen without guessing, which the side list alone
 * can't do.
 */
function edgeLabelFeatures(plot: Feature<Polygon>, mainIndices: number[], secondaryIndices: number[]) {
  const ring = plot.geometry.coordinates[0];
  const edgeCount = ring.length - 1;
  return Array.from({ length: edgeCount }, (_, i) => {
    const group = mainIndices.includes(i) ? 'main' : secondaryIndices.includes(i) ? 'secondary' : 'neighbor';
    const mid = turf.midpoint(turf.point(ring[i]), turf.point(ring[i + 1]));
    mid.properties = { label: String(i + 1), group };
    return mid;
  });
}

/**
 * Loads a plot into Terra Draw's own store as a selected, editable feature -
 * without this, a polygon only becomes draggable/editable once the user
 * explicitly draws one from scratch via the polygon tool. The default site
 * was never added this way, so it could never be dragged or have its
 * vertices moved - only a freshly hand-drawn plot could. Used both on initial
 * mount and after "Reset to default", so the default site is always
 * draggable, not just a user-drawn replacement for it.
 */
function loadPlotIntoDraw(draw: TerraDraw, plot: Feature<Polygon>): string | number | null {
  // Round to the adapter's own coordinatePrecision - a geodesic-math-derived
  // plot can carry 14+ decimal places, which addFeatures rejects outright
  // ("Feature has coordinates with excessive precision").
  const round = (n: number) => Number(n.toFixed(TERRA_DRAW_COORDINATE_PRECISION));
  const roundedRing = plot.geometry.coordinates[0].map(([lng, lat]) => [round(lng), round(lat)]);
  const results = draw.addFeatures([
    {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: [roundedRing] },
      properties: { mode: 'polygon' },
    } as any,
  ]);
  if (!results[0]?.valid) return null;
  const snapshot = draw.getSnapshot();
  const added = snapshot[snapshot.length - 1];
  if (!added || added.id === undefined) return null;
  draw.selectFeature(added.id);
  return added.id;
}

/**
 * Terra Draw's own `select` mode fires a 'change' (and sometimes 'finish')
 * event for purely internal bookkeeping - e.g. re-selecting an already-loaded
 * feature to add its drag handles - with no actual coordinate change at all.
 * Treating every such event as "the user edited this shape" was flagging the
 * plot as user-edited (switching "Draw your own plot" to "Redraw plot", the
 * footer to "Custom/edited plot", etc.) just from entering courtyard-edit
 * mode, with no drag ever touching the plot. Comparing rounded coordinates
 * (same precision Terra Draw itself stores) tells a real edit apart from a
 * same-shape reselect.
 */
function polygonCoordsEqual(a: Feature<Polygon>, b: Feature<Polygon>): boolean {
  const round = (n: number) => Number(n.toFixed(TERRA_DRAW_COORDINATE_PRECISION));
  const ringOf = (f: Feature<Polygon>) => f.geometry.coordinates[0].map(([lng, lat]) => [round(lng), round(lat)]);
  return JSON.stringify(ringOf(a)) === JSON.stringify(ringOf(b));
}

function App() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const drawRef = useRef<TerraDraw | null>(null);
  const controlsStackRef = useRef<HTMLDivElement | null>(null);
  const drawnFeatureIdRef = useRef<string | number | null>(null);
  const courtyardFeatureIdRef = useRef<string | number | null>(null);
  const baseStyleLayerIdsRef = useRef<string[]>([]);

  // Set once the map's 'load' event fires and every source/layer below has
  // been added - the sync effect depends on this so it re-runs and actually
  // populates the map the instant sources exist, instead of only ever
  // running once synchronously at mount (before 'load'), when every
  // map.getSource(...) call below still returns undefined and does nothing.
  const [isMapLoaded, setIsMapLoaded] = useState(false);

  const [design, setDesign] = useState<Design>('A');
  const [plot, setPlot] = useState<Feature<Polygon>>(THROUGH_LOT_PLOT);
  const [isUserPlot, setIsUserPlot] = useState(false);
  const [roadFacingEdgeIndices, setRoadFacingEdgeIndices] = useState<number[]>(MAIN_ROAD_FACING_EDGE_INDICES);
  const [roadRowWidthM, setRoadRowWidthM] = useState<number>(SITE.roadRowWidthM);
  // Optional second road (e.g. a through lot running from a main road to a
  // soi behind it) - [] means no edges are marked as the secondary road.
  const [secondaryRoadFacingEdgeIndices, setSecondaryRoadFacingEdgeIndices] =
    useState<number[]>(SOI_FACING_EDGE_INDICES);
  const [secondaryRoadRowWidthM, setSecondaryRoadRowWidthM] = useState<number>(SITE.soiRowWidthM);
  const [buildingType, setBuildingType] = useState<BuildingType>('residential');
  const [isDrawing, setIsDrawing] = useState(false);
  // The default angled 3D view looks good but can completely hide a road
  // edge behind the extruded massing. Top view flattens the camera so every
  // edge is visible at once for picking/checking roads; switching back
  // restores the normal 3D angle.
  const [isTopView, setIsTopView] = useState(false);
  const [basemap, setBasemap] = useState<'map' | 'satellite'>('map');
  // Which checklist rows have their detail text expanded - collapsed by
  // default so the right panel reads as a scannable list of 10 short
  // questions, not a wall of legal text. Keyed by position: the 10 checks
  // are always built in the same fixed order, so the index stays meaningful
  // even as the numbers inside each label change with the design/inputs.
  const [expandedChecklistIndices, setExpandedChecklistIndices] = useState<Set<number>>(new Set());
  const toggleChecklistItem = (i: number) => {
    setExpandedChecklistIndices((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  };
  const [assumptions, setAssumptions] = useState<ScenarioAssumptions>(DEFAULT_ASSUMPTIONS);
  // Set when a drawn/edited plot fails validation (self-intersecting, too few
  // vertices, area out of range) - the last valid `plot` is kept and this
  // reason is shown inline, rather than letting a bad shape reach the
  // geometry engine or silently reverting with no explanation.
  const [plotValidationError, setPlotValidationError] = useState<string | null>(null);

  // Design C only - which preset the courtyard is generated from, a
  // user-edited override (null = use the generated preset), and whether the
  // current courtyard is the user's own edit (mirrors isUserPlot). Editing
  // the courtyard reuses the same Terra Draw instance as the plot, one at a
  // time (never both simultaneously draggable) - isEditingCourtyard tracks
  // which one Terra Draw's store currently holds.
  const [courtyardShapeKind, setCourtyardShapeKind] = useState<CourtyardShapeKind>('rectangle');
  const [courtyardOverride, setCourtyardOverride] = useState<Feature<Polygon> | null>(null);
  const [isUserCourtyard, setIsUserCourtyard] = useState(false);
  const [isEditingCourtyard, setIsEditingCourtyard] = useState(false);
  // The 'change' handler below is registered once at mount, so it can't see
  // later `isEditingCourtyard` state directly - this ref mirrors it so the
  // handler always reads the current value instead of a stale closure.
  const isEditingCourtyardRef = useRef(false);
  useEffect(() => {
    isEditingCourtyardRef.current = isEditingCourtyard;
  }, [isEditingCourtyard]);

  // Same staleness problem as isEditingCourtyardRef above, for a different
  // reason: lets the 'change' handler tell a real plot edit apart from Terra
  // Draw's own spurious same-shape reselect events (see polygonCoordsEqual).
  const plotRef = useRef(plot);
  useEffect(() => {
    plotRef.current = plot;
  }, [plot]);

  // Shared guard for any "must be a positive number" field (road width, edge
  // length, every assumption) - ignores an empty/non-finite/zero-or-negative
  // value and keeps whatever was there before, rather than letting 0 or NaN
  // reach the scenario engine (0 road width, 0 floor-to-floor and the like
  // can produce nonsense or divide-by-zero results several layers down).
  const parsePositiveOrKeep = (rawValue: string, previous: number): number => {
    if (rawValue === '') return previous;
    const value = Number(rawValue);
    if (!Number.isFinite(value) || value <= 0) return previous;
    return value;
  };

  const updateAssumption = <K extends NumericAssumptionKey>(key: K, rawValue: string) => {
    // Ignore a momentarily-empty field (e.g. select-all-and-retype) rather
    // than committing Number('') === 0, which would briefly reset the whole
    // design to a degenerate 0-floor/0-unit state on every keystroke.
    if (rawValue === '') return;
    const value = Number(rawValue);
    if (!Number.isFinite(value) || value <= 0) return;
    setAssumptions((prev) => ({ ...prev, [key]: value }));
  };

  // Snaps an out-of-range assumption back to a sane bound once the user
  // leaves the field, rather than while they're still typing (which would
  // make it impossible to type a multi-digit number past the bound).
  const clampAssumptionOnBlur = <K extends NumericAssumptionKey>(key: K) => () => {
    setAssumptions((prev) => {
      const { min, max } = ASSUMPTION_BOUNDS[key];
      const clamped = Math.min(max, Math.max(min, prev[key]));
      return clamped === prev[key] ? prev : { ...prev, [key]: clamped };
    });
  };

  // Pressing Enter is how a user "submits" a number field - it does NOT fire
  // onBlur on its own, so without this an out-of-bounds value typed and left
  // with Enter (rather than clicked away from) stays live and actionable
  // indefinitely, silently clamping only whenever some unrelated control
  // happens to steal focus. Blurring the field routes Enter through the same
  // onBlur clamp every other way of leaving the field already uses.
  const blurOnEnter = (ev: KeyboardEvent<HTMLInputElement>) => {
    if (ev.key === 'Enter') (ev.target as HTMLInputElement).blur();
  };

  // Merges a patch into one FAR-bonus category (e.g. toggling it on/off, or
  // editing its magnitude input) without disturbing the other categories -
  // every category defaults to disabled/undefined, so a design with no
  // bonus input touched at all is byte-for-byte the same `farBonus:
  // undefined` every pre-existing call site already relied on.
  const updateFarBonus = <K extends keyof FarBonusInputs>(key: K, patch: Partial<NonNullable<FarBonusInputs[K]>>) => {
    setAssumptions((prev) => ({
      ...prev,
      farBonus: { ...prev.farBonus, [key]: { ...prev.farBonus?.[key], ...patch } },
    }));
  };

  const edges = useMemo(() => plotEdges(plot), [plot]);
  // Tracks the current plot's edge count so the Terra Draw 'change' handler
  // (registered once at mount) can detect a topology change - e.g. the user
  // dragging a midpoint to insert a new vertex, or deleting one - without a
  // stale closure over `plot`. A topology change invalidates the existing
  // road-facing edge selection (indices now mean different edges), so it's
  // reset rather than silently left pointing at the wrong side of the plot.
  const edgeCountRef = useRef(edges.length);
  useEffect(() => {
    edgeCountRef.current = edges.length;
  }, [edges.length]);

  const scenarioInput = useMemo(
    () => ({
      plot,
      roadFacingEdgeIndices,
      roadRowWidthM,
      secondaryRoadFacingEdgeIndices,
      secondaryRoadRowWidthM,
      buildingType,
      assumptions,
      courtyardShapeKind,
      courtyardOverride: courtyardOverride ?? undefined,
    }),
    [
      plot,
      roadFacingEdgeIndices,
      roadRowWidthM,
      secondaryRoadFacingEdgeIndices,
      secondaryRoadRowWidthM,
      buildingType,
      assumptions,
      courtyardShapeKind,
      courtyardOverride,
    ]
  );
  const scenarioA = useMemo(() => evaluateScenario(scenarioInput), [scenarioInput]);
  const scenarioB = useMemo(() => evaluatePodiumTowerScenario(scenarioInput), [scenarioInput]);
  const scenarioC = useMemo(() => evaluateCourtyardScenario(scenarioInput), [scenarioInput]);

  // Map + Terra Draw setup - runs once.
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: OPENFREEMAP_STYLE,
      center: [SITE.lon, SITE.lat],
      zoom: 17,
      pitch: CAMERA_3D.pitch,
      bearing: CAMERA_3D.bearing,
      // The default attribution control shares the same bottom-right corner
      // container as the zoom control, so pushing that corner up (to group
      // the zoom control with our custom controls stack, below) would also
      // drag the attribution text up into the middle of the stack. Placing
      // it bottom-left instead keeps it out of the way entirely.
      attributionControl: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');

    // Bottom-right, matching Google Maps' own zoom control placement.
    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');

    map.on('load', () => {
      // Captured before anything else is added, so this is exactly the
      // vector basemap's own layers (roads, buildings, labels, water, land
      // use...) - toggling these off and the satellite layer on swaps the
      // basemap without the destructive map.setStyle() reload that would
      // otherwise wipe every custom source/layer added below and force
      // re-adding all of them from scratch.
      baseStyleLayerIdsRef.current = map.getStyle().layers.map((l) => l.id);

      // A free (no API key), Google-Maps-style "Satellite" basemap option -
      // inserted at the very bottom of the stack, below the vector basemap,
      // so it's invisible until that basemap's own layers are hidden.
      map.addSource('satellite', {
        type: 'raster',
        tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
        tileSize: 256,
        attribution: 'Esri, Maxar, Earthstar Geographics',
      });
      map.addLayer(
        { id: 'satellite-layer', type: 'raster', source: 'satellite', layout: { visibility: 'none' } },
        baseStyleLayerIdsRef.current[0]
      );

      map.addSource('plot', { type: 'geojson', data: THROUGH_LOT_PLOT });
      map.addLayer({
        id: 'plot-outline',
        type: 'line',
        source: 'plot',
        paint: { 'line-color': '#ffcc00', 'line-width': 2 },
      });
      map.addLayer({
        id: 'plot-fill',
        type: 'fill',
        source: 'plot',
        paint: { 'fill-color': '#ffcc00', 'fill-opacity': 0.08 },
      });

      map.addSource('road-edges', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'road-edges-line',
        type: 'line',
        source: 'road-edges',
        // main road in red, secondary road (e.g. a through lot's soi) in orange
        paint: {
          'line-color': ['case', ['==', ['get', 'group'], 'secondary'], '#f6ad55', '#ff4d4d'],
          'line-width': 5,
        },
      });

      // A flat, ground-level outline of the buildable footprint, independent
      // of the (tall, pitched-camera-displaced) extrusion above it. A tall
      // extrusion's roof can appear visually offset from its own ground
      // footprint purely from 3D perspective at a steep camera pitch - this
      // gives an unambiguous ground-truth reference that always sits exactly
      // under the extrusion's base, confirming the footprint itself is
      // correctly positioned inside the drawn plot regardless of viewing angle.
      map.addSource('footprint-outline', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'footprint-outline-line',
        type: 'line',
        source: 'footprint-outline',
        paint: { 'line-color': '#4fd1c5', 'line-width': 2, 'line-dasharray': [2, 1] },
      });

      map.addSource('envelope', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'envelope-extrusion',
        type: 'fill-extrusion',
        source: 'envelope',
        paint: {
          'fill-extrusion-color': '#2b6cb0',
          'fill-extrusion-height': ['get', 'topM'],
          'fill-extrusion-base': ['get', 'baseM'],
          // Opaque - a translucent extrusion shows whatever map content is
          // behind it, which changes with zoom/pan, making the same massing
          // read as a different shade for no design-related reason.
          'fill-extrusion-opacity': 1,
        },
      });

      // Numbered edge labels, colored to match road-edges-line, so "Edge 3" in
      // the side panel can be matched to the actual edge on screen. Added
      // last so it's a symbol layer rendered above the extrusion - MapLibre
      // draws symbols without depth-testing against fill-extrusion geometry,
      // so (unlike the ground-level road-edges-line underneath a tall
      // massing) these stay visible from the angled 3D view too, not just top view.
      map.addSource('edge-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
      map.addLayer({
        id: 'edge-labels-circle',
        type: 'circle',
        source: 'edge-labels',
        paint: {
          'circle-radius': 9,
          'circle-color': [
            'match',
            ['get', 'group'],
            'main',
            '#ff4d4d',
            'secondary',
            '#f6ad55',
            '#2d3748',
          ],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      });
      map.addLayer({
        id: 'edge-labels-text',
        type: 'symbol',
        source: 'edge-labels',
        layout: {
          'text-field': ['get', 'label'],
          'text-size': 12,
          'text-font': ['Noto Sans Bold'],
          'text-allow-overlap': true,
          'text-ignore-placement': true,
        },
        paint: {
          'text-color': '#ffffff',
        },
      });

      const adapter = new TerraDrawMapLibreGLAdapter({
        map,
        coordinatePrecision: TERRA_DRAW_COORDINATE_PRECISION,
        // Without this, Terra Draw appends its own polygon/vertex rendering
        // layers AFTER every layer added above - including road-edges-line -
        // so once a plot becomes an active drawn feature, Terra Draw's own
        // styling renders on top and visually hides the Main/Soi color
        // coding. This option inserts Terra Draw's layers BELOW
        // road-edges-line instead, so the color coding (and everything added
        // after it: footprint outline, envelope, edge labels) stays on top
        // regardless of draw state.
        renderBelowLayerId: 'road-edges-line',
      });
      const draw = new TerraDraw({
        adapter,
        modes: [
          new TerraDrawPolygonMode(),
          new TerraDrawSelectMode({
            // Terra Draw's default hit-radius for grabbing a vertex/midpoint
            // handle (~30px) extends well into what looks like "the middle"
            // of the plot on screen, especially once zoomed in - a click
            // meant to drag the whole shape kept landing on a handle instead
            // and silently reshaping a single corner. Shrinking this makes
            // whole-feature dragging the reliable default; precise reshaping
            // is still available (zoomed in, or via the edge-length inputs
            // above, which edit an exact length rather than an eyeballed drag).
            pointerDistance: 12,
            flags: {
              polygon: {
                feature: {
                  draggable: true,
                  coordinates: { draggable: true, deletable: true, midpoints: true },
                },
              },
            },
          }),
        ],
      });
      draw.start();
      draw.setMode('select');
      drawRef.current = draw;

      draw.on('finish', (id) => {
        // TerraDrawSelectMode fires 'finish' not just when a brand-new
        // polygon finishes being drawn, but also when a coordinate-drag on
        // an EXISTING selected feature completes - including while editing
        // the courtyard. Without this guard, that spurious 'finish' event
        // runs this handler's "treat it as a freshly drawn plot" logic
        // against the courtyard polygon instead (it easily passes
        // validatePlot()'s generic shape checks), overwriting the real plot
        // with the courtyard's own shape.
        if (isEditingCourtyardRef.current) return;
        const snapshot = draw.getSnapshot();
        const feature = snapshot.find((f) => f.id === id);
        if (!feature || feature.geometry.type !== 'Polygon') return;
        const freshlyDrawn = feature as Feature<Polygon>;
        if (polygonCoordsEqual(freshlyDrawn, plotRef.current)) {
          // Same shape as what's already recorded - a same-shape reselect,
          // not a real edit (see polygonCoordsEqual) - nothing to do.
          drawnFeatureIdRef.current = id;
          setIsDrawing(false);
          draw.setMode('select');
          draw.selectFeature(id);
          return;
        }
        const validation = validatePlot(freshlyDrawn);
        if (!validation.valid) {
          // Leave the invalid shape selected in Terra Draw's own store so the
          // user can see and fix it (drag a corner, etc.) - just don't feed it
          // to the scenario pipeline or treat it as the new plot.
          setPlotValidationError(validation.reason ?? 'Invalid plot shape.');
          drawnFeatureIdRef.current = id;
          setIsDrawing(false);
          draw.setMode('select');
          draw.selectFeature(id);
          return;
        }
        setPlotValidationError(null);
        // No extra cleanup needed here: startDrawingPlot() already clears the
        // whole store before entering polygon mode, so this is always the
        // only feature present when 'finish' fires.
        drawnFeatureIdRef.current = id;
        setPlot(freshlyDrawn);
        setIsUserPlot(true);
        setRoadFacingEdgeIndices([0]); // sane default; user adjusts via the edge list
        setSecondaryRoadFacingEdgeIndices([]); // a fresh draw starts single-road; mark a second edge if it's a through lot
        setIsDrawing(false);
        draw.setMode('select');
        draw.selectFeature(id);
      });

      draw.on('change', (ids, type) => {
        if (type !== 'update' && type !== 'create') return;

        // While editing the courtyard, Terra Draw's store holds the
        // courtyard polygon instead of the plot (see enterCourtyardEditMode)
        // - route drag/reshape events there instead of into the plot path.
        if (isEditingCourtyardRef.current) {
          const courtyardId = courtyardFeatureIdRef.current;
          if (courtyardId === null || !ids.includes(courtyardId)) return;
          const snapshot = draw.getSnapshot();
          const feature = snapshot.find((f) => f.id === courtyardId);
          if (!feature || feature.geometry.type !== 'Polygon') return;
          const edited = feature as Feature<Polygon>;
          const validation = validateCourtyardShape(edited);
          if (!validation.valid) {
            setPlotValidationError(validation.reason ?? 'Invalid courtyard shape.');
            return;
          }
          setPlotValidationError(null);
          setCourtyardOverride(edited);
          setIsUserCourtyard(true);
          return;
        }

        const currentId = drawnFeatureIdRef.current;
        if (currentId === null || !ids.includes(currentId)) return;
        const snapshot = draw.getSnapshot();
        const feature = snapshot.find((f) => f.id === currentId);
        if (!feature || feature.geometry.type !== 'Polygon') return;
        const edited = feature as Feature<Polygon>;
        if (polygonCoordsEqual(edited, plotRef.current)) {
          // Terra Draw's select mode fires 'change' on a same-shape reselect
          // too (e.g. entering courtyard-edit mode reselects the plot
          // feature along the way) - not a real drag, so don't mark the plot
          // as user-edited for it (see polygonCoordsEqual).
          return;
        }
        const validation = validatePlot(edited);
        if (!validation.valid) {
          // Keep the last valid `plot` state (and the scenario results
          // computed from it) - the shape being dragged in Terra Draw's own
          // view is allowed to look wrong mid-gesture, but nothing downstream
          // ever sees it until it's valid again.
          setPlotValidationError(validation.reason ?? 'Invalid plot shape.');
          return;
        }
        setPlotValidationError(null);
        const newEdgeCount = edited.geometry.coordinates[0].length - 1;
        if (newEdgeCount !== edgeCountRef.current) {
          // A midpoint drag (insert) or coordinate delete changed which
          // physical edge each index refers to - start the road-facing
          // selection over rather than silently keep a now-wrong one.
          edgeCountRef.current = newEdgeCount;
          setRoadFacingEdgeIndices([0]);
          setSecondaryRoadFacingEdgeIndices([]);
        }
        setPlot(edited);
        setIsUserPlot(true);
      });

      // Loads the default site as a selected, draggable Terra Draw feature
      // right away - without this, dragging/reshaping only ever worked for a
      // plot the user explicitly drew from scratch, not the default site.
      drawnFeatureIdRef.current = loadPlotIntoDraw(draw, THROUGH_LOT_PLOT);

      setIsMapLoaded(true);
    });

    return () => {
      map.remove();
      mapRef.current = null;
      drawRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Swaps the basemap by toggling layer visibility rather than map.setStyle()
  // - setStyle reloads the whole style and would silently drop every custom
  // source/layer added in the mount effect above (plot, road edges, envelope,
  // edge labels), requiring them all to be re-added from scratch.
  //
  // Deliberately does NOT gate this on map.isStyleLoaded() - it can report
  // false indefinitely on this style (the vector basemap keeps a handful of
  // sprite icons permanently unresolved - see the "Image ... could not be
  // loaded" console warnings), and the map's own 'load' event only ever
  // fires once at startup, so `map.once('load', apply)` as a fallback would
  // register a callback that never fires again, silently dropping every
  // update after the first. Each layer/source call below already
  // null-checks its own existence, which is the only guard actually needed
  // for the brief pre-load window.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const showSatellite = basemap === 'satellite';
    if (map.getLayer('satellite-layer')) {
      map.setLayoutProperty('satellite-layer', 'visibility', showSatellite ? 'visible' : 'none');
    }
    for (const id of baseStyleLayerIdsRef.current) {
      if (map.getLayer(id)) {
        map.setLayoutProperty(id, 'visibility', showSatellite ? 'none' : 'visible');
      }
    }
  }, [basemap]);

  // MapLibre's own NavigationControl (zoom + compass) positions itself via
  // its own 'bottom-right' control container, outside React's render tree -
  // it can't just be made a child of .map-controls-stack. Instead, measure
  // the custom stack's height and push the native control up by that much
  // (plus a gap) so the two visually read as one grouped column, rather
  // than scattering map controls across separate corners.
  useEffect(() => {
    const stackEl = controlsStackRef.current;
    const nativeCtrl = mapContainerRef.current?.querySelector<HTMLElement>('.maplibregl-ctrl-bottom-right');
    if (!stackEl || !nativeCtrl) return;
    const sync = () => {
      nativeCtrl.style.marginBottom = `${stackEl.getBoundingClientRect().height + 18}px`;
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(stackEl);
    return () => observer.disconnect();
  }, []);

  // Keep the plot source + envelope + road-edge highlight in sync with state.
  // See the basemap effect above for why this calls its update directly
  // rather than gating on map.isStyleLoaded(). Depends on isMapLoaded so it
  // re-runs (and actually populates the map) the instant sources exist, not
  // just when design/scenario/plot change - otherwise the very first design
  // shown on mount never gets its massing drawn, since this effect's first,
  // synchronous run happens before the map's async 'load' event creates any
  // of the sources below.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const plotSource = map.getSource('plot') as maplibregl.GeoJSONSource | undefined;
    if (plotSource) plotSource.setData(plot);

    const edgeSource = map.getSource('road-edges') as maplibregl.GeoJSONSource | undefined;
    if (edgeSource) {
      edgeSource.setData({
        type: 'FeatureCollection',
        features: roadEdgeFeatures(plot, roadFacingEdgeIndices, secondaryRoadFacingEdgeIndices) as any,
      });
    }

    const edgeLabelSource = map.getSource('edge-labels') as maplibregl.GeoJSONSource | undefined;
    if (edgeLabelSource) {
      edgeLabelSource.setData({
        type: 'FeatureCollection',
        features: edgeLabelFeatures(plot, roadFacingEdgeIndices, secondaryRoadFacingEdgeIndices) as any,
      });
    }

    const footprintOutlineSource = map.getSource('footprint-outline') as maplibregl.GeoJSONSource | undefined;
    if (footprintOutlineSource) {
      const groundFootprint = groundFootprintFor(design, scenarioA, scenarioB, scenarioC);
      footprintOutlineSource.setData({
        type: 'FeatureCollection',
        features: groundFootprint ? [groundFootprint as any] : [],
      });
    }

    const envelopeSource = map.getSource('envelope') as maplibregl.GeoJSONSource | undefined;
    if (envelopeSource) {
      const massings = massingFeaturesFor(design, scenarioA, scenarioB, scenarioC);
      envelopeSource.setData({
        type: 'FeatureCollection',
        features: massings.map((m) => ({
          ...m.geometry,
          properties: { baseM: m.baseM, topM: m.heightM },
        })) as any,
      });
    }

    // The courtyard sits in the middle of the footprint, directly under the
    // solid 3D massing - unlike the plot's own outline (always outside the
    // setback-inset footprint, so it stays visible around the building), the
    // courtyard's edit outline/vertices would be completely covered by the
    // opaque extrusion with nothing to see or grab. Hiding the massing while
    // actively editing the courtyard exposes the flat footprint + courtyard
    // outline underneath instead, so its corners are visible and draggable
    // the same way the plot's are.
    if (map.getLayer('envelope-extrusion')) {
      map.setLayoutProperty('envelope-extrusion', 'visibility', isEditingCourtyard ? 'none' : 'visible');
    }
    map.triggerRepaint();
  }, [
    isMapLoaded,
    design,
    scenarioA,
    scenarioB,
    scenarioC,
    plot,
    roadFacingEdgeIndices,
    secondaryRoadFacingEdgeIndices,
    isEditingCourtyard,
  ]);

  const startDrawingPlot = () => {
    const draw = drawRef.current;
    if (!draw) return;
    // clear() wipes the store directly, rather than removing ids one at a
    // time through the mode-aware removeFeatures() path - that per-id path
    // raced with a select mode's own helper-point cleanup when switching away
    // from it (threw "no feature with id ... can not delete"); clear() sidesteps it.
    draw.clear();
    drawnFeatureIdRef.current = null;
    courtyardFeatureIdRef.current = null;
    setIsEditingCourtyard(false);
    setIsDrawing(true);
    draw.setMode('polygon');
  };

  const resetToSamplePlot = () => {
    const draw = drawRef.current;
    drawnFeatureIdRef.current = null;
    courtyardFeatureIdRef.current = null;
    setIsEditingCourtyard(false);
    if (draw) {
      draw.clear();
      draw.setMode('select');
      // Reload the default plot as a draggable feature rather than leaving it
      // as a plain, non-editable layer - the default site should always be
      // draggable, not just a user-drawn replacement for it.
      drawnFeatureIdRef.current = loadPlotIntoDraw(draw, THROUGH_LOT_PLOT);
    }
    setIsDrawing(false);
    setIsUserPlot(false);
    setPlotValidationError(null);
    setPlot(THROUGH_LOT_PLOT);
    setRoadFacingEdgeIndices(MAIN_ROAD_FACING_EDGE_INDICES);
    setRoadRowWidthM(SITE.roadRowWidthM);
    setSecondaryRoadFacingEdgeIndices(SOI_FACING_EDGE_INDICES);
    setSecondaryRoadRowWidthM(SITE.soiRowWidthM);
  };

  // Lets a user drag/reshape the courtyard directly, the same way the plot
  // itself is draggable - reuses the SAME Terra Draw instance (one thing
  // editable at a time, never the plot and the courtyard simultaneously) so
  // no second drag-handling path or per-feature styling is needed. Loads the
  // courtyard's CURRENT shape (whatever is actually rendered right now -
  // generated preset or a previous edit) as the selected, draggable feature.
  const enterCourtyardEditMode = () => {
    const draw = drawRef.current;
    const currentCourtyard = scenarioC.courtyardPolygon;
    if (!draw || !currentCourtyard || currentCourtyard.geometry.type !== 'Polygon') return;
    draw.clear();
    drawnFeatureIdRef.current = null;
    draw.setMode('select');
    courtyardFeatureIdRef.current = loadPlotIntoDraw(draw, currentCourtyard as Feature<Polygon>);
    setIsEditingCourtyard(true);
    setPlotValidationError(null);
  };

  // Restores the main plot as the draggable Terra Draw feature - called when
  // leaving courtyard-edit mode, switching away from Design C, or switching
  // to a different design while mid-edit.
  const exitCourtyardEditMode = () => {
    const draw = drawRef.current;
    courtyardFeatureIdRef.current = null;
    if (draw) {
      draw.clear();
      draw.setMode('select');
      drawnFeatureIdRef.current = loadPlotIntoDraw(draw, plot);
    }
    setIsEditingCourtyard(false);
    setPlotValidationError(null);
  };

  const resetCourtyardShape = () => {
    if (isEditingCourtyard) exitCourtyardEditMode();
    setCourtyardOverride(null);
    setIsUserCourtyard(false);
  };

  const selectDesign = (next: Design) => {
    if (isEditingCourtyard && next !== 'C') exitCourtyardEditMode();
    setDesign(next);
  };

  // Each edge can front the main road, the secondary road (soi), or neither
  // (neighbor) - never both at once, so selecting one clears the other.
  // Unchecking the very last road-facing edge is blocked: with none selected,
  // the opposite-road height rule has nothing to measure against and
  // silently reports an unlimited allowed height instead of failing loudly.
  const toggleMainRoadEdge = (index: number) => {
    setRoadFacingEdgeIndices((prev) => {
      const next = prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index].sort((a, b) => a - b);
      const validation = validateRoadSelection(next, secondaryRoadFacingEdgeIndices);
      if (!validation.valid) {
        setPlotValidationError(validation.reason ?? 'Invalid road selection.');
        return prev;
      }
      setPlotValidationError(null);
      return next;
    });
    setSecondaryRoadFacingEdgeIndices((prev) => prev.filter((i) => i !== index));
  };

  const toggleSecondaryRoadEdge = (index: number) => {
    setSecondaryRoadFacingEdgeIndices((prev) => {
      const next = prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index].sort((a, b) => a - b);
      const validation = validateRoadSelection(roadFacingEdgeIndices, next);
      if (!validation.valid) {
        setPlotValidationError(validation.reason ?? 'Invalid road selection.');
        return prev;
      }
      setPlotValidationError(null);
      return next;
    });
    setRoadFacingEdgeIndices((prev) => prev.filter((i) => i !== index));
  };

  const toggleTopView = () => {
    const map = mapRef.current;
    const next = !isTopView;
    setIsTopView(next);
    const cam = next ? CAMERA_TOP : CAMERA_3D;
    map?.easeTo({ pitch: cam.pitch, bearing: cam.bearing, duration: 500 });
  };

  // Lets a user type an exact edge length instead of only dragging a corner
  // on a small map. Works on either the default site or a hand-drawn plot:
  // updates the plot state (which every downstream calc and the map already
  // react to), and also pushes the new geometry into Terra Draw's own store
  // when a drawn feature is currently selected there, so a later drag starts
  // from the right shape instead of silently reverting to the pre-edit one.
  const setEdgeLengthMeters = (index: number, newLengthM: number) => {
    if (!Number.isFinite(newLengthM) || newLengthM < 1) return;
    const updated = setEdgeLengthM(plot, index, newLengthM);
    const validation = validatePlot(updated);
    if (!validation.valid) {
      setPlotValidationError(validation.reason ?? 'Invalid plot shape.');
      return;
    }
    setPlotValidationError(null);
    setPlot(updated);
    setIsUserPlot(true);
    const draw = drawRef.current;
    const currentId = drawnFeatureIdRef.current;
    if (draw && currentId !== null) {
      try {
        draw.updateFeatureGeometry(currentId, updated.geometry);
      } catch {
        // The drawn feature may not exist yet (editing the untouched default
        // site before any draw/select has happened) - the plot/footprint map
        // sources above already reflect the new shape regardless, so this is
        // safe to ignore rather than surface as an error.
      }
    }
  };

  const stats = statsFor(design, scenarioA, scenarioB, scenarioC);
  const checklist = checklistFor(design, scenarioA, scenarioB, scenarioC);
  const plotAreaSqm = design === 'A' ? scenarioA.plotAreaSqm : design === 'C' ? scenarioC.plotAreaSqm : scenarioB.plotAreaSqm;
  const estimatedUnits = estimatedUnitsFor(design, scenarioA, scenarioB, scenarioC);
  const comparisonRows = comparisonRowsFor(scenarioA, scenarioB, scenarioC);
  const currentFloors =
    design === 'A' ? scenarioA.floors : design === 'C' ? scenarioC.floors : scenarioB.podiumFloors + scenarioB.towerFloors;
  const currentHeightM = design === 'A' ? scenarioA.heightM : design === 'C' ? scenarioC.heightM : scenarioB.totalHeightM;
  const currentFloorAreaSqm =
    design === 'A' ? scenarioA.totalFloorAreaSqm : design === 'C' ? scenarioC.totalFloorAreaSqm : scenarioB.totalFloorAreaSqm;
  const requiredChecks = checklist.filter((i) => i.kind !== 'notice');
  const requiredChecksPassed = requiredChecks.filter((i) => i.pass).length;
  const allRequiredChecksPass = requiredChecksPassed === requiredChecks.length;

  return (
    <div className="app-root">
      <div ref={mapContainerRef} className="map-container" />

      <div className="map-controls-stack" ref={controlsStackRef}>
        <div className="maptype-switcher" role="group" aria-label="Map type">
          <button className={basemap === 'map' ? 'active' : ''} onClick={() => setBasemap('map')}>
            Map
          </button>
          <button className={basemap === 'satellite' ? 'active' : ''} onClick={() => setBasemap('satellite')}>
            Satellite
          </button>
        </div>

        <button className="top-view-toggle" onClick={toggleTopView}>
          {isTopView ? '3D view' : 'Top view (see all edges)'}
        </button>

        <div className="rotate-switcher" role="group" aria-label="Rotate view">
          <button
            aria-label="Rotate left to see the other sides"
            onClick={() => mapRef.current?.easeTo({ bearing: mapRef.current.getBearing() - 45, duration: 300 })}
          >
            ⟲ Rotate
          </button>
          <button
            aria-label="Rotate right to see the other sides"
            onClick={() => mapRef.current?.easeTo({ bearing: mapRef.current.getBearing() + 45, duration: 300 })}
          >
            Rotate ⟳
          </button>
        </div>
      </div>
      <div className="panel">
        <div className="panel-scroll">
        <div className="panel-header">
          <h1>Krung Thon Buri Road</h1>
          <p className="subtitle">
            Zone Y.8 · {plotAreaSqm.toFixed(0)} m² plot · main road {roadRowWidthM} m
            {secondaryRoadFacingEdgeIndices.length > 0 ? ` · soi ${secondaryRoadRowWidthM} m` : ''}
          </p>

          <div className="quick-actions">
            <button className={isDrawing ? 'active' : ''} onClick={startDrawingPlot} disabled={isDrawing}>
              {isDrawing ? 'Click map to draw…' : isUserPlot ? 'Redraw plot' : 'Draw your own plot'}
            </button>
            <button onClick={resetToSamplePlot} disabled={!isUserPlot && !isDrawing}>
              Reset to default
            </button>
          </div>
          {isDrawing && (
            <p className="note">
              Click to place each corner, double-click (or press Enter) on the last one to finish. After
              finishing, drag any corner to reshape it - the envelope updates live.
            </p>
          )}
          {plotValidationError && (
            <p className="validation-warning">{plotValidationError} The last valid shape is kept.</p>
          )}

          <Aside summary="New here? What this tool does">
            Draw or pick a plot, mark which edges face a road, and see what you're legally allowed to build -
            floor area, height, parking, open space - with two example designs that fit those limits. Every
            rule is cited; every design choice is labeled. See docs/USER_GUIDE.md for a full walkthrough.
          </Aside>
        </div>

        <section className="section">
          <SectionHeading icon="roads">Roads</SectionHeading>
          <p className="note" style={{ marginTop: 0 }}>
            Mark which edges face a road - Main (red) or Soi (orange). The numbered badge matches the dot
            on the map for that edge - use "Top view" above if an edge is hidden behind the building.
          </p>
          <ul className="edge-list">
            {edges.map((e) => {
              const group = roadFacingEdgeIndices.includes(e.index)
                ? 'main'
                : secondaryRoadFacingEdgeIndices.includes(e.index)
                  ? 'secondary'
                  : 'neighbor';
              return (
                <li key={e.index}>
                  <span className={`edge-badge edge-badge-${group}`}>{e.index + 1}</span>
                  <label className="edge-option">
                    <input
                      type="checkbox"
                      checked={roadFacingEdgeIndices.includes(e.index)}
                      onChange={() => toggleMainRoadEdge(e.index)}
                    />
                    Main
                  </label>
                  <label className="edge-option">
                    <input
                      type="checkbox"
                      checked={secondaryRoadFacingEdgeIndices.includes(e.index)}
                      onChange={() => toggleSecondaryRoadEdge(e.index)}
                    />
                    Soi
                  </label>
                  <input
                    key={`${e.index}-${e.lengthM.toFixed(1)}`}
                    className="edge-length-input"
                    type="number"
                    min={1}
                    step={0.1}
                    defaultValue={e.lengthM.toFixed(1)}
                    onBlur={(ev) => setEdgeLengthMeters(e.index, Number(ev.target.value))}
                    onKeyDown={blurOnEnter}
                  />
                  <span className="edge-unit">m</span>
                </li>
              );
            })}
          </ul>
          <p className="note" style={{ marginTop: 4 }}>
            Edit a length and press Enter (or click away) to reshape that edge exactly.
          </p>

          <div className="subsection-divider" />

          <div className="road-width-row">
            <input
              type="number"
              min={0}
              step={0.1}
              value={roadRowWidthM}
              onChange={(ev) => setRoadRowWidthM(parsePositiveOrKeep(ev.target.value, roadRowWidthM))}
            />
            <span>m main road (ROW)</span>
          </div>
          <Aside summary="Measured from satellite imagery (±3 m) - why this number?">
            A different methodology than an earlier 73.37 m reading taken elsewhere on the same road (see{' '}
            docs/decisions.md). Changing it re-runs every width-dependent rule immediately.
          </Aside>
          {secondaryRoadFacingEdgeIndices.length > 0 && (
            <>
              <div className="road-width-row" style={{ marginTop: 10 }}>
                <input
                  type="number"
                  min={0}
                  step={0.1}
                  value={secondaryRoadRowWidthM}
                  onChange={(ev) => setSecondaryRoadRowWidthM(parsePositiveOrKeep(ev.target.value, secondaryRoadRowWidthM))}
                />
                <span>m soi (ROW)</span>
              </div>
              <Aside summary="Soi Krung Thonburi 6 - why this number?">
                Measured on Google Maps, building-line to building-line. Changing it re-runs every
                width-dependent rule immediately.
              </Aside>
            </>
          )}
        </section>

        <section className="section">
          <SectionHeading icon="building">Building type</SectionHeading>
          <div className="design-toggle">
            <button
              className={buildingType === 'residential' ? 'active' : ''}
              onClick={() => setBuildingType('residential')}
            >
              Condo
            </button>
            <button className={buildingType === 'office' ? 'active' : ''} onClick={() => setBuildingType('office')}>
              Office
            </button>
          </div>
        </section>

        <section className="section">
          <SectionHeading icon="tune">Assumptions (editable)</SectionHeading>
          <p className="note" style={{ marginTop: 0 }}>
            Design choices, not legal minimums - change these freely.
          </p>
          <div className="assumption-row">
            <label>Unit size</label>
            <input
              type="number"
              min={ASSUMPTION_BOUNDS.unitAreaSqm.min}
              max={ASSUMPTION_BOUNDS.unitAreaSqm.max}
              step={1}
              value={assumptions.unitAreaSqm}
              onChange={(ev) => updateAssumption('unitAreaSqm', ev.target.value)}
              onBlur={clampAssumptionOnBlur('unitAreaSqm')}
              onKeyDown={blurOnEnter}
            />
            <span>sqm</span>
          </div>
          <div className="assumption-row">
            <label>Floor-to-floor</label>
            <input
              type="number"
              min={ASSUMPTION_BOUNDS.floorToFloorM.min}
              max={ASSUMPTION_BOUNDS.floorToFloorM.max}
              step={0.1}
              value={assumptions.floorToFloorM}
              onChange={(ev) => updateAssumption('floorToFloorM', ev.target.value)}
              onBlur={clampAssumptionOnBlur('floorToFloorM')}
              onKeyDown={blurOnEnter}
            />
            <span>m</span>
          </div>
          <p className="note" style={{ marginTop: 0 }}>
            Legal minimum: {buildingType === 'residential' ? MIN_ROOM_HEIGHT.residentialFloorToFloorM : MIN_ROOM_HEIGHT.officeFloorToFloorM}m for {buildingType}.
            {assumptions.floorToFloorM <
            (buildingType === 'residential' ? MIN_ROOM_HEIGHT.residentialFloorToFloorM : MIN_ROOM_HEIGHT.officeFloorToFloorM)
              ? ' Current value is BELOW this legal minimum.'
              : ''}
          </p>
          <div className="assumption-row">
            <label>Parking area/space</label>
            <input
              type="number"
              min={ASSUMPTION_BOUNDS.parkingAreaPerSpaceSqm.min}
              max={ASSUMPTION_BOUNDS.parkingAreaPerSpaceSqm.max}
              step={1}
              value={assumptions.parkingAreaPerSpaceSqm}
              onChange={(ev) => updateAssumption('parkingAreaPerSpaceSqm', ev.target.value)}
              onBlur={clampAssumptionOnBlur('parkingAreaPerSpaceSqm')}
              onKeyDown={blurOnEnter}
            />
            <span>sqm</span>
          </div>
          <div className="assumption-row">
            <label>Net-to-gross</label>
            <input
              type="number"
              min={ASSUMPTION_BOUNDS.netToGrossFactor.min}
              max={ASSUMPTION_BOUNDS.netToGrossFactor.max}
              step={0.01}
              value={assumptions.netToGrossFactor}
              onChange={(ev) => updateAssumption('netToGrossFactor', ev.target.value)}
              onBlur={clampAssumptionOnBlur('netToGrossFactor')}
              onKeyDown={blurOnEnter}
            />
            <span>(unit count only)</span>
          </div>
          {estimatedUnits !== null && (
            <p className="note note-callout" style={{ marginTop: 10 }}>
              → ~{estimatedUnits} estimated units at these settings. Unit size and net-to-gross affect this
              line (and the parking/EIA checks below it) only - not the footprint, floors, or height.
            </p>
          )}
        </section>

        <section className="section">
          <SectionHeading icon="bonus">FAR bonus (optional)</SectionHeading>
          <p className="note" style={{ marginTop: 0 }}>
            Opt-in incentive bonuses, all off by default - each stacks with the others but the combined total
            is capped at +{FAR_BONUS_CAP_PERCENT}% of the base zoning entitlement. (
            {linkifyCitation('zoning_plan_2556 ข้อ 51-57')})
          </p>

          <div className="assumption-row">
            <label>
              <input
                type="checkbox"
                checked={assumptions.farBonus?.affordableHousing?.enabled ?? false}
                onChange={(ev) => updateFarBonus('affordableHousing', { enabled: ev.target.checked })}
              />
              Affordable/existing-resident housing
            </label>
          </div>
          {assumptions.farBonus?.affordableHousing?.enabled && (
            <div className="assumption-row">
              <label>Area provided</label>
              <input
                type="number"
                min={0}
                step={10}
                value={assumptions.farBonus.affordableHousing.areaProvidedSqm ?? 0}
                onChange={(ev) =>
                  updateFarBonus('affordableHousing', { areaProvidedSqm: Number(ev.target.value) || 0 })
                }
              />
              <span>sqm (4x bonus, ข้อ 52) - type an amount, 0 adds no bonus</span>
            </div>
          )}

          <div className="assumption-row">
            <label>
              <input
                type="checkbox"
                checked={assumptions.farBonus?.publicOpenSpace?.enabled ?? false}
                onChange={(ev) => updateFarBonus('publicOpenSpace', { enabled: ev.target.checked })}
              />
              Public open space / plaza
            </label>
          </div>
          {assumptions.farBonus?.publicOpenSpace?.enabled && (
            <div className="assumption-row">
              <label>Area provided</label>
              <input
                type="number"
                min={0}
                step={10}
                value={assumptions.farBonus.publicOpenSpace.areaProvidedSqm ?? 0}
                onChange={(ev) =>
                  updateFarBonus('publicOpenSpace', { areaProvidedSqm: Number(ev.target.value) || 0 })
                }
              />
              <span>sqm (5x bonus, ข้อ 53 - Y.8-Y.10/พ.2-พ.5 only) - type an amount, 0 adds no bonus</span>
            </div>
          )}

          <div className="assumption-row">
            <label>
              <input
                type="checkbox"
                checked={assumptions.farBonus?.transitParking?.enabled ?? false}
                onChange={(ev) => updateFarBonus('transitParking', { enabled: ev.target.checked })}
              />
              Extra public parking near a named BTS/MRT
            </label>
          </div>
          {assumptions.farBonus?.transitParking?.enabled && (
            <div className="assumption-row">
              <label>Extra spaces</label>
              <input
                type="number"
                min={0}
                step={1}
                value={assumptions.farBonus.transitParking.extraSpacesProvided ?? 0}
                onChange={(ev) =>
                  updateFarBonus('transitParking', { extraSpacesProvided: Number(ev.target.value) || 0 })
                }
              />
              <span>spaces (30 sqm/space, ข้อ 54 - transit-area sites only) - type an amount, 0 adds no bonus</span>
            </div>
          )}

          <div className="assumption-row">
            <label>
              <input
                type="checkbox"
                checked={assumptions.farBonus?.waterRetention?.enabled ?? false}
                onChange={(ev) => updateFarBonus('waterRetention', { enabled: ev.target.checked })}
              />
              Stormwater retention capacity
            </label>
          </div>
          {assumptions.farBonus?.waterRetention?.enabled && (
            <div className="assumption-row">
              <label>Retention provided</label>
              <input
                type="number"
                min={0}
                step={1}
                value={assumptions.farBonus.waterRetention.retentionProvidedCbm ?? 0}
                onChange={(ev) =>
                  updateFarBonus('waterRetention', { retentionProvidedCbm: Number(ev.target.value) || 0 })
                }
              />
              <span>cbm (needs &ge;1 cbm/50sqm of plot, ข้อ 55) - below that, this adds no bonus</span>
            </div>
          )}

          <div className="assumption-row">
            <label>
              <input
                type="checkbox"
                checked={assumptions.farBonus?.greenBuilding?.enabled ?? false}
                onChange={(ev) => updateFarBonus('greenBuilding', { enabled: ev.target.checked })}
              />
              Green-building certification
            </label>
          </div>
          {assumptions.farBonus?.greenBuilding?.enabled && (
            <div className="assumption-row">
              <label>Certification bonus</label>
              <input
                type="number"
                min={FAR_BONUS.greenBuildingMinPercent}
                max={FAR_BONUS.greenBuildingMaxPercent}
                step={1}
                value={assumptions.farBonus.greenBuilding.bonusPercent ?? FAR_BONUS.greenBuildingMinPercent}
                onChange={(ev) => updateFarBonus('greenBuilding', { bonusPercent: Number(ev.target.value) || 0 })}
              />
              <span>% ({FAR_BONUS.greenBuildingMinPercent}-{FAR_BONUS.greenBuildingMaxPercent}%, ข้อ 56)</span>
            </div>
          )}

          {scenarioA.far.farBonus.items.length > 0 && (
            <p className="note note-callout" style={{ marginTop: 10 }}>
              → +{scenarioA.far.farBonus.totalBonusAreaSqm.toFixed(0)} sqm bonus floor area (
              {scenarioA.far.farBonus.totalBonusPercent.toFixed(1)}% of base zoning FAR, capped at{' '}
              {FAR_BONUS_CAP_PERCENT}% total).
            </p>
          )}
        </section>

        <section className="section">
          <SectionHeading icon="layers">Design</SectionHeading>
          <div className="design-toggle design-toggle-3">
            <button className={design === 'A' ? 'active' : ''} onClick={() => selectDesign('A')}>
              A · Tower
            </button>
            <button className={design === 'B' ? 'active' : ''} onClick={() => selectDesign('B')}>
              B · Podium
            </button>
            <button className={design === 'C' ? 'active' : ''} onClick={() => selectDesign('C')}>
              C · Courtyard
            </button>
          </div>
          <p className="note" style={{ marginTop: 0 }}>
            {design === 'A' && 'Full-footprint tower - one uniform tower using the whole buildable footprint.'}
            {design === 'B' && 'Podium + recessed tower - a wider parking base topped by a narrower, set-back tower.'}
            {design === 'C' &&
              'Courtyard / L-block - a perimeter block around an open court; the court itself counts toward open space.'}
          </p>

          {design === 'C' && (
            <>
              <div className="assumption-row">
                <label>Courtyard shape</label>
                <select
                  value={courtyardShapeKind}
                  onChange={(ev) => {
                    // Picking a new preset starts fresh from it, same as
                    // "Reset to default" does for the plot - keeping a stale
                    // custom edit around under a newly-chosen shape kind
                    // would be confusing (it wouldn't even match the kind
                    // shown as selected).
                    if (isEditingCourtyard) exitCourtyardEditMode();
                    setCourtyardShapeKind(ev.target.value as CourtyardShapeKind);
                    setCourtyardOverride(null);
                    setIsUserCourtyard(false);
                  }}
                >
                  <option value="rectangle">Rectangle</option>
                  <option value="circle">Circle</option>
                  <option value="ngon3">Triangle (3 sides)</option>
                  <option value="ngon4">Square (4 sides)</option>
                  <option value="ngon5">Pentagon (5 sides)</option>
                  <option value="ngon6">Hexagon (6 sides)</option>
                </select>
              </div>
              <div className="assumption-row">
                <label>Courtyard depth</label>
                <input
                  type="number"
                  min={ASSUMPTION_BOUNDS.courtyardRingDepthM.min}
                  max={ASSUMPTION_BOUNDS.courtyardRingDepthM.max}
                  step={0.5}
                  value={assumptions.courtyardRingDepthM}
                  onChange={(ev) => updateAssumption('courtyardRingDepthM', ev.target.value)}
                  onBlur={clampAssumptionOnBlur('courtyardRingDepthM')}
                  onKeyDown={blurOnEnter}
                />
                <span>m ring depth</span>
              </div>
              {isUserCourtyard && (
                <p className="note" style={{ marginTop: 0 }}>
                  Shape/depth above are ignored while using your own edited courtyard - "Reset courtyard" goes back
                  to a generated preset.
                </p>
              )}
              <div className="quick-actions" style={{ marginTop: 4 }}>
                <button
                  className={isEditingCourtyard ? 'active' : ''}
                  onClick={() => (isEditingCourtyard ? exitCourtyardEditMode() : enterCourtyardEditMode())}
                  disabled={!isEditingCourtyard && !scenarioC.courtyardFormed}
                >
                  {isEditingCourtyard ? 'Done editing courtyard' : 'Edit courtyard shape'}
                </button>
                <button onClick={resetCourtyardShape} disabled={!isUserCourtyard}>
                  Reset courtyard
                </button>
              </div>
              {isEditingCourtyard && (
                <p className="note" style={{ marginTop: 6 }}>
                  Drag any corner of the courtyard on the map to reshape it - the envelope updates live. Click
                  "Done editing courtyard" (or switch design) when finished.
                </p>
              )}
            </>
          )}

          <div className="stats">
            {stats.map((s, i) => (
              <div className="stat" key={i}>
                <span className="stat-label">{s.label}</span>
                <span className="stat-value">{s.value}</span>
              </div>
            ))}
          </div>

          <div className="subsection-divider" />

          <p className="note" style={{ marginTop: 0 }}>
            All three designs, side by side:
          </p>
          <div className="comparison-table-wrapper">
          <table className="comparison-table">
            <thead>
              <tr>
                <th>Design</th>
                <th>Floor area</th>
                <th>Floors</th>
                <th>Height</th>
                <th>Units</th>
                <th>Open space</th>
                <th>Pass/fail</th>
              </tr>
            </thead>
            <tbody>
              {comparisonRows.map((row) => (
                <tr key={row.design} className={row.design === design ? 'active-row' : ''}>
                  <td>
                    <button className="comparison-row-select" onClick={() => selectDesign(row.design)}>
                      {row.design} · {row.name}
                    </button>
                  </td>
                  <td>{row.floorAreaSqm.toFixed(0)} sqm</td>
                  <td>{row.floors}</td>
                  <td>{row.heightM.toFixed(1)} m</td>
                  <td>{row.units !== null ? `~${row.units}` : '-'}</td>
                  <td>{row.openSpaceSqm.toFixed(0)} sqm</td>
                  <td>{row.passCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </section>

        <p className="note panel-footer">
          {isUserPlot
            ? 'Custom/edited plot - every figure above is recomputed live from its real shape.'
            : 'Default site positioned from a satellite screenshot, not a surveyed parcel - draw your own above to replace it.'}
        </p>
        </div>
      </div>

      <div className="panel panel-right">
        <div className="panel-scroll">
        <section className="section summary-card">
          <SectionHeading icon="layers">What can you build here?</SectionHeading>
          <p className="summary-line">
            A {currentFloors}-floor {buildingType === 'residential' ? 'condo' : 'office building'}, up to{' '}
            {currentHeightM.toFixed(1)}m tall - about {currentFloorAreaSqm.toFixed(0)} sqm of total floor space
            {estimatedUnits !== null ? `, ~${estimatedUnits} homes` : ''}.
          </p>
          <p className={`summary-status ${allRequiredChecksPass ? 'pass' : 'fail'}`}>
            {allRequiredChecksPass
              ? `All ${requiredChecks.length} required checks below pass.`
              : `${requiredChecksPassed} / ${requiredChecks.length} required checks below pass - see what doesn't fit yet.`}
          </p>
        </section>

        <section className="section">
          <SectionHeading icon="checklist">Checklist</SectionHeading>
          <ul className="checklist">
            {checklist.map((item, i) => {
              const isNotice = item.kind === 'notice';
              const isExpanded = expandedChecklistIndices.has(i);
              return (
                <li key={i} className={`${isNotice ? 'notice' : item.pass ? 'pass' : 'fail'}${isExpanded ? ' expanded' : ''}`}>
                  <button
                    type="button"
                    className="checklist-toggle"
                    aria-expanded={isExpanded}
                    onClick={() => toggleChecklistItem(i)}
                  >
                    <span className="icon">{isNotice ? 'ℹ' : item.pass ? '✓' : '✗'}</span>
                    <span className="label">{item.label}</span>
                    <span className="chevron">▾</span>
                  </button>
                  <div className="detail-wrap">
                    <div className="detail-inner">
                      <div className="detail">{linkifyCitation(item.detail)}</div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
        </div>
      </div>
    </div>
  );
}

export default App;
