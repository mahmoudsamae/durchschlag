'use client';

import { CONTRAST_PAIRS, contrastRatio, type ContrastPair, type Rgb } from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import styles from './styleguide.module.css';

function parseRgb(value: string): Rgb | null {
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(value);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Measures one pair in the browser, in the scheme the pair is actually painted in. */
function Row({ pair }: { pair: ContrastPair }) {
  const t = useTranslations('styleguide.contrast');
  const sample = useRef<HTMLSpanElement>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const paperOnly = !pair.schemes.includes('dark');

  useEffect(() => {
    const measure = () => {
      if (!sample.current) return;
      const style = getComputedStyle(sample.current);
      const fg = parseRgb(pair.kind === 'text' ? style.color : style.borderTopColor);
      const bg = parseRgb(style.backgroundColor);
      setRatio(fg && bg ? contrastRatio(fg, bg) : null);
    };
    measure();
    const observer = new MutationObserver(measure);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => {
      observer.disconnect();
    };
  }, [pair.kind]);

  const min = pair.kind === 'text' ? 4.5 : 3;
  return (
    <tr>
      <td className={styles['pairCell']}>
        <code className={styles['tokenName']}>{pair.fg}</code>
        <code className={styles['tokenName']}>{pair.bg}</code>
      </td>
      <td>
        {/* Paper pairs are measured on a paper surface, where the tokens resolve to their light values. */}
        <span
          ref={sample}
          data-surface={paperOnly ? 'sheet' : undefined}
          className={pair.kind === 'text' ? styles['contrastSample'] : styles['contrastSampleUi']}
          style={{
            color: `var(${pair.fg})`,
            borderColor: `var(${pair.fg})`,
            backgroundColor: `var(${pair.bg})`,
          }}
        >
          {/* A border or focus ring is not text: the UI sample is an empty framed box. */}
          {pair.kind === 'text' ? t('sampleText') : null}
        </span>
      </td>
      <td className={styles['numericCell']}>{ratio === null ? '…' : ratio.toFixed(2)}</td>
      <td className={styles['numericCell']}>{min.toFixed(1)}</td>
    </tr>
  );
}

export function ContrastTable() {
  const t = useTranslations('styleguide.contrast');
  return (
    <div className={styles['tableFrame']}>
      <table className={styles['contrastTable']}>
        <thead>
          <tr>
            <th scope="col">{t('pair')}</th>
            <th scope="col">{t('sample')}</th>
            <th scope="col" className={styles['numericCell']}>
              {t('ratio')}
            </th>
            <th scope="col" className={styles['numericCell']}>
              {t('minimum')}
            </th>
          </tr>
        </thead>
        <tbody>
          {CONTRAST_PAIRS.map((pair) => (
            <Row key={`${pair.fg}|${pair.bg}|${pair.schemes.join()}`} pair={pair} />
          ))}
        </tbody>
      </table>
    </div>
  );
}
