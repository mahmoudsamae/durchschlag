import type { ValidationFinding } from '@durchschlag/core';

import { ruleText } from '../review/rule-texts';

// A stored finding as words for the person (ADR-0017): the plain-German sentence of core or of our rule registry,
// else the validator's own words as a secondary technical note. The rule id is always kept, for the support mail.

export interface FindingView {
  readonly ruleId: string;
  readonly text: string | undefined;
  readonly technical: string | undefined;
  /** Form path of the field that fixes it, when known. */
  readonly target: string | undefined;
}

export function findingView(f: ValidationFinding, locale: 'de' | 'en'): FindingView {
  const known = f.message ?? ruleText(f.ruleId);
  return {
    ruleId: f.ruleId,
    text: known?.[locale],
    technical: known ? undefined : f.technical,
    target: f.target,
  };
}
