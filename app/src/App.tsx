import { useEffect, useRef, useState } from 'react';
import * as maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { SITE } from './rules/constants';
import { SAMPLE_PLOT } from './data/samplePlot';
import { evaluateScenario, type ScenarioResult } from './scenario';
import './App.css';

const OPENFREEMAP_STYLE = 'https://tiles.openfreemap.org/styles/liberty';

// Vite bundles maplibre-gl's worker module inline by default, which breaks the
// `new Worker(...)` construction at runtime in production builds. Serving the
// worker file as a static asset and pointing MapLibre at it directly fixes it.
maplibregl.setWorkerUrl(`${import.meta.env.BASE_URL}maplibre-gl-worker.mjs`);

function envelopeFeature(scenario: ScenarioResult) {
  if (!scenario.footprint) return null;
  return {
    ...scenario.footprint,
    properties: { heightM: scenario.heightM },
  };
}

function App() {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [scenario] = useState<ScenarioResult>(() => evaluateScenario());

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

      const envelope = envelopeFeature(scenario);
      if (envelope) {
        map.addSource('envelope', {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [envelope as any] },
        });
        map.addLayer({
          id: 'envelope-extrusion',
          type: 'fill-extrusion',
          source: 'envelope',
          paint: {
            'fill-extrusion-color': '#2b6cb0',
            'fill-extrusion-height': ['get', 'heightM'],
            'fill-extrusion-base': 0,
            'fill-extrusion-opacity': 0.85,
          },
        });
      }
    });

    return () => {
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="app-root">
      <div ref={mapContainerRef} className="map-container" />
      <div className="panel">
        <h1>Krung Thon Buri Road — Y.8 feasibility</h1>
        <p className="subtitle">
          Zone Y.8 (brown) · plot {scenario.plotAreaSqm.toFixed(0)} sqm · road ROW{' '}
          {SITE.roadRowWidthM} m
        </p>

        <div className="stats">
          <div className="stat">
            <span className="stat-label">Footprint</span>
            <span className="stat-value">{scenario.footprintAreaSqm.toFixed(0)} sqm</span>
          </div>
          <div className="stat">
            <span className="stat-label">Floors</span>
            <span className="stat-value">{scenario.floors}</span>
          </div>
          <div className="stat">
            <span className="stat-label">Height</span>
            <span className="stat-value">{scenario.heightM.toFixed(1)} m</span>
          </div>
          <div className="stat">
            <span className="stat-label">Total floor area</span>
            <span className="stat-value">{scenario.totalFloorAreaSqm.toFixed(0)} sqm</span>
          </div>
        </div>

        <h2>Pass / fail checklist</h2>
        <ul className="checklist">
          {scenario.checklist.map((item, i) => (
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
