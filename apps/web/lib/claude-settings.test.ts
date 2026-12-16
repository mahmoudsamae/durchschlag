import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';
import { z } from 'zod';

// Guards the agent permission rules in .claude/settings.json (AGENTS.md rule 2). They are not a security
// boundary, but a rule that silently matches nothing (or everything) is worse than no rule.
//
// Matching follows https://code.claude.com/docs/en/permissions: `*` matches any text including spaces and may
// stand anywhere; a trailing ` *` that is the rule's only wildcard also matches the bare command; the legacy
// `:*` suffix means ` *` and "is only recognized at the end of a pattern". There is no escape, so a rule that
// ends in a literal colon plus `*` cannot be written. We use the space form only and forbid `:*` entirely.

const settingsSchema = z.object({
  permissions: z.object({ allow: z.array(z.string()), deny: z.array(z.string()) }),
});

const settings = settingsSchema.parse(
  JSON.parse(readFileSync(new URL('../../../.claude/settings.json', import.meta.url), 'utf8')),
);

const RULE = /^(Bash|PowerShell)\((.*)\)$/;

function shellPatterns(rules: readonly string[], tool: 'Bash' | 'PowerShell'): string[] {
  return rules.flatMap((rule) => {
    const match = RULE.exec(rule);
    return match?.[1] === tool && match[2] !== undefined ? [match[2]] : [];
  });
}

function toRegExp(pattern: string): RegExp {
  const normalized = pattern.endsWith(':*') ? `${pattern.slice(0, -2)} *` : pattern;
  const parts = normalized.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  const onlyTrailing = parts.length === 2 && parts[1] === '' && normalized.endsWith(' *');
  const body = onlyTrailing ? `${parts[0]?.slice(0, -1) ?? ''}(?: .*)?` : parts.join('.*');
  return new RegExp(`^${body}$`);
}

function matchesAny(patterns: readonly string[], command: string): boolean {
  return patterns.some((pattern) => toRegExp(pattern).test(command));
}

const deny = shellPatterns(settings.permissions.deny, 'Bash');
const allow = shellPatterns(settings.permissions.allow, 'Bash');

describe('.claude/settings.json permission rules', () => {
  it('never uses the legacy ":*" form, so it cannot be mixed with "*"', () => {
    const all = [...settings.permissions.allow, ...settings.permissions.deny];
    expect(all.filter((rule) => rule.includes(':*'))).toEqual([]);
  });

  it('has a PowerShell twin for every git and gh rule', () => {
    for (const list of [settings.permissions.allow, settings.permissions.deny]) {
      const bash = shellPatterns(list, 'Bash').filter((p) => /^(git|gh)\b/.test(p));
      expect(bash.filter((p) => !list.includes(`PowerShell(${p})`))).toEqual([]);
    }
  });

  it.each([
    'git push origin :feat/old-idea',
    'git push origin :main',
    'git push origin :refs/heads/fix/x',
    'git push origin main',
    'git push --force origin feat/x',
    'git push origin --delete feat/x',
  ])('denies %s', (command) => {
    expect(matchesAny(deny, command)).toBe(true);
  });

  it.each(['git push -u origin feat/07-design-v2', 'git push -u origin docs/readme'])(
    'allows and does not deny %s',
    (command) => {
      expect(matchesAny(allow, command)).toBe(true);
      expect(matchesAny(deny, command)).toBe(false);
    },
  );

  it('explains the old rule: "git push* :*" never matched a branch deletion', () => {
    // As the legacy suffix it reads "git push*  *" (two spaces); a literal reading needs the text ":*".
    expect(matchesAny(['git push* :*'], 'git push origin :feat/old-idea')).toBe(false);
  });
});
