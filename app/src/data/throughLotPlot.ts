import type { Feature, Polygon } from 'geojson';

/**
 * New default site (2026-12-04): a through lot between Krung Thon Buri Road
 * (main road, north edge) and Soi Krung Thonburi 6 (south edge) - replacing
 * the earlier single-frontage pentagon. 40m wide x 57m deep (~2280 sqm,
 * similar scale to the old default site). Generated with turf geodesic
 * translation from SITE's reference point so real-world edge lengths are
 * accurate. Still a placeholder shape/position, not a surveyed parcel - the
 * exact position is a judgment call made from a satellite screenshot, not
 * cadastral data. See docs/decisions.md.
 *
 * Ring order: NW -> NE -> SE -> SW, so:
 *   edge 0 (NW->NE) = north = fronts Krung Thon Buri Road (the main road)
 *   edge 1 (NE->SE) = east = neighbor
 *   edge 2 (SE->SW) = south = fronts Soi Krung Thonburi 6 (the soi)
 *   edge 3 (SW->NW) = west = neighbor
 */
export const THROUGH_LOT_PLOT: Feature<Polygon> = {
  type: 'Feature',
  properties: {},
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [100.51041485312862, 13.71985630630366],
        [100.51078514687151, 13.71985630630366],
        [100.51078514646713, 13.719343693696338],
        [100.510414853533, 13.719343693696338],
        [100.51041485312862, 13.71985630630366],
      ],
    ],
  },
};

/** The main road (Krung Thon Buri Road) - edge 0, the north edge. */
export const MAIN_ROAD_FACING_EDGE_INDICES = [0];
/** The soi (Soi Krung Thonburi 6) - edge 2, the south edge. */
export const SOI_FACING_EDGE_INDICES = [2];
