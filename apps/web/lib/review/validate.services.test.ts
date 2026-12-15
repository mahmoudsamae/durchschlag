import { describe, expect, it } from 'vitest';

import { DEMO_CASES } from './demo';
import { formFromDemo } from './model';
import { validateDraft } from './validate';

// Needs the local stack (KoSIT, Gotenberg, Mustang): `pnpm --filter @durchschlag/web test:services`.
// Not part of `pnpm test`, so CI does not depend on the services.

describe('validateDraft against the real pipeline', () => {
  it.each(DEMO_CASES.map((d) => [d.id, d]))(
    '%s: KoSIT, Gotenberg and Mustang accept the unedited demo',
    async (id, demo) => {
      expect(await validateDraft(id, formFromDemo(demo))).toEqual({ status: 'passed' });
    },
    60_000,
  );
});
