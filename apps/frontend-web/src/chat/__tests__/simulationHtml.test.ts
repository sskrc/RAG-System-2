import { describe, expect, it } from 'vitest';
import { checkSimulationHtml, SIMULATION_MAX_CHARS } from '../useSimulationHtml';
import { chatSource } from './chatSource';

// The page a design (or an old conversation's simulation) runs is at most what the tools may write
// (design_create, `harness/src/design_page.rs`). The frame that runs it, and
// the policy that frames it, are the app's (the web app's `simulationFrame`
// test).

describe('the simulation page', () => {
    it('is held to the tool\'s limit', () => {
        expect(chatSource('harness/src/design_page.rs')).toContain(`PAGE_MAX_BYTES: usize = ${SIMULATION_MAX_CHARS / 1024} * 1024`);
    });
});

describe('checkSimulationHtml', () => {
    it('takes a page within the limit and refuses the rest', () => {
        expect(checkSimulationHtml('<p>x</p>')).toEqual({ status: 'ready', html: '<p>x</p>' });
        expect(checkSimulationHtml('a'.repeat(SIMULATION_MAX_CHARS))).toMatchObject({ status: 'ready' });
        expect(checkSimulationHtml('a'.repeat(SIMULATION_MAX_CHARS + 1))).toEqual({ status: 'error' });
        expect(checkSimulationHtml('')).toEqual({ status: 'error' });
        expect(checkSimulationHtml(null)).toEqual({ status: 'error' });
    });
});
