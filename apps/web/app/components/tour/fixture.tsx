'use client';

import { useEffect } from 'react';

import { type TourSource, useTour } from './tour';

// For /styleguide/pages/tour only: the tour over fixture pages, without a database and a sign-in. There is no fixture
// of a finalized invoice, so steps 5 and 6 also show what a company without an example sees.

const FIXTURE: TourSource = {
  pages: () =>
    Promise.resolve({
      start: '/styleguide/pages/tour',
      review: '/styleguide/review/baeckerei',
      invoice: null,
      incoming: '/styleguide/pages/incoming-bank',
    }),
  finish: () => Promise.resolve(),
};

export function TourFixture() {
  const { register } = useTour();
  useEffect(() => register(FIXTURE), [register]);
  return null;
}
