import { describe, expect, it } from 'vitest';

import { assertPipelineConfig, FAKE_OUTCOMES, FAKE_PIPELINE_ENV, fakeOutcome } from './mode';

describe('fake pipeline seam', () => {
  it.each(FAKE_OUTCOMES)('the cookie alone never activates it (%s)', (cookie) => {
    expect(fakeOutcome({}, cookie)).toBeUndefined();
    expect(fakeOutcome({ [FAKE_PIPELINE_ENV]: '0' }, cookie)).toBeUndefined();
    expect(fakeOutcome({ [FAKE_PIPELINE_ENV]: 'true' }, cookie)).toBeUndefined();
    expect(fakeOutcome({ NODE_ENV: 'production' }, cookie)).toBeUndefined();
  });

  it('is inactive in a production deployment even with the variable set', () => {
    expect(fakeOutcome({ [FAKE_PIPELINE_ENV]: '1', DEPLOY_ENV: 'production' }, 'pass')).toBe(
      undefined,
    );
  });

  it('with the variable, the cookie picks the outcome; anything else means the real pipeline', () => {
    const env = { [FAKE_PIPELINE_ENV]: '1' };
    expect(fakeOutcome(env, 'pass')).toBe('pass');
    expect(fakeOutcome(env, 'reject')).toBe('reject');
    expect(fakeOutcome(env, 'down')).toBe('down');
    expect(fakeOutcome(env, undefined)).toBeUndefined();
    expect(fakeOutcome(env, 'PASS')).toBeUndefined();
  });

  it('refuses to start with the variable in a production deployment', () => {
    expect(() => {
      assertPipelineConfig({ [FAKE_PIPELINE_ENV]: '1', DEPLOY_ENV: 'production' });
    }).toThrow(/refusing to start/);
    expect(() => {
      assertPipelineConfig({ [FAKE_PIPELINE_ENV]: '1' });
    }).not.toThrow();
    expect(() => {
      assertPipelineConfig({ DEPLOY_ENV: 'production' });
    }).not.toThrow();
  });
});
