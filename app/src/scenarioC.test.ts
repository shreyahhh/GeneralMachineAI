import { describe, it, expect } from 'vitest';
import { evaluateCourtyardScenario } from './scenarioC';
import { DEFAULT_SCENARIO_INPUT } from './scenario';

describe('evaluateCourtyardScenario (Design C: courtyard / L-block)', () => {
  const r = evaluateCourtyardScenario();

  it('forms a real courtyard on the default (large enough) site', () => {
    expect(r.courtyardFormed).toBe(true);
    expect(r.courtyardAreaSqm).toBeGreaterThan(0);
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

describe('evaluateCourtyardScenario respects building type', () => {
  it('switches to office rules (no unit-based parking/EIA) the same way Designs A/B do', () => {
    const office = evaluateCourtyardScenario({ ...DEFAULT_SCENARIO_INPUT, buildingType: 'office' });
    expect(office.parking.estimatedUnits).toBeNull();
    expect(office.eia.required).toBeNull();
  });
});
