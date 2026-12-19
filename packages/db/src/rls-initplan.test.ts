import { describe, expect, inject, it } from 'vitest';

import { asRole } from './test-support/seed.js';

// Policies must call the membership helpers with the session tenant, never with a column of the row
// (ADR-0018). A column argument is evaluated once per row and blocks an ordered index scan with LIMIT.

const env = inject('db');

const HELPERS = ['can_read', 'can_write', 'is_owner', 'member_role'] as const;

/** Argument of `helper(...)` with nested parentheses kept intact. */
function helperCalls(expression: string): { helper: string; argument: string }[] {
  const found: { helper: string; argument: string }[] = [];
  const lower = expression.toLowerCase();
  for (const helper of HELPERS) {
    let from = 0;
    for (;;) {
      const at = lower.indexOf(`${helper}(`, from);
      if (at < 0) break;
      const before = at === 0 ? '' : (lower[at - 1] ?? '');
      if (before !== '' && /[a-z0-9_]/.test(before)) {
        from = at + helper.length;
        continue;
      }
      let depth = 0;
      let end = at + helper.length;
      for (; end < expression.length; end += 1) {
        const ch = expression[end];
        if (ch === '(') depth += 1;
        else if (ch === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      found.push({
        helper,
        argument: expression.slice(at + helper.length + 1, end).trim(),
      });
      from = end + 1;
    }
  }
  return found;
}

/** True when the argument is a column (or a qualified column), not the session tenant function. */
function isColumnArgument(argument: string): boolean {
  const compact = argument.replace(/\s+/g, ' ').trim();
  if (/^(?:[a-z_][a-z0-9_]*\.)?(?:tenant_id|id)$/i.test(compact)) return true;
  if (/^\(\s*(?:[a-z_][a-z0-9_]*\.)?(?:tenant_id|id)\s*\)$/i.test(compact)) return true;
  return !/current_tenant_id\s*\(/i.test(compact);
}

describe('RLS helpers are InitPlans', () => {
  it('no policy calls can_read, can_write, is_owner or member_role with a column argument', async () => {
    const r = await asRole<{
      schemaname: string;
      tablename: string;
      policyname: string;
      qual: string | null;
      with_check: string | null;
    }>(
      env.migratorUrl,
      `SELECT schemaname, tablename, policyname, qual, with_check
         FROM pg_policies
        WHERE schemaname = 'public'
        ORDER BY tablename, policyname`,
    );
    expect(r.rows.length).toBeGreaterThan(0);

    const offenders: string[] = [];
    for (const row of r.rows) {
      for (const expression of [row.qual, row.with_check]) {
        if (expression === null) continue;
        for (const call of helperCalls(expression)) {
          if (isColumnArgument(call.argument)) {
            offenders.push(`${row.tablename}.${row.policyname}: ${call.helper}(${call.argument})`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the invoices select policy uses the session tenant in can_read', async () => {
    const r = await asRole<{ qual: string }>(
      env.migratorUrl,
      `SELECT qual FROM pg_policies
        WHERE schemaname = 'public' AND tablename = 'invoices' AND policyname = 'invoices_select'`,
    );
    const qual = r.rows[0]?.qual ?? '';
    expect(qual).toMatch(/can_read\(\s*app\.current_tenant_id\(\)\s*\)/i);
    expect(qual).not.toMatch(/can_read\(\s*tenant_id\s*\)/i);
  });
});
