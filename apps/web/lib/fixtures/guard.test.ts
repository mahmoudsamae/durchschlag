import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

const notFound = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  }),
);
vi.mock('next/navigation', () => ({ notFound }));

import { fixturesEnabled, guardFixtures } from './guard';

describe('fixture pages (/styleguide/pages)', () => {
  it('are on in development, CI and a local `next start`', () => {
    expect(fixturesEnabled({})).toBe(true);
    expect(fixturesEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(fixturesEnabled({ DEPLOY_ENV: 'staging' })).toBe(true);
  });

  it('answer 404 with DEPLOY_ENV=production', () => {
    expect(fixturesEnabled({ DEPLOY_ENV: 'production' })).toBe(false);
    expect(() => {
      guardFixtures({ DEPLOY_ENV: 'production' });
    }).toThrow('404');
    expect(notFound).toHaveBeenCalledOnce();
  });

  it('do nothing outside production', () => {
    notFound.mockClear();
    guardFixtures({});
    expect(notFound).not.toHaveBeenCalled();
  });

  it('are guarded in every route file under app/styleguide/pages, and read at request time', () => {
    const root = join(import.meta.dirname, '..', '..', 'app', 'styleguide', 'pages');
    const routes = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) return routes(path);
        return /^(page|route|layout)\.tsx?$/.test(entry.name) ? [path] : [];
      });
    const files = routes(root);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).toContain('guardFixtures()');
      // Dynamic, so DEPLOY_ENV is read when the request arrives, not frozen into the build.
      expect(source, file).toContain("export const dynamic = 'force-dynamic'");
    }
  });
});
