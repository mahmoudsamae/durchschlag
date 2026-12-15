import { Geist, Geist_Mono } from 'next/font/google';

// next/font downloads the files at build time and serves them from our own origin. The browser never
// contacts Google (GDPR; LG München I, 20.01.2022, 3 O 17493/20). An e2e test checks this. See ADR-0011.
// The variable names are read by the font tokens in packages/ui (tokens.css). Both are variable fonts,
// so one file per family covers every weight.

export const geist = Geist({
  subsets: ['latin'],
  variable: '--font-geist',
  display: 'swap',
});

export const geistMono = Geist_Mono({
  subsets: ['latin'],
  variable: '--font-geist-mono',
  display: 'swap',
});

export const fontVariables = [geist.variable, geistMono.variable].join(' ');
