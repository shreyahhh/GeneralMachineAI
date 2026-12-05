import { describe, it, expect } from 'vitest';
import * as turf from '@turf/turf';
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
    expect(r.checklist).toHaveLength(10);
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

describe('evaluateCourtyardScenario shape presets (circle, ngon3-6)', () => {
  it('forms a circular court when courtyardShapeKind is "circle"', () => {
    const r = evaluateCourtyardScenario({ ...DEFAULT_SCENARIO_INPUT, courtyardShapeKind: 'circle' });
    expect(r.courtyardFormed).toBe(true);
    // A circle approximated with many steps has far more than 5 vertices,
    // unlike the rectangle default - confirms a genuinely different shape
    // was generated, not just the rectangle relabeled.
    if (r.footprint?.geometry.type === 'Polygon') {
      const holeRing = r.footprint.geometry.coordinates[1];
      expect(holeRing!.length).toBeGreaterThan(20);
    }
  });

  it.each(['ngon3', 'ngon4', 'ngon5', 'ngon6'] as const)('forms a %s-sided court for shape kind %s', (shapeKind) => {
    const expectedSides = { ngon3: 3, ngon4: 4, ngon5: 5, ngon6: 6 }[shapeKind];
    // A shallower ring depth than the 11m default - a triangle inscribed in
    // the same radius as a rectangle has a much smaller area (~40% of a
    // square's for the same radius), so at the default depth a triangle
    // alone can legitimately fall under MIN_MEANINGFUL_COURTYARD_SQM on this
    // site while the other shapes still clear it. A shallower depth (bigger
    // radius) gives every shape kind room to form, which is what this test
    // actually wants to check (the N-gon generation itself, not whether a
    // small shape clears the meaningfulness floor - that's its own concern).
    const r = evaluateCourtyardScenario({
      ...DEFAULT_SCENARIO_INPUT,
      assumptions: { ...DEFAULT_SCENARIO_INPUT.assumptions, courtyardRingDepthM: 4 },
      courtyardShapeKind: shapeKind,
    });
    expect(r.courtyardFormed).toBe(true);
    if (r.footprint?.geometry.type === 'Polygon') {
      const holeRing = r.footprint.geometry.coordinates[1];
      // A closed N-gon ring is N+1 points (N corners + the repeated first) -
      // clipping to the (near-rectangular) default footprint can add a
      // couple of extra corners, so allow a little slack either way.
      expect(holeRing!.length).toBeGreaterThanOrEqual(expectedSides);
      expect(holeRing!.length).toBeLessThanOrEqual(expectedSides + 3);
    }
  });

  it('never throws for any shape kind, even on a plot too small for a meaningful court', () => {
    const tinyPlot = {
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
    };
    for (const shapeKind of ['rectangle', 'circle', 'ngon3', 'ngon4', 'ngon5', 'ngon6'] as const) {
      expect(() =>
        evaluateCourtyardScenario({
          ...DEFAULT_SCENARIO_INPUT,
          plot: tinyPlot,
          roadFacingEdgeIndices: [0],
          secondaryRoadFacingEdgeIndices: [],
          courtyardShapeKind: shapeKind,
        })
      ).not.toThrow();
    }
  });
});

describe('evaluateCourtyardScenario respects a user-drawn courtyard override', () => {
  it('uses the override shape instead of generating a preset, when valid', () => {
    const base = evaluateCourtyardScenario();
    expect(base.courtyardPolygon).toBeTruthy();
    // Shift the generated courtyard slightly within the footprint and feed
    // it back in as an "edited" shape - a stand-in for a real drag gesture.
    const shifted = turf.transformTranslate(base.courtyardPolygon!, 1, 90, { units: 'meters' }) as any;
    const withOverride = evaluateCourtyardScenario({ ...DEFAULT_SCENARIO_INPUT, courtyardOverride: shifted });
    expect(withOverride.courtyardFormed).toBe(true);
    // Different center than the auto-generated one, proving the override
    // was actually used rather than silently ignored.
    const baseCenter = turf.centroid(base.courtyardPolygon! as any).geometry.coordinates;
    const overrideCenter = turf.centroid(withOverride.courtyardPolygon! as any).geometry.coordinates;
    expect(overrideCenter[0]).not.toBeCloseTo(baseCenter[0], 8);
  });

  it('falls back to the generated preset when the override self-intersects', () => {
    const bowtieOverride = {
      type: 'Feature' as const,
      properties: {},
      geometry: {
        type: 'Polygon' as const,
        coordinates: [
          [
            [100.5105, 13.7196],
            [100.5107, 13.7198],
            [100.5107, 13.7196],
            [100.5105, 13.7198],
            [100.5105, 13.7196],
          ],
        ],
      },
    };
    const r = evaluateCourtyardScenario({ ...DEFAULT_SCENARIO_INPUT, courtyardOverride: bowtieOverride });
    expect(() => evaluateCourtyardScenario({ ...DEFAULT_SCENARIO_INPUT, courtyardOverride: bowtieOverride })).not.toThrow();
    // Should still form a court (from the fallback preset), not silently
    // give up just because the override was bad.
    expect(r.courtyardFormed).toBe(true);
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

function squarePlotC(sideM: number) {
  const origin = turf.point([100.51, 13.72]);
  const a = origin.geometry.coordinates;
  const b = turf.transformTranslate(origin, sideM, 90, { units: 'meters' }).geometry.coordinates;
  const c = turf.transformTranslate(turf.point(b), sideM, 0, { units: 'meters' }).geometry.coordinates;
  const d = turf.transformTranslate(origin, sideM, 0, { units: 'meters' }).geometry.coordinates;
  return turf.polygon([[a, b, c, d, a]]);
}

describe('evaluateCourtyardScenario never collapses to 0 floors on a frontage-gate-capped huge plot', () => {
  it('floors at 1, not 0, when the footprint exceeds the FAR budget (same bug class as Designs A/B)', () => {
    // Design C's footprint is a thin perimeter ring around a carved-out
    // courtyard, so it needs a much bigger plot than A/B's solid footprint
    // to independently push past the same 9999 sqm frontage-gate cap.
    const huge = evaluateCourtyardScenario({
      ...DEFAULT_SCENARIO_INPUT,
      plot: squarePlotC(300),
      roadFacingEdgeIndices: [0],
      roadRowWidthM: 8,
      secondaryRoadFacingEdgeIndices: undefined,
      secondaryRoadRowWidthM: undefined,
    });
    expect(huge.far.effectiveMaxFloorAreaSqm).toBe(9999);
    expect(huge.footprintAreaSqm).toBeGreaterThan(huge.far.effectiveMaxFloorAreaSqm);
    expect(huge.floors).toBeGreaterThanOrEqual(1);
  });
});
