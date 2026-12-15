import { INVOICE_STATES } from '@durchschlag/core';
import { Badge, Button, Icon, ICON_NAMES, MarginNote, Sheet, Skeleton } from '@durchschlag/ui';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';

import { ContrastTable } from './contrast-table';
import { CardDemo, FormDemo, OverlayDemo, SealDemo, StatusDemo } from './demos';
import { InvoiceTable } from './invoice-table';
import { StateTrack } from '../components/state-track';
import styles from './styleguide.module.css';
import { TokenSwatch } from './token-swatch';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('styleguide');
  return { title: t('metaTitle'), robots: { index: false, follow: false } };
}

const PALETTE = [
  '--palette-ground',
  '--palette-panel',
  '--palette-panel-sunken',
  '--palette-ink',
  '--palette-ink-muted',
  '--palette-line',
  '--palette-line-strong',
  '--palette-paper',
] as const;

const NIGHT = [
  '--palette-night',
  '--palette-night-panel',
  '--palette-night-sunken',
  '--palette-night-ink',
  '--palette-night-ink-muted',
  '--palette-night-line',
  '--palette-night-line-strong',
] as const;

const BRAND = [
  '--palette-brand',
  '--palette-brand-raised',
  '--palette-on-brand',
  '--palette-mint',
  '--palette-lime',
  '--palette-on-lime',
  '--palette-lime-ink',
  '--palette-lime-soft',
] as const;

const STATUS = [
  '--palette-danger',
  '--palette-danger-soft',
  '--palette-night-danger',
  '--palette-success',
  '--palette-success-soft',
  '--palette-night-success',
] as const;

const ROLES = [
  '--surface-page',
  '--surface-raised',
  '--surface-sunken',
  '--surface-brand',
  '--surface-sheet',
  '--text',
  '--text-muted',
  '--text-accent',
  '--text-danger',
  '--text-success',
  '--border-control',
  '--focus-ring',
  '--accent',
  '--accent-soft-bg',
] as const;

const TYPE_SCALE = [
  '--text-3xl',
  '--text-2xl',
  '--text-xl',
  '--text-lg',
  '--text-md',
  '--text-sm',
  '--text-xs',
] as const;
const SPACING = ['1', '2', '3', '4', '6', '8', '12', '16'] as const;
const SECTIONS = [
  'colors',
  'contrast',
  'type',
  'space',
  'motion',
  'icons',
  'actions',
  'forms',
  'cards',
  'sheet',
  'status',
  'track',
  'seal',
  'overlays',
  'loading',
] as const;

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={styles['section']}>
      <h2 id={`${id}-title`} className={styles['sectionTitle']}>
        {title}
      </h2>
      <div className={styles['sectionBody']}>{children}</div>
    </section>
  );
}

export default async function StyleguidePage() {
  const t = await getTranslations('styleguide');
  const status = await getTranslations('status');
  const track = await getTranslations('track');
  const stamp = await getTranslations('stamp');

  return (
    <div className={styles['page']}>
      <header className={styles['masthead']}>
        <p className={styles['kicker']}>{t('kicker')}</p>
        <h1 className={styles['title']}>{t('title')}</h1>
        <p className={styles['intro']}>{t('intro')}</p>
      </header>

      <nav aria-label={t('toc')} className={styles['toc']}>
        <ol>
          {SECTIONS.map((s, i) => (
            <li key={s}>
              <a href={`#${s}`}>
                <span className={styles['tocNumber']}>{String(i + 1).padStart(2, '0')}</span>
                {t(`sections.${s}`)}
              </a>
            </li>
          ))}
        </ol>
      </nav>

      <div className={styles['main']}>
        <Section id="colors" title={t('sections.colors')}>
          <h3 className={styles['subTitle']}>{t('colors.palette')}</h3>
          <ul className={styles['swatches']}>
            {PALETTE.map((token) => (
              <TokenSwatch key={token} token={token} />
            ))}
          </ul>
          <h3 className={styles['subTitle']}>{t('colors.night')}</h3>
          <ul className={styles['swatches']}>
            {NIGHT.map((token) => (
              <TokenSwatch key={token} token={token} />
            ))}
          </ul>
          <h3 className={styles['subTitle']}>{t('colors.brand')}</h3>
          <ul className={styles['swatches']}>
            {BRAND.map((token) => (
              <TokenSwatch key={token} token={token} />
            ))}
          </ul>
          <h3 className={styles['subTitle']}>{t('colors.status')}</h3>
          <ul className={styles['swatches']}>
            {STATUS.map((token) => (
              <TokenSwatch key={token} token={token} />
            ))}
          </ul>
          <h3 className={styles['subTitle']}>{t('colors.semantic')}</h3>
          <p className={styles['help']}>{t('colors.semanticHelp')}</p>
          <ul className={styles['swatches']}>
            {ROLES.map((token) => (
              <TokenSwatch key={token} token={token} />
            ))}
          </ul>
        </Section>

        <Section id="contrast" title={t('sections.contrast')}>
          <p className={styles['help']}>{t('contrast.help')}</p>
          <ContrastTable />
        </Section>

        <Section id="type" title={t('sections.type')}>
          <div className={styles['typeSpecimens']}>
            <div>
              <p className={styles['label']}>{t('type.sans')}</p>
              <p className={styles['specimenHeadline']}>{t('type.headline')}</p>
              <p className={styles['specimenSans']}>{t('type.body')}</p>
            </div>
            <div>
              <p className={styles['label']}>{t('type.mono')}</p>
              <p className={styles['specimenMono']}>
                <span>1.234,56</span>
                <span>111.111,11</span>
                <span>9.087,40</span>
              </p>
              <p className={styles['help']}>{t('type.tabular')}</p>
            </div>
          </div>
          <h3 className={styles['subTitle']}>{t('type.scale')}</h3>
          <ul className={styles['scale']}>
            {TYPE_SCALE.map((token) => (
              <li key={token}>
                <code className={styles['tokenName']}>{token}</code>
                <span className={styles['scaleSample']} style={{ fontSize: `var(${token})` }}>
                  {t('type.headline')}
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section id="space" title={t('sections.space')}>
          <h3 className={styles['subTitle']}>{t('space.spacing')}</h3>
          <ul className={styles['spacing']}>
            {SPACING.map((n) => (
              <li key={n}>
                <code className={styles['tokenName']}>--space-{n}</code>
                <span
                  className={styles['spacingBar']}
                  style={{ inlineSize: `var(--space-${n})` }}
                />
              </li>
            ))}
          </ul>
          <div className={styles['shapes']}>
            <Sheet padding="md" className={styles['shape']}>
              <p className={styles['label']}>{t('space.radius')}</p>
              <code className={styles['tokenName']}>--radius-sm, --radius, --radius-lg</code>
            </Sheet>
            <Sheet padding="md" className={styles['shape']}>
              <p className={styles['label']}>{t('space.shadow')}</p>
              <code className={styles['tokenName']}>--shadow-card</code>
            </Sheet>
            <Sheet padding="md" ruled className={styles['shape']}>
              <p className={styles['label']}>{t('space.grid')}</p>
              <p className={styles['help']}>{t('space.gridHelp')}</p>
            </Sheet>
            <Sheet padding="md" className={styles['shape']}>
              <p className={styles['label']}>{t('space.dots')}</p>
              <code className={styles['tokenName']}>--pattern-dot</code>
              <p className={styles['help']}>{t('space.dotsHelp')}</p>
            </Sheet>
          </div>
        </Section>

        <Section id="motion" title={t('sections.motion')}>
          <p className={styles['help']}>{t('motion.help')}</p>
          <ul className={styles['durations']}>
            {(['fast', 'base', 'slow', 'seal', 'count'] as const).map((d) => (
              <li key={d}>
                <code className={styles['tokenName']}>--duration-{d}</code>
                <span>{t(`motion.${d}`)}</span>
              </li>
            ))}
          </ul>
        </Section>

        <Section id="icons" title={t('sections.icons')}>
          <p className={styles['help']}>{t('icons.help')}</p>
          {(['regular', 'thin'] as const).map((weight) => (
            <div key={weight} className={styles['iconRow']}>
              <span className={styles['label']}>{t(`icons.${weight}`)}</span>
              <ul className={styles['icons']}>
                {ICON_NAMES.map((name) => (
                  <li key={name}>
                    <Icon name={name} weight={weight} size="lg" />
                    <code className={styles['tokenName']}>{name}</code>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </Section>

        <Section id="actions" title={t('sections.actions')}>
          <div className={styles['row']}>
            <Button variant="primary" icon={<Icon name="document" size="sm" />}>
              {t('actions.primary')}
            </Button>
            <Button variant="secondary">{t('actions.secondary')}</Button>
            <Button variant="quiet">{t('actions.quiet')}</Button>
            <Button variant="danger" icon={<Icon name="trash" size="sm" />}>
              {t('actions.danger')}
            </Button>
          </div>
          <div className={styles['row']}>
            <Button variant="primary" size="sm">
              {t('actions.small')}
            </Button>
            <Button variant="secondary" size="sm">
              {t('actions.small')}
            </Button>
            <Button variant="primary" disabled>
              {t('actions.disabled')}
            </Button>
          </div>
        </Section>

        <Section id="forms" title={t('sections.forms')}>
          <FormDemo />
        </Section>

        <Section id="cards" title={t('sections.cards')}>
          <CardDemo />
        </Section>

        <Section id="sheet" title={t('sections.sheet')}>
          <Sheet as="article" aria-label={t('sheet.caption')}>
            <InvoiceTable />
          </Sheet>
        </Section>

        <Section id="status" title={t('sections.status')}>
          <StatusDemo />
          <ul className={styles['badges']}>
            {INVOICE_STATES.map((s) => (
              <li key={s}>
                <Badge state={s} label={status(s)} />
                <code className={styles['tokenName']}>{s}</code>
              </li>
            ))}
          </ul>
        </Section>

        <Section id="track" title={t('sections.track')}>
          <p className={styles['help']}>{t('track.help')}</p>
          <ul className={styles['tracks']}>
            {[
              ...INVOICE_STATES.map((s) => ({ state: s, previous: undefined })),
              // failed has two origins; the second one is told apart by the state before it.
              { state: 'failed' as const, previous: 'reviewed' as const },
            ].map(({ state, previous }) => (
              <li key={`${state}-${previous ?? ''}`} data-track={state}>
                <code className={styles['tokenName']}>
                  {state}
                  {previous ? ` ← ${previous}` : ''}
                </code>
                <StateTrack
                  state={state}
                  previous={previous}
                  label={`${track('label')}: ${status(state)}`}
                />
              </li>
            ))}
          </ul>
        </Section>

        <Section id="seal" title={t('sections.seal')}>
          <p className={styles['help']}>{t('seal.help')}</p>
          <div className={styles['stampSheet']}>
            <SealDemo />
            <MarginNote reference={stamp('ruleRef')}>{t('seal.note')}</MarginNote>
          </div>
        </Section>

        <Section id="overlays" title={t('sections.overlays')}>
          <OverlayDemo />
        </Section>

        <Section id="loading" title={t('sections.loading')}>
          <p className={styles['help']}>{t('loading.help')}</p>
          <Sheet padding="md" className={styles['skeletons']}>
            <Skeleton width="40%" height="1.5rem" />
            <Skeleton />
            <Skeleton width="85%" />
            <Skeleton variant="block" />
          </Sheet>
        </Section>
      </div>
    </div>
  );
}
