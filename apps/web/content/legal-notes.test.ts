import { describe, expect, it } from 'vitest';

import { LEGAL_NOTES, legalNote, shownNotes } from './legal-notes';

const OFFICIAL_HOSTS = new Set(['www.gesetze-im-internet.de']);
// Rules of the XRechnung standard (kind: 'format') are published by KoSIT in this repository.
const FORMAT_SOURCE = 'https://github.com/itplr-kosit/xrechnung-schematron/';

describe('legal notes', () => {
  it('shows about ten notes', () => {
    expect(shownNotes().length).toBeGreaterThanOrEqual(10);
  });

  it.each(shownNotes().map((n) => [n.id, n]))(
    '%s has an official https source, a Stand date and both languages',
    (_id, note) => {
      const url = new URL(note.url);
      expect(url.protocol).toBe('https:');
      if (note.kind === 'format') {
        expect(note.url.startsWith(FORMAT_SOURCE)).toBe(true);
        expect(note.norm).toMatch(/^BR-DE-\d+/);
      } else {
        expect(OFFICIAL_HOSTS).toContain(url.host);
        expect(note.norm).toMatch(/^§ \d+[a-z]? /);
      }
      expect(note.stand).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(note.stand))).toBe(false);
      expect(note.text.de.trim().length).toBeGreaterThan(20);
      expect(note.text.en.trim().length).toBeGreaterThan(20);
      // One or two sentences each, no exclamation marks (tech-decisions.md, voice).
      for (const text of [note.text.de, note.text.en]) {
        // A sentence ends after a word of two or more characters, so "z. B." does not count as an end.
        expect(text.split(/(?<=[^\s.]{2}\.)\s+(?=[A-ZÄÖÜ])/).length).toBeLessThanOrEqual(2);
        expect(text).not.toContain('!');
      }
    },
  );

  it('never shows an unverified note', () => {
    const hidden = LEGAL_NOTES.filter((n) => !n.verified);
    expect(hidden.length).toBeGreaterThan(0);
    for (const n of hidden) {
      expect(shownNotes()).not.toContain(n);
      expect(legalNote(n.id)).toBeUndefined();
    }
    for (const n of shownNotes()) {
      expect(JSON.stringify(n)).not.toContain('[VERIFY]');
    }
  });

  it('has unique ids', () => {
    expect(new Set(LEGAL_NOTES.map((n) => n.id)).size).toBe(LEGAL_NOTES.length);
  });
});
