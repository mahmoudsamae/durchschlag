import { IBM_Plex_Mono, IBM_Plex_Sans, Newsreader } from 'next/font/google';

// next/font downloads the files at build time and serves them from our own origin. The browser never
// contacts Google (GDPR; LG München I, 20.01.2022, 3 O 17493/20). An e2e test checks this. See ADR-0010.
// The variable names are read by the font tokens in packages/ui (tokens.css).

export const newsreader = Newsreader({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  style: ['normal', 'italic'],
  variable: '--font-newsreader',
  display: 'swap',
});

export const plexSans = IBM_Plex_Sans({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-plex-sans',
  display: 'swap',
});

export const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600'],
  variable: '--font-plex-mono',
  display: 'swap',
});

export const fontVariables = [newsreader.variable, plexSans.variable, plexMono.variable].join(' ');
