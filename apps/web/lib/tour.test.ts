import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { reviewPane, tourSteps } from '../app/components/tour/steps';
import { legalNote } from '../content/legal-notes';
import de from '../messages/de.json';
import en from '../messages/en.json';

const steps = tourSteps({ start: '/', review: '/r', invoice: '/i', incoming: '/e' });
const APP = join(import.meta.dirname, '..', 'app');
const sources = readdirSync(APP, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.tsx'))
  .map((f) => readFileSync(join(APP, f), 'utf8'))
  .join('\n');

describe('the guided tour', () => {
  it('has seven steps in the order of the work', () => {
    expect(steps.map((s) => [s.id, s.href])).toEqual([
      ['upload', '/'],
      ['why', '/r'],
      ['check', '/r'],
      ['xray', '/r'],
      ['number', '/i'],
      ['files', '/i'],
      ['incoming', '/e'],
    ]);
  });

  it('points only at marks that exist in the app', () => {
    for (const step of steps)
      for (const target of step.targets) {
        const mark = /^\[data-tour="([\w-]+)"\]$/.exec(target)?.[1];
        if (mark) expect(sources, target).toContain(`data-tour="${mark}"`);
        else expect(sources, target).toContain('data-why={id}');
      }
  });

  it('says in one sentence each what a step does and why it matters, in both languages', () => {
    for (const messages of [de, en])
      for (const step of steps) {
        const text = messages.tour.steps[step.id];
        for (const sentence of [text.what, text.why]) {
          expect(sentence.length, sentence).toBeLessThanOrEqual(150);
          expect(sentence.match(/[.!?](\s|$)/g), sentence).toHaveLength(1);
        }
      }
  });

  it('links only legal notes that were checked', () => {
    const linked = steps.flatMap((s) => (s.note ? [s.note] : []));
    expect(linked).toEqual(['einvoice-obligation', 'delivery-date', 'invoice-number', 'retention']);
    for (const id of linked) expect(legalNote(id), id).toBeDefined();
  });

  it('opens the pane of the review a step needs, and none for the others', () => {
    expect(steps.map((s) => reviewPane(s.id))).toEqual([
      null,
      'fields',
      'fields',
      'original',
      null,
      null,
      null,
    ]);
    expect(reviewPane(null)).toBeNull();
  });
});
