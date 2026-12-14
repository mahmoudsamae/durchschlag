import { describe, expect, it } from 'vitest';

import { SITE_NAME } from './site';

describe('@durchschlag/web', () => {
  it('names the site Durchschlag', () => {
    expect(SITE_NAME).toBe('Durchschlag');
  });
});
