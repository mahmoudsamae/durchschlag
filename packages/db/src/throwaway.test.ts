import { describe, expect, it } from 'vitest';

import {
  STALE_AFTER_MS,
  staleThrowaways,
  THROWAWAY_NAME,
  throwawayName,
} from './test-support/throwaway.js';

// The name filter that decides which databases the test setup may drop. Pure: no database needed.
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);
const hours = (h: number) => h * 60 * 60 * 1000;

describe('throwaway database names', () => {
  it('carry their creation time and match the filter', () => {
    const name = throwawayName('test', NOW);
    expect(name).toMatch(THROWAWAY_NAME);
    expect(name.length).toBeLessThanOrEqual(63);
    expect(throwawayName('mig', NOW)).toMatch(/^durchschlag_mig_/);
  });

  it('drops only throwaway names older than an hour', () => {
    const old = throwawayName('test', NOW - hours(2));
    const oldMig = throwawayName('mig', NOW - hours(25));
    const fresh = throwawayName('test', NOW - hours(0.5));
    const edge = throwawayName('test', NOW - STALE_AFTER_MS);
    expect(staleThrowaways([old, oldMig, fresh, edge], NOW)).toEqual([old, oldMig]);
  });

  it('never matches the development database or anything else', () => {
    const others = [
      'durchschlag',
      'postgres',
      'template1',
      'durchschlag_prod',
      'durchschlag_test',
      'durchschlag_test_1cf040580b51', // old format: age unknown, never dropped
      'durchschlag_demo_mj8z7k2a_1cf040580b51',
      'DURCHSCHLAG_TEST_mj8z7k2a_1cf040580b51',
      'xdurchschlag_test_mj8z7k2a_1cf040580b51',
      'durchschlag_test_mj8z7k2a_1cf040580b51; DROP DATABASE durchschlag',
    ];
    expect(staleThrowaways(others, NOW + hours(1_000_000))).toEqual([]);
  });

  it('a name from the future is not stale', () => {
    expect(staleThrowaways([throwawayName('test', NOW + hours(5))], NOW)).toEqual([]);
  });
});
