import type { Caller } from '../auth/context';

// Who may see the figures of the whole installation (ADR-0022): the addresses in OPERATOR_EMAILS, comma separated, and
// only with a real sign-in, which proves the address. No role of a company gives this right, and a demo never has it.
// Unset: nobody.

type Env = Readonly<Record<string, string | undefined>>;

export function isOperator(caller: Pick<Caller, 'kind' | 'email'> | null, env: Env): boolean {
  if (caller?.kind !== 'user') return false;
  const listed = (env['OPERATOR_EMAILS'] ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.includes('@'));
  return listed.includes(caller.email.toLowerCase());
}
