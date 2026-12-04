import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Feature, Polygon } from 'geojson';
import { SITE } from './rules/constants';
import { SAMPLE_PLOT } from './data/samplePlot';
import { evaluateScenario, type ScenarioResult, type ChecklistItem } from './scenario';
import { evaluatePodiumTowerScenario, type PodiumTowerResult } from './scenarioB';
import './App.css';

const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

// Vite bundles maplibre-gl's worker module inline by default, which breaks the
// `new Worker(...)` construction at runtime in production builds. Serving the
// worker file as a static asset and pointing MapLibre at it directly fixes it.
maplibregl.setWorkerUrl(`${import.meta.env.BASE_URL}maplibre-gl-worker.mjs`);

type Design = 'A' | 'B';

interface MassingFeature {
  geometry: Feature<Polygon>;
  baseM: number;
  heightM: number;
}

function massingFeaturesFor(design: Design, a: ScenarioResult, b: PodiumTowerResult): MassingFeature[] {
  if (design === 'A') {
    return a.footprint ? [{ geometry: a.footprint, baseM: 0, heightM: a.heightM }] : [];
  }
  const features: MassingFeature[] = [];
  if (b.podiumFootprint) features.push({ geometry: b.podiumFootprint, baseM: 0, heightM: b.podiumHeightM });
  if (b.towerFootprint)
    features.push({ geometry: b.towerFootprint, baseM: b.podiumHeightM, heightM: b.totalHeightM });
  return features;
}

function statsFor(design: Design, a: ScenarioResult, b: PodiumTowerResult) {
  if (design === 'A') {
    return [
      { label: 'Footprint', value: `${a.footprintAreaSqm.toFixed(0)} sqm` },
      { label: 'Floors', value: `${a.floors}` },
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

function App() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [design, setDesign] = useState<Design>('A');
  const [scenarioA] = useState<ScenarioResult>(() => evaluateScenario());
  const [scenarioB] = useState<PodiumTowerResult>(() => evaluatePodiumTowerScenario());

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
      map.addSource('plot', { type: 'geojson', data: SAMPLE_PLOT });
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
    });

    return () => {
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const apply = () => {
      const source = map.getSource('envelope') as maplibregl.GeoJSONSource | undefined;
      if (!source) return;
      const massings = massingFeaturesFor(design, scenarioA, scenarioB);
      source.setData({
        type: 'FeatureCollection',
        features: massings.map((m) => ({
          ...m.geometry,
          properties: { baseM: m.baseM, topM: m.heightM },
        })) as any,
      });
    };
    if (map.isStyleLoaded()) apply();
    else map.once('load', apply);
  }, [design, scenarioA, scenarioB]);

  const stats = statsFor(design, scenarioA, scenarioB);
  const checklist = checklistFor(design, scenarioA, scenarioB);
  const plotAreaSqm = design === 'A' ? scenarioA.plotAreaSqm : scenarioB.plotAreaSqm;

  return (
    <div className="app-root">
      <div ref={mapContainerRef} className="map-container" />
      <div className="panel">
        <h1>Krung Thon Buri Road — Y.8 feasibility</h1>
        <p className="subtitle">
          Zone Y.8 (brown) · plot {plotAreaSqm.toFixed(0)} sqm · road ROW {SITE.roadRowWidthM} m
        </p>

        <div className="design-toggle">
          <button className={design === 'A' ? 'active' : ''} onClick={() => setDesign('A')}>
            Design A — slim tower
          </button>
          <button className={design === 'B' ? 'active' : ''} onClick={() => setDesign('B')}>
            Design B — podium + tower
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
          {checklist.map((item, i) => (
            <li key={i} className={item.pass ? 'pass' : 'fail'}>
              <span className="icon">{item.pass ? '✓' : '✗'}</span>
              <div>
                <div className="label">{item.label}</div>
                <div className="detail">{item.detail}</div>
              </div>
            </li>
          ))}
        </ul>

        <p className="note">
          Placeholder plot shape (not yet user-drawn). See PROGRESS.md for known limitations.
        </p>
      </div>
    </div>
  );
}

export default App;
