import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

// AGENTS.md: every local port is bound to 127.0.0.1. Without --hostname Next.js listens on every interface, and anyone
// in the same network could open the development app. The deployment brings its own command.

const { scripts } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { scripts: Record<string, string> };

describe('the local start commands', () => {
  it.each(['dev', 'start'])('`%s` listens on this machine only', (name) => {
    expect(scripts[name]).toMatch(/\bnext (?:dev|start) --hostname 127\.0\.0\.1 /);
  });

  it('no other script starts a server without it', () => {
    for (const [name, command] of Object.entries(scripts))
      for (const part of command.split('&&'))
        if (/\bnext (?:dev|start)\b/.test(part))
          expect(part, name).toContain('--hostname 127.0.0.1');
  });
});
