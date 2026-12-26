import { describe, expect, it } from 'vitest';

import de from '../../messages/de.json';
import en from '../../messages/en.json';
import { INCOMING_FIELDS, incomingFieldLabel } from './field-label';

describe('incomingFieldLabel', () => {
  it('splits a path into field, group and number', () => {
    expect(incomingFieldLabel('totals.payable')).toEqual({ field: 'payable', group: null, n: 1 });
    expect(incomingFieldLabel('lines[2].netAmount')).toEqual({
      field: 'netAmount',
      group: 'line',
      n: 3,
    });
    expect(incomingFieldLabel('vatGroups[0].tax')).toMatchObject({ group: 'vatGroup', n: 1 });
    expect(incomingFieldLabel('seller.name')).toMatchObject({ field: 'name', group: 'seller' });
    expect(incomingFieldLabel('IncludedNote').field).toBeNull();
  });

  it('has a German and an English label for every field', () => {
    for (const messages of [de, en]) {
      expect(Object.keys(messages.incoming.field).sort()).toEqual([...INCOMING_FIELDS].sort());
    }
  });
});
