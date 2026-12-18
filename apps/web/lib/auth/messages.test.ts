import { describe, expect, it } from 'vitest';

import { NOTICES } from './guard';
import de from '../../messages/de.json';
import en from '../../messages/en.json';
import { COMPANY_FIELDS } from '../settings/company-form';

// The account and settings texts exist in both languages with the same keys, and cover every code the code can produce.

type Tree = { [key: string]: string | Tree };
const paths = (tree: Tree, prefix = ''): string[] =>
  Object.entries(tree).flatMap(([key, value]) =>
    typeof value === 'string' ? [`${prefix}${key}`] : paths(value, `${prefix}${key}.`),
  );

describe('account and settings messages', () => {
  it.each(['login', 'invite', 'onboarding', 'account', 'settings'] as const)(
    '%s has the same keys in German and English',
    (section) => {
      expect(paths(en[section] as Tree).sort()).toEqual(paths(de[section] as Tree).sort());
    },
  );

  it.each([
    ['de', de],
    ['en', en],
  ])('%s: every notice and every form field has a text', (_locale, messages) => {
    expect(Object.keys(messages.settings.notices).sort()).toEqual([...NOTICES].sort());
    expect(Object.keys(messages.settings.company.fields).sort()).toEqual(
      [...COMPANY_FIELDS].sort(),
    );
    for (const text of paths(messages.settings)) expect(text.length).toBeGreaterThan(0);
  });

  it('no text is empty', () => {
    for (const [name, messages] of [
      ['de', de],
      ['en', en],
    ] as const) {
      const walk = (tree: Tree, path: string): void => {
        for (const [key, value] of Object.entries(tree)) {
          if (typeof value === 'string')
            expect(value.trim().length, `${name} ${path}${key}`).toBeGreaterThan(0);
          else walk(value, `${path}${key}.`);
        }
      };
      for (const section of ['login', 'invite', 'onboarding', 'account', 'settings'] as const)
        walk(messages[section], `${section}.`);
    }
  });
});
