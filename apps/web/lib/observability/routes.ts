// The pages of the app as patterns, for the log: "/invoices/[id]/review" instead of the address, which can carry an id or
// (in its query, never looked at here) a sign-in token. Only words from this list ever reach the log. A test compares it
// with the folders of app/.

export const PAGE_ROUTES: readonly string[] = [
  '/',
  '/customers',
  '/customers/[id]',
  '/customers/new',
  '/demo',
  '/demo/busy',
  '/demo/prepare',
  '/incoming',
  '/incoming/[id]',
  '/incoming/new',
  '/invite',
  '/invoices',
  '/invoices/[id]',
  '/invoices/[id]/review',
  '/invoices/new',
  '/login',
  '/login/confirm',
  '/onboarding',
  '/operator',
  '/settings/billing',
  '/settings/company',
  '/settings/numbers',
  '/settings/team',
  '/settings/templates',
  '/styleguide',
  '/styleguide/pages/[page]',
  '/styleguide/review/[id]',
];

const split = (path: string): string[] => path.split('/').filter((part) => part !== '');
const PATTERNS = PAGE_ROUTES.map((route) => ({ route, parts: split(route) }))
  // A fixed word beats a placeholder: "/invoices/new" is not an invoice.
  .sort((a, b) => Number(a.route.includes('[')) - Number(b.route.includes('[')));

export function pageRoute(pathname: string): string {
  const parts = split(pathname);
  const match = PATTERNS.find(
    (p) =>
      p.parts.length === parts.length &&
      p.parts.every((part, i) => part.startsWith('[') || part === parts[i]),
  );
  return match?.route ?? 'other';
}
