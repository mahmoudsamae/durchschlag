'use server';

/** The buttons of the billing fixtures do nothing: no session, no Stripe. */
export async function fixtureAction(): Promise<void> {
  await Promise.resolve();
}
