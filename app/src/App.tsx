import { useEffect, useMemo, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { TerraDraw, TerraDrawPolygonMode, TerraDrawSelectMode } from 'terra-draw';
import { TerraDrawMapLibreGLAdapter } from 'terra-draw-maplibre-gl-adapter';
import * as turf from '@turf/turf';
import type { Feature, Polygon, MultiPolygon } from 'geojson';
import { SITE, MIN_ROOM_HEIGHT } from './rules/constants';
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
} from './scenario';
import { evaluatePodiumTowerScenario, type PodiumTowerResult } from './scenarioB';
import './App.css';

const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

// Vite bundles maplibre-gl's worker module inline by default, which breaks the
// `new Worker(...)` construction at runtime in production builds. Serving the
// worker file as a static asset and pointing MapLibre at it directly fixes it.
maplibregl.setWorkerUrl(`${import.meta.env.BASE_URL}maplibre-gl-worker.mjs`);

type Design = 'A' | 'B';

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
function massingFeaturesFor(design: Design, a: ScenarioResult, b: PodiumTowerResult): MassingFeature[] {
  const capped = (proposedM: number, capM: number) => (capM === Infinity ? proposedM : Math.min(proposedM, capM));
  if (design === 'A') {
    return a.heightBands.map((band) => ({
      geometry: band.footprint,
      baseM: 0,
      heightM: capped(a.heightM, band.capHeightM),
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
function groundFootprintFor(design: Design, a: ScenarioResult, b: PodiumTowerResult): Feature<Polygon> | null {
  return design === 'A' ? a.footprint : b.podiumFootprint;
}

function statsFor(design: Design, a: ScenarioResult, b: PodiumTowerResult) {
  if (design === 'A') {
    return [
      { label: 'Footprint', value: `${a.footprintAreaSqm.toFixed(0)} sqm` },
      { label: 'Floors', value: `${a.floors} (${a.parkingFloors} parking)` },
      { label: 'Height', value: `${a.heightM.toFixed(1)} m` },
      { label: 'Total floor area', value: `${a.totalFloorAreaSqm.toFixed(0)} sqm` },
    ];
  }
  return [
    { label: 'Podium footprint', value: `${b.podiumFootprintAreaSqm.toFixed(0)} sqm (${b.podiumFloors} fl)` },
    { label: 'Tower footprint', value: `${b.towerFootprintAreaSqm.toFixed(0)} sqm (${b.towerFloors} fl)` },
    { label: 'Total height', value: `${b.totalHeightM.toFixed(1)} m` },
    { label: 'Total floor area', value: `${b.totalFloorAreaSqm.toFixed(0)} sqm` },
  ];
}

function checklistFor(design: Design, a: ScenarioResult, b: PodiumTowerResult): ChecklistItem[] {
  return design === 'A' ? a.checklist : b.checklist;
}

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

function App() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const drawRef = useRef<TerraDraw | null>(null);
  const drawnFeatureIdRef = useRef<string | number | null>(null);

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
  const [assumptions, setAssumptions] = useState<ScenarioAssumptions>(DEFAULT_ASSUMPTIONS);

  const updateAssumption = <K extends keyof ScenarioAssumptions>(key: K, value: number) => {
    if (!Number.isFinite(value)) return;
    setAssumptions((prev) => ({ ...prev, [key]: value }));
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
    }),
    [
      plot,
      roadFacingEdgeIndices,
      roadRowWidthM,
      secondaryRoadFacingEdgeIndices,
      secondaryRoadRowWidthM,
      buildingType,
      assumptions,
    ]
  );
  const scenarioA = useMemo(() => evaluateScenario(scenarioInput), [scenarioInput]);
  const scenarioB = useMemo(() => evaluatePodiumTowerScenario(scenarioInput), [scenarioInput]);

  // Map + Terra Draw setup - runs once.
  useEffect(() => {
    if (!mapContainerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: mapContainerRef.current,
      style: OPENFREEMAP_STYLE,
      center: [SITE.lon, SITE.lat],
      zoom: 17,
      pitch: 55,
      bearing: -20,
    });
    mapRef.current = map;

    map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right');

    map.on('load', () => {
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
          'fill-extrusion-opacity': 0.85,
        },
      });

      const adapter = new TerraDrawMapLibreGLAdapter({ map, coordinatePrecision: 9 });
      const draw = new TerraDraw({
        adapter,
        modes: [
          new TerraDrawPolygonMode(),
          new TerraDrawSelectMode({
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
        const snapshot = draw.getSnapshot();
        const feature = snapshot.find((f) => f.id === id);
        if (!feature || feature.geometry.type !== 'Polygon') return;
        // No extra cleanup needed here: startDrawingPlot() already clears the
        // whole store before entering polygon mode, so this is always the
        // only feature present when 'finish' fires.
        drawnFeatureIdRef.current = id;
        setPlot(feature as Feature<Polygon>);
        setIsUserPlot(true);
        setRoadFacingEdgeIndices([0]); // sane default; user adjusts via the edge list
        setSecondaryRoadFacingEdgeIndices([]); // a fresh draw starts single-road; mark a second edge if it's a through lot
        setIsDrawing(false);
        draw.setMode('select');
        draw.selectFeature(id);
      });

      draw.on('change', (ids, type) => {
        if (type !== 'update' && type !== 'create') return;
        const currentId = drawnFeatureIdRef.current;
        if (currentId === null || !ids.includes(currentId)) return;
        const snapshot = draw.getSnapshot();
        const feature = snapshot.find((f) => f.id === currentId);
        if (!feature || feature.geometry.type !== 'Polygon') return;
        const newEdgeCount = feature.geometry.coordinates[0].length - 1;
        if (newEdgeCount !== edgeCountRef.current) {
          // A midpoint drag (insert) or coordinate delete changed which
          // physical edge each index refers to - start the road-facing
          // selection over rather than silently keep a now-wrong one.
          edgeCountRef.current = newEdgeCount;
          setRoadFacingEdgeIndices([0]);
          setSecondaryRoadFacingEdgeIndices([]);
        }
        setPlot(feature as Feature<Polygon>);
      });
    });

    return () => {
      map.remove();
      mapRef.current = null;
      drawRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the plot source + envelope + road-edge highlight in sync with state.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const plotSource = map.getSource('plot') as maplibregl.GeoJSONSource | undefined;
      if (plotSource) plotSource.setData(plot);

      const edgeSource = map.getSource('road-edges') as maplibregl.GeoJSONSource | undefined;
      if (edgeSource) {
        edgeSource.setData({
          type: 'FeatureCollection',
          features: roadEdgeFeatures(plot, roadFacingEdgeIndices, secondaryRoadFacingEdgeIndices) as any,
        });
      }

      const footprintOutlineSource = map.getSource('footprint-outline') as maplibregl.GeoJSONSource | undefined;
      if (footprintOutlineSource) {
        const groundFootprint = groundFootprintFor(design, scenarioA, scenarioB);
        footprintOutlineSource.setData({
          type: 'FeatureCollection',
          features: groundFootprint ? [groundFootprint as any] : [],
        });
      }

      const envelopeSource = map.getSource('envelope') as maplibregl.GeoJSONSource | undefined;
      if (envelopeSource) {
        const massings = massingFeaturesFor(design, scenarioA, scenarioB);
        envelopeSource.setData({
          type: 'FeatureCollection',
          features: massings.map((m) => ({
            ...m.geometry,
            properties: { baseM: m.baseM, topM: m.heightM },
          })) as any,
        });
      }
    };
    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [design, scenarioA, scenarioB, plot, roadFacingEdgeIndices, secondaryRoadFacingEdgeIndices]);

  const startDrawingPlot = () => {
    const draw = drawRef.current;
    if (!draw) return;
    // clear() wipes the store directly, rather than removing ids one at a
    // time through the mode-aware removeFeatures() path - that per-id path
    // raced with a select mode's own helper-point cleanup when switching away
    // from it (threw "no feature with id ... can not delete"); clear() sidesteps it.
    draw.clear();
    drawnFeatureIdRef.current = null;
    setIsDrawing(true);
    draw.setMode('polygon');
  };

  const resetToSamplePlot = () => {
    const draw = drawRef.current;
    if (draw) {
      draw.clear();
      draw.setMode('select');
    }
    drawnFeatureIdRef.current = null;
    setIsDrawing(false);
    setIsUserPlot(false);
    setPlot(THROUGH_LOT_PLOT);
    setRoadFacingEdgeIndices(MAIN_ROAD_FACING_EDGE_INDICES);
    setRoadRowWidthM(SITE.roadRowWidthM);
    setSecondaryRoadFacingEdgeIndices(SOI_FACING_EDGE_INDICES);
    setSecondaryRoadRowWidthM(SITE.soiRowWidthM);
  };

  const applyNarrowSoiPreset = () => setSecondaryRoadRowWidthM(6);

  // Each edge can front the main road, the secondary road (soi), or neither
  // (neighbor) - never both at once, so selecting one clears the other.
  const toggleMainRoadEdge = (index: number) => {
    setRoadFacingEdgeIndices((prev) =>
      prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index].sort((a, b) => a - b)
    );
    setSecondaryRoadFacingEdgeIndices((prev) => prev.filter((i) => i !== index));
  };

  const toggleSecondaryRoadEdge = (index: number) => {
    setSecondaryRoadFacingEdgeIndices((prev) =>
      prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index].sort((a, b) => a - b)
    );
    setRoadFacingEdgeIndices((prev) => prev.filter((i) => i !== index));
  };

  const stats = statsFor(design, scenarioA, scenarioB);
  const checklist = checklistFor(design, scenarioA, scenarioB);
  const plotAreaSqm = design === 'A' ? scenarioA.plotAreaSqm : scenarioB.plotAreaSqm;

  return (
    <div className="app-root">
      <div ref={mapContainerRef} className="map-container" />
      <div className="panel">
        <h1>Krung Thon Buri Road — Y.8 feasibility</h1>
        <p className="subtitle">
          Zone Y.8 (brown) · plot {plotAreaSqm.toFixed(0)} sqm · main road {roadRowWidthM} m
          {secondaryRoadFacingEdgeIndices.length > 0 ? ` · soi ${secondaryRoadRowWidthM} m` : ''}
        </p>

        <h2>Plot</h2>
        <div className="design-toggle">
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

        <h2>Road-facing edges</h2>
        <p className="note" style={{ marginTop: 0 }}>
          Mark each edge as the main road (red), a second road such as a soi behind the plot (orange), or
          leave it unmarked for a neighboring lot. Each road gets its own setback and its own opposite-road
          height ceiling - ข้อ 49 uses whichever road is nearest at each point, so the envelope runs high near
          the main road and steps down toward a narrower soi.
        </p>
        <ul className="edge-list">
          {edges.map((e) => (
            <li key={e.index}>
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
              <span className="edge-label">
                Edge {e.index + 1} · {e.lengthM.toFixed(1)} m
              </span>
            </li>
          ))}
        </ul>

        <h2>Road width</h2>
        <div className="road-width-row">
          <input
            type="number"
            min={0}
            step={0.1}
            value={roadRowWidthM}
            onChange={(ev) => setRoadRowWidthM(Math.max(0, Number(ev.target.value) || 0))}
          />
          <span>m main road (ROW)</span>
        </div>
        <p className="note" style={{ marginTop: 4 }}>
          77.7 m is the user's own satellite property-line-to-property-line measurement (±3 m) at this
          location - a different methodology than an earlier 73.37 m Google-Maps-tool reading elsewhere on
          the same road (see docs/decisions.md). Changing it re-runs every width-dependent rule (Bylaw ข้อ 50,
          MR33 ข้อ 2, ข้อ 49) immediately.
        </p>
        {secondaryRoadFacingEdgeIndices.length > 0 && (
          <>
            <div className="road-width-row">
              <input
                type="number"
                min={0}
                step={0.1}
                value={secondaryRoadRowWidthM}
                onChange={(ev) => setSecondaryRoadRowWidthM(Math.max(0, Number(ev.target.value) || 0))}
              />
              <span>m soi (ROW)</span>
              <button className="preset-button" onClick={applyNarrowSoiPreset}>
                Narrow soi (6m)
              </button>
            </div>
            <p className="note" style={{ marginTop: 4 }}>
              10 m is a provisional judgment call for Soi Krung Thonburi 6 - NOT independently verified (an
              OSM lookup was attempted and did not return a confirmed width in time). The preset snaps it to
              6m so the stepped envelope on the soi side is immediately visible.
            </p>
          </>
        )}

        <h2>Building type</h2>
        <div className="design-toggle">
          <button
            className={buildingType === 'residential' ? 'active' : ''}
            onClick={() => setBuildingType('residential')}
          >
            Residential (condo)
          </button>
          <button className={buildingType === 'office' ? 'active' : ''} onClick={() => setBuildingType('office')}>
            Office
          </button>
        </div>

        <h2>Assumptions (editable)</h2>
        <p className="note" style={{ marginTop: 0 }}>
          None of these four are cited to a specific clause - they're engineering design choices you can
          change. Everything else on this page is either a cited rule or clearly marked as an assumption in
          its own detail line.
        </p>
        <div className="assumption-row">
          <label>Unit size</label>
          <input
            type="number"
            min={1}
            step={1}
            value={assumptions.unitAreaSqm}
            onChange={(ev) => updateAssumption('unitAreaSqm', Number(ev.target.value))}
          />
          <span>sqm</span>
        </div>
        <div className="assumption-row">
          <label>Floor-to-floor</label>
          <input
            type="number"
            min={0.1}
            step={0.1}
            value={assumptions.floorToFloorM}
            onChange={(ev) => updateAssumption('floorToFloorM', Number(ev.target.value))}
          />
          <span>m</span>
        </div>
        <p className="note" style={{ marginTop: 0 }}>
          Legal minimum (mr55_2543 ข้อ 22, already floor-to-floor, not clear-height-only):{' '}
          {buildingType === 'residential' ? MIN_ROOM_HEIGHT.residentialFloorToFloorM : MIN_ROOM_HEIGHT.officeFloorToFloorM}m for{' '}
          {buildingType}.
          {assumptions.floorToFloorM <
          (buildingType === 'residential' ? MIN_ROOM_HEIGHT.residentialFloorToFloorM : MIN_ROOM_HEIGHT.officeFloorToFloorM)
            ? ' Current value is BELOW this legal minimum.'
            : ''}
        </p>
        <div className="assumption-row">
          <label>Parking area/space</label>
          <input
            type="number"
            min={1}
            step={1}
            value={assumptions.parkingAreaPerSpaceSqm}
            onChange={(ev) => updateAssumption('parkingAreaPerSpaceSqm', Number(ev.target.value))}
          />
          <span>sqm</span>
        </div>
        <div className="assumption-row">
          <label>Net-to-gross</label>
          <input
            type="number"
            min={0.01}
            max={1}
            step={0.01}
            value={assumptions.netToGrossFactor}
            onChange={(ev) => updateAssumption('netToGrossFactor', Number(ev.target.value))}
          />
          <span>(unit count only)</span>
        </div>

        <h2>Design</h2>
        <div className="design-toggle">
          <button className={design === 'A' ? 'active' : ''} onClick={() => setDesign('A')}>
            Design A — full-footprint tower
          </button>
          <button className={design === 'B' ? 'active' : ''} onClick={() => setDesign('B')}>
            Design B — podium + recessed tower
          </button>
        </div>

        <div className="stats">
          {stats.map((s, i) => (
            <div className="stat" key={i}>
              <span className="stat-label">{s.label}</span>
              <span className="stat-value">{s.value}</span>
            </div>
          ))}
        </div>

        <h2>Pass / fail checklist</h2>
        <ul className="checklist">
          {checklist.map((item, i) => {
            const isNotice = item.kind === 'notice';
            return (
              <li key={i} className={isNotice ? 'notice' : item.pass ? 'pass' : 'fail'}>
                <span className="icon">{isNotice ? 'ℹ' : item.pass ? '✓' : '✗'}</span>
                <div>
                  <div className="label">{item.label}</div>
                  <div className="detail">{item.detail}</div>
                </div>
              </li>
            );
          })}
        </ul>

        <p className="note">
          {isUserPlot
            ? 'Custom plot you drew - every figure above is recomputed live from its real shape.'
            : 'Default through-lot site (Krung Thon Buri Road to Soi Krung Thonburi 6) - positioned from a satellite screenshot, not a surveyed parcel. Draw your own above to replace it.'}{' '}
          See docs/decisions.md and PROGRESS.md for everything this tool still assumes vs. cites.
        </p>
      </div>
    </div>
  );
}

export default App;
