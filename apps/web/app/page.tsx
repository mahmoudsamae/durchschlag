import { Icon } from '@durchschlag/ui';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';

import { DEMO_CASES } from '../lib/review/demo';
import styles from './home.module.css';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('home');
  return { title: t('metaTitle') };
}

export default async function Page() {
  const t = await getTranslations('home');
  return (
    <div className={styles['page']}>
      <p className={styles['kicker']}>{t('kicker')}</p>
      <h1 className={styles['title']}>{t('title')}</h1>
      <p className={styles['intro']}>{t('intro')}</p>
      <ul className={styles['demos']}>
        {DEMO_CASES.map((demo) => (
          <li key={demo.id}>
            <Link href={`/demo/review/${demo.id}`} className={styles['demo']}>
              <span className={styles['demoIcon']}>
                <Icon name="invoice" size="md" />
              </span>
              <span className={styles['demoName']}>{demo.master.seller.name}</span>
              <span className={styles['demoAction']}>
                {t('open')}
                <Icon name="arrowRight" size="sm" />
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
