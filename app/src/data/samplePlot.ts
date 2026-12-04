import type { Feature, Polygon } from 'geojson';

/**
 * Example plot near Krung Thon Buri Road, Khlong San - an irregular pentagon
 * (not a rectangle, per the brief), ~2285 sqm. Generated with turf geodesic
 * translation from a reference point so real-world edge lengths are accurate.
 * This is a placeholder shape for the v1 pipeline, not a surveyed parcel -
 * swap for a user-drawn polygon once the plot-drawing UI lands.
 */
export const SAMPLE_PLOT: Feature<Polygon> = {
  type: 'Feature',
  properties: {},
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [100.5106, 13.7188],
        [100.5110165785859, 13.7188],
        [100.51106286509548, 13.719114762127303],
        [100.51097029207631, 13.719294626200048],
        [100.51064628650954, 13.719231673774587],
        [100.5106, 13.7188],
      ],
    ],
  },
};

/** Which edges (by index, edge i = ring[i] -> ring[i+1]) front the public road
 * vs. a neighboring private lot. Edges 2 and 3 face north toward Krung Thon
 * Buri Road; edges 0, 1, 4 face neighboring plots. */
export const ROAD_FACING_EDGE_INDICES = [2, 3];
export const NEIGHBOR_FACING_EDGE_INDICES = [0, 1, 4];
