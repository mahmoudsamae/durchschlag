// The fake-pipeline seam for browser tests: "Prüfen" normally runs the real pipeline (core checks -> XML -> KoSIT
// -> Gotenberg -> Mustang). Playwright cannot rely on those services in CI, so the test server starts with
// DURCHSCHLAG_FAKE_PIPELINE=1 and each test picks an outcome with a cookie.
//
// Two locks, both tested (mode.test.ts):
//  - the cookie alone does nothing: without the environment variable it is never read;
//  - the variable is refused in a production deployment (DEPLOY_ENV=production): next.config.ts calls
//    assertPipelineConfig, so `next build` and `next start` fail before serving a single request.

export const FAKE_PIPELINE_ENV = 'DURCHSCHLAG_FAKE_PIPELINE';
export const FAKE_PIPELINE_COOKIE = 'durchschlag-fake-pipeline';

export const FAKE_OUTCOMES = ['pass', 'reject', 'down'] as const;
export type FakeOutcome = (typeof FAKE_OUTCOMES)[number];

type Env = Readonly<Record<string, string | undefined>>;

const fakeRequested = (env: Env): boolean => env[FAKE_PIPELINE_ENV] === '1';
const isProductionDeployment = (env: Env): boolean => env['DEPLOY_ENV'] === 'production';

/** The server runs with the fake pipeline: the review fixtures of the browser tests exist only then. */
export const fakePipelineOn = (env: Env): boolean =>
  fakeRequested(env) && !isProductionDeployment(env);

/** Throws when the fake pipeline is switched on in a production deployment. */
export function assertPipelineConfig(env: Env): void {
  if (fakeRequested(env) && isProductionDeployment(env)) {
    throw new Error(
      `${FAKE_PIPELINE_ENV}=1 is not allowed with DEPLOY_ENV=production: refusing to start.`,
    );
  }
}

/**
 * The fake outcome for this request, or undefined for the real pipeline. The cookie counts only when the server was
 * started with the fake pipeline and is not a production deployment.
 */
export function fakeOutcome(env: Env, cookie: string | undefined): FakeOutcome | undefined {
  if (!fakePipelineOn(env)) return undefined;
  return FAKE_OUTCOMES.find((o) => o === cookie);
}
