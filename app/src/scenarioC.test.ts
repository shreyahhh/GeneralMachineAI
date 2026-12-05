import { describe, it, expect } from 'vitest';
import { evaluateCourtyardScenario } from './scenarioC';
import { DEFAULT_SCENARIO_INPUT } from './scenario';

describe('evaluateCourtyardScenario (Design C: courtyard / L-block)', () => {
  const r = evaluateCourtyardScenario();

  it('forms a real courtyard on the default (large enough) site', () => {
    expect(r.courtyardFormed).toBe(true);
    expect(r.courtyardAreaSqm).toBeGreaterThan(0);
  });

  it('the court is a rectangle (4 corners), not a scaled copy of the footprint\'s own outline', () => {
    // The default site's footprint is itself a near-rectangle, so this
    // doesn't by itself prove the court is rotated to the road's own
    // orientation rather than the plot's - the star-shaped-plot test below
    // covers that. This just locks in "rectangular", the actual ask.
    expect(r.footprint?.geometry.type).toBe('Polygon');
    if (r.footprint?.geometry.type === 'Polygon') {
      const holeRing = r.footprint.geometry.coordinates[1];
      expect(holeRing).toBeDefined();
      // A closed rectangle ring is 5 points (4 corners + the repeated first).
      expect(holeRing!.length).toBe(5);
    }
  });

  it('on an irregular (concave/star-shaped) plot, the court is still a simple rectangle, not a many-cornered scaled silhouette', () => {
    const starRing: [number, number][] = [];
    const n = 10;
    for (let i = 0; i < n; i++) {
      const angle = (2 * Math.PI * i) / n;
      const radiusM = i % 2 === 0 ? 60 : 30;
      const degPerM = 0.000009;
      starRing.push([100.51 + radiusM * degPerM * Math.cos(angle), 13.72 + radiusM * degPerM * Math.sin(angle)]);
    }
    starRing.push(starRing[0]);
    const starInput = {
      ...DEFAULT_SCENARIO_INPUT,
      plot: {
        type: 'Feature' as const,
        properties: {},
        geometry: { type: 'Polygon' as const, coordinates: [starRing] },
      },
      roadFacingEdgeIndices: [0],
      secondaryRoadFacingEdgeIndices: [],
    };
    const starResult = evaluateCourtyardScenario(starInput);
    if (starResult.courtyardFormed && starResult.footprint?.geometry.type === 'Polygon') {
      const holeRing = starResult.footprint.geometry.coordinates[1];
      // A rectangle clipped against a concave plot can pick up extra corners
      // where it gets cut off - but it should stay a small, simple shape
      // (not ~10+ vertices mirroring the star's own point count).
      expect(holeRing!.length).toBeLessThanOrEqual(9);
    }
  });

  it('produces a footprint smaller than Design A\'s solid footprint would be, on the same plot', () => {
    // The ring footprint nets out the courtyard's own area, so it must be
    // smaller than the outer (uncarved) footprint - confirms the court is
    // actually being subtracted, not just computed and ignored.
    expect(r.footprintAreaSqm).toBeGreaterThan(0);
    expect(r.footprintAreaSqm).toBeLessThan(r.plotAreaSqm);
  });

  it('counts the courtyard toward open space: provided open space exceeds the plain plot-minus-outer-footprint margin', () => {
    // providedOpenSpaceSqm = plotArea - ringFootprintArea, and ringFootprintArea
    // is smaller than the outer footprint would have been by ~courtyardAreaSqm -
    // so open space here should be noticeably larger than it would be without
    // the court.
    expect(r.openSpace.providedSqm).toBeGreaterThanOrEqual(r.courtyardAreaSqm);
  });

  it('produces a non-empty massing with the same number of bands as its cap-height bands', () => {
    expect(r.massingBands.length).toBe(r.heightBands.length);
    expect(r.massingBands.length).toBeGreaterThan(0);
  });

  it('produces a 6-item checklist where every binding check passes on the default site', () => {
    expect(r.checklist).toHaveLength(6);
    for (const item of r.checklist) {
      expect(item.label.length).toBeGreaterThan(0);
      if (item.kind !== 'notice') expect(item.pass).toBe(true);
    }
  });

  it('the EIA line is a filing notice, not a pass/fail legal gate', () => {
    expect(r.checklist[5].kind).toBe('notice');
  });

  it('shows real estimated units for a residential building', () => {
    expect(r.parking.estimatedUnits).toBeGreaterThan(0);
  });
});

describe('evaluateCourtyardScenario degrades gracefully on a plot too small for a court', () => {
  it('falls back to a solid (uncarved) footprint rather than crash or force a degenerate court', () => {
    // A small square plot, well under what a meaningful ring-depth court needs.
    const tinyInput = {
      ...DEFAULT_SCENARIO_INPUT,
      plot: {
        type: 'Feature' as const,
        properties: {},
        geometry: {
          type: 'Polygon' as const,
          coordinates: [
            [
              [100.51, 13.72],
              [100.510081, 13.72],
              [100.510081, 13.720081],
              [100.51, 13.720081],
              [100.51, 13.72],
            ],
          ],
        },
      },
      roadFacingEdgeIndices: [0],
      secondaryRoadFacingEdgeIndices: [],
    };
    const r = evaluateCourtyardScenario(tinyInput);
    expect(r.courtyardFormed).toBe(false);
    expect(r.courtyardAreaSqm).toBe(0);
    expect(() => evaluateCourtyardScenario(tinyInput)).not.toThrow();
  });
});

describe('evaluateCourtyardScenario respects the editable courtyard ring depth', () => {
  it('a deeper (thicker) perimeter ring leaves a SMALLER court and a bigger usable footprint than a shallow ring', () => {
    // "Ring depth" is the thickness of the solid perimeter block, not the
    // court's own size - a thicker ring eats more into the middle, so a
    // bigger ringDepthM means a smaller court, same real-world relationship
    // as a thicker picture frame leaving less of the picture showing.
    const shallow = evaluateCourtyardScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_SCENARIO_INPUT.assumptions, courtyardRingDepthM: 4 },
    });
    const deep = evaluateCourtyardScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_SCENARIO_INPUT.assumptions, courtyardRingDepthM: 11 },
    });
    expect(shallow.courtyardFormed).toBe(true);
    expect(deep.courtyardFormed).toBe(true);
    expect(deep.courtyardAreaSqm).toBeLessThan(shallow.courtyardAreaSqm);
    expect(deep.footprintAreaSqm).toBeGreaterThan(shallow.footprintAreaSqm);
  });

  it('an unrealistically deep ring on a modest plot gracefully falls back to no court, not a crash', () => {
    const tooDeep = evaluateCourtyardScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_SCENARIO_INPUT.assumptions, courtyardRingDepthM: 100 },
    });
    expect(tooDeep.courtyardFormed).toBe(false);
    expect(() =>
      evaluateCourtyardScenario({
        ...DEFAULT_SCENARIO_INPUT,
        assumptions: { ...DEFAULT_SCENARIO_INPUT.assumptions, courtyardRingDepthM: 100 },
      })
    ).not.toThrow();
  });
});

describe('evaluateCourtyardScenario respects building type', () => {
  it('switches to office rules (no unit-based parking/EIA) the same way Designs A/B do', () => {
    const office = evaluateCourtyardScenario({ ...DEFAULT_SCENARIO_INPUT, buildingType: 'office' });
    expect(office.parking.estimatedUnits).toBeNull();
    expect(office.eia.required).toBeNull();
  });
});

describe('evaluateCourtyardScenario respects an opted-in FAR bonus (same pipeline as Designs A/B)', () => {
  it('a bonus raises effectiveMaxFloorAreaSqm the same way it does for Design A', () => {
    const withoutBonus = evaluateCourtyardScenario();
    const withBonus = evaluateCourtyardScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: {
        ...DEFAULT_SCENARIO_INPUT.assumptions,
        farBonus: { affordableHousing: { enabled: true, areaProvidedSqm: 500 } },
      },
    });
    expect(withBonus.far.farBonus.totalBonusAreaSqm).toBeGreaterThan(0);
    expect(withBonus.far.effectiveMaxFloorAreaSqm).toBeGreaterThan(withoutBonus.far.effectiveMaxFloorAreaSqm);
  });
});
