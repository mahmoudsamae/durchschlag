import { RULE_IDS } from '@durchschlag/core';
import { describe, expect, it } from 'vitest';

import { RULE_TARGETS, RULE_TEXTS, ruleText } from './rule-texts';

describe('rule texts', () => {
  it('has a German and an English text for every rule core implements, and nothing else', () => {
    for (const id of RULE_IDS) {
      const text = ruleText(id);
      expect(text, id).toBeDefined();
      expect(text?.de.length, id).toBeGreaterThan(20);
      expect(text?.en.length, id).toBeGreaterThan(20);
    }
    expect(Object.keys(RULE_TEXTS).sort()).toEqual([...RULE_IDS].sort());
  });

  it('is plain language without values or validator syntax', () => {
    for (const [id, t] of Object.entries(RULE_TEXTS)) {
      for (const s of [t.de, t.en]) {
        expect(s, id).not.toMatch(/\[|\]|Σ|undefined|NaN|\d+,\d{2}\s*€/);
        expect(s, id).toMatch(/\.$/);
      }
    }
  });

  it('words the category rules after the category', () => {
    expect(ruleText('BR-S-05')?.de).toBe(
      'Bei einer Position mit der Steuerkategorie Normalsatz (S) muss der Steuersatz größer als 0 sein.',
    );
    expect(ruleText('BR-AE-02')?.de).toContain('der Käufer muss eine USt-IdNr. (BT-48)');
    expect(ruleText('BR-E-10')?.de).toContain('braucht einen Befreiungsgrund');
    expect(ruleText('BR-S-10')?.de).toContain('darf keinen Befreiungsgrund haben');
  });

  it('does not know validator rules outside core', () => {
    expect(ruleText('PEPPOL-EN16931-R001')).toBeUndefined();
    expect(ruleText('BR-DE-21')).toBeUndefined();
    expect(ruleText('val-xsd.1')).toBeUndefined();
  });

  it('only targets known rules', () => {
    for (const id of Object.keys(RULE_TARGETS)) expect(RULE_IDS).toContain(id);
  });
});
