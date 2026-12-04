import type { Feature, Polygon } from 'geojson';

/**
 * A second example plot - a corner-lot quadrilateral fronting two roads
 * (edges 0 and 1), ~1748 sqm. Used to prove the rules+geometry pipeline
 * generalizes beyond the single hardcoded pentagon in samplePlot.ts, ahead
 * of a real plot-drawing UI.
 */
export const SAMPLE_PLOT_CORNER: Feature<Polygon> = {
  type: 'Feature',
  properties: {},
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [100.5115, 13.7175],
        [100.51185177552418, 13.717500000000001],
        [100.51185177552418, 13.717877714552765],
        [100.51150000000007, 13.717949660181864],
        [100.5115, 13.7175],
      ],
    ],
  },
};

/** Edges 0 (south) and 1 (east) front public roads; 2 and 3 face neighbors. */
export const CORNER_ROAD_FACING_EDGE_INDICES = [0, 1];
