import { INVOICE_STATES, TRANSITIONS } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { branches, mainLine, positionOf } from './track';

describe('state track from the core state machine', () => {
  it('follows the main line of docs/architecture.md', () => {
    expect(mainLine()).toEqual([
      'uploaded',
      'extracting',
      'extracted',
      'in_review',
      'reviewed',
      'validated',
      'finalized',
      'sent',
    ]);
  });

  it('attaches every other state to each state it is reached from', () => {
    expect(branches()).toEqual([
      { state: 'failed', from: 'extracting', back: ['extracting', 'reviewed'] },
      { state: 'failed', from: 'reviewed', back: ['extracting', 'reviewed'] },
      { state: 'validation_failed', from: 'reviewed', back: ['in_review'] },
      { state: 'cancelled', from: 'finalized', back: [] },
      { state: 'cancelled', from: 'sent', back: [] },
    ]);
  });

  it('covers every state and every transition', () => {
    const drawn = new Set([...mainLine(), ...branches().map((b) => b.state)]);
    expect([...drawn].sort()).toEqual([...INVOICE_STATES].sort());
    const main = mainLine();
    for (const t of TRANSITIONS) {
      const onLine = main.indexOf(t.to) === main.indexOf(t.from) + 1 && main.includes(t.to);
      const asBranch = branches().some(
        (b) =>
          (b.state === t.to && b.from === t.from) || (b.state === t.from && b.back.includes(t.to)),
      );
      expect(onLine || asBranch, `${t.from} -> ${t.to}`).toBe(true);
    }
  });

  it.each(INVOICE_STATES.map((s) => [s]))('places %s', (state) => {
    const p = positionOf(state);
    expect(mainLine()).toContain(p.station);
    if (p.branch) {
      // On a branch: the origin was reached, so it is done.
      expect(p.branch.state).toBe(state);
      expect(p.done).toContain(p.station);
    } else {
      expect(p.station).toBe(state);
      expect(p.done).not.toContain(state);
    }
  });

  it('marks the passed stations as done', () => {
    expect(positionOf('in_review')).toEqual({
      done: ['uploaded', 'extracting', 'extracted'],
      station: 'in_review',
      branch: undefined,
    });
    expect(positionOf('uploaded').done).toEqual([]);
    expect(positionOf('sent').done).toHaveLength(7);
  });

  it('tells the two origins of failed apart by the previous state', () => {
    expect(positionOf('failed', 'extracting').station).toBe('extracting');
    expect(positionOf('failed', 'reviewed').station).toBe('reviewed');
    expect(positionOf('failed', 'reviewed').done).toContain('reviewed');
    expect(positionOf('validation_failed', 'reviewed').branch?.back).toEqual(['in_review']);
    expect(positionOf('cancelled', 'sent').done).toContain('sent');
  });
});
