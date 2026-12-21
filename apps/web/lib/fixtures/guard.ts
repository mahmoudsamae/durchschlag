import { notFound } from 'next/navigation';

// Fixture pages (/styleguide/pages/*) render the real page components with fictitious static data, so the browser
// tests can check them without a database or a sign-in. They are for development, CI and screenshots only: a
// production deployment (DEPLOY_ENV=production) answers 404, like every other test seam (see lib/pipeline/mode.ts).

type Env = Readonly<Record<string, string | undefined>>;

export function fixturesEnabled(env: Env): boolean {
  return env['DEPLOY_ENV'] !== 'production';
}

/** Call first in every fixture page. Read at request time (the page is dynamic), never baked in at build time. */
export function guardFixtures(env: Env = process.env): void {
  if (!fixturesEnabled(env)) notFound();
}
