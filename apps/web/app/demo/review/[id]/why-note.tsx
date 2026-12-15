'use client';

import { useLocale, useTranslations } from 'next-intl';
import { useId, useState, type ReactNode } from 'react';

import { legalNote, type LegalNoteId } from '../../../../content/legal-notes';
import styles from './review.module.css';

// "Warum?": a disclosure button and the note it opens. Content comes from content/legal-notes.ts only; a note that
// is not verified does not render at all (legalNote returns undefined).

export function useWhy(id: LegalNoteId, topic: string): { button: ReactNode; note: ReactNode } {
  const t = useTranslations('review.why');
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const noteId = useId();
  const note = legalNote(id);
  if (!note) return { button: null, note: null };

  const [y, m, d] = note.stand.split('-');
  const stand = locale === 'de' ? `${d ?? ''}.${m ?? ''}.${y ?? ''}` : note.stand;

  return {
    button: (
      <button
        type="button"
        className={styles['why']}
        aria-expanded={open}
        aria-controls={noteId}
        aria-label={t('labelFor', { topic })}
        data-why={id}
        onClick={() => {
          setOpen((o) => !o);
        }}
      >
        {t('label')}
      </button>
    ),
    note: open ? (
      <span id={noteId} className={styles['whyNote']} data-note={id}>
        <span className={styles['whyText']}>{note.text[locale === 'en' ? 'en' : 'de']}</span>
        <span className={styles['whyMeta']}>
          {t('source')}:{' '}
          <a href={note.url} target="_blank" rel="noopener noreferrer">
            {note.norm}
          </a>{' '}
          · {t('stand', { date: stand })}
        </span>
        <span className={styles['whyMeta']}>{t('disclaimer')}</span>
      </span>
    ) : null,
  };
}

/** A read-only row (term, value) with an optional "Warum?" note. */
export function InfoRow({
  id,
  term,
  why,
  children,
}: {
  readonly id?: string;
  readonly term: string;
  readonly why?: LegalNoteId;
  readonly children: ReactNode;
}) {
  return (
    <div className={styles['infoRow']} id={id} tabIndex={id ? -1 : undefined}>
      <WhyTerm term={term} why={why} />
      <dd className={styles['infoValue']}>{children}</dd>
    </div>
  );
}

function WhyTerm({ term, why }: { readonly term: string; readonly why: LegalNoteId | undefined }) {
  // Hooks need a stable call order, so a row without a note still calls useWhy with a placeholder and drops it.
  const w = useWhy(why ?? 'issue-date', term);
  return (
    <dt className={styles['infoTerm']}>
      <span className={styles['labelRow']}>
        {term}
        {why ? w.button : null}
      </span>
      {why ? w.note : null}
    </dt>
  );
}
