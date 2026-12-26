'use client';

import {
  formatDateText,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  Field,
  Table,
  TableCell,
  TableHeaderCell,
  TextInput,
  type DateLocale,
} from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';

import {
  applyCustomer,
  compareCustomer,
  type CustomerChoice,
  preselected,
  type Proposal,
  type ProposalPath,
} from '../../../../lib/review/customer';
import type { ReviewForm } from '../../../../lib/review/model';
import styles from './review.module.css';
import type { ReviewActions } from './review-actions';

// The customer register in the review (ADR-0020): pick a customer, see every difference side by side, choose, and only
// then "Übernehmen". A matching customer is suggested, never applied.

const SEARCH_DEBOUNCE_MS = 250;

export function CustomerPanel({
  form,
  search,
  locale,
  linked,
  suggestion,
  disabled,
  onApply,
  onUnlink,
}: {
  readonly form: ReviewForm;
  readonly search: NonNullable<ReviewActions['customers']>['search'];
  readonly locale: DateLocale;
  /** The customer the form is linked to. */
  readonly linked: CustomerChoice | undefined;
  readonly suggestion: CustomerChoice | undefined;
  readonly disabled: boolean;
  readonly onApply: (
    next: ReviewForm,
    customer: CustomerChoice,
    take: ReadonlySet<ProposalPath>,
  ) => void;
  readonly onUnlink: () => void;
}) {
  const t = useTranslations('review.customer');
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<CustomerChoice>();
  const [take, setTake] = useState<ReadonlySet<ProposalPath>>(new Set());
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<readonly CustomerChoice[]>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open || chosen) return;
    let stale = false;
    const timer = setTimeout(() => {
      search(query).then(
        (r) => {
          if (stale) return;
          setFailed('status' in r);
          setFound('status' in r ? [] : r);
        },
        () => {
          if (!stale) setFailed(true);
        },
      );
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [open, chosen, query, search]);

  const compare = (customer: CustomerChoice): void => {
    setChosen(customer);
    setTake(preselected(compareCustomer(form, customer)));
    setOpen(true);
  };
  const pick = (): void => {
    setChosen(undefined);
    setQuery('');
    setFound(undefined);
    setOpen(true);
  };

  const proposals = chosen ? compareCustomer(form, chosen) : [];
  const takeable = proposals.filter((p) => p.register !== '');

  const shown = (p: Proposal, value: string): string => {
    if (value === '') return '—';
    if (p.path === 'dueDate') return formatDateText(value, locale);
    if (p.path === 'skonto') {
      return value
        .split(';')
        .map((level) => {
          const [days = '', percent = ''] = level.split('/');
          return t('skontoLevel', { days: Number(days), percent });
        })
        .join(', ');
    }
    if (p.path === 'xrechnung')
      return t(`format.${value === 'xrechnung' ? 'xrechnung' : 'zugferd'}`);
    return value;
  };
  const label = (path: ProposalPath): string =>
    t(`fields.${path.startsWith('buyer.') ? path.slice('buyer.'.length) : path}` as 'fields.name');

  return (
    <div className={styles['customer']} data-testid="customer-panel">
      <div className={styles['customerRow']}>
        <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={pick}>
          {linked ? t('change') : t('pick')}
        </Button>
        {linked ? (
          <>
            <span className={styles['hint']} data-testid="customer-linked">
              {t('linked', { name: linked.name })}
            </span>
            <Button
              type="button"
              size="sm"
              variant="quiet"
              disabled={disabled}
              onClick={() => {
                compare(linked);
              }}
            >
              {t('compare')}
            </Button>
            <Button type="button" size="sm" variant="quiet" disabled={disabled} onClick={onUnlink}>
              {t('unlink')}
            </Button>
          </>
        ) : null}
      </div>
      {!linked && suggestion ? (
        <div className={styles['customerRow']} data-testid="customer-suggestion">
          <span className={styles['hint']}>{t('suggestion', { name: suggestion.name })}</span>
          <Button
            type="button"
            size="sm"
            variant="quiet"
            disabled={disabled}
            onClick={() => {
              compare(suggestion);
            }}
          >
            {t('compare')}
          </Button>
        </div>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={chosen ? t('compareTitle', { name: chosen.name }) : t('pickTitle')}
          description={chosen ? t('compareIntro') : t('pickIntro')}
          closeLabel={t('close')}
          {...(chosen
            ? {
                actions: (
                  <>
                    <Button
                      type="button"
                      variant="quiet"
                      onClick={() => {
                        setOpen(false);
                      }}
                    >
                      {t('cancel')}
                    </Button>
                    <Button
                      type="button"
                      onClick={() => {
                        onApply(applyCustomer(form, chosen, take), chosen, take);
                        setOpen(false);
                      }}
                    >
                      {t('apply')}
                    </Button>
                  </>
                ),
              }
            : {})}
        >
          {chosen ? (
            proposals.length === 0 ? (
              <p>{t('noDifference')}</p>
            ) : (
              <>
                <div className={styles['customerRow']}>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setTake(new Set(takeable.map((p) => p.path)));
                    }}
                  >
                    {t('takeAll')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setTake(new Set());
                    }}
                  >
                    {t('keepAll')}
                  </Button>
                </div>
                <Table caption={<span className="visually-hidden">{t('tableCaption')}</span>}>
                  <thead>
                    <tr>
                      <TableHeaderCell>{t('colField')}</TableHeaderCell>
                      <TableHeaderCell>{t('colDocument')}</TableHeaderCell>
                      <TableHeaderCell>{t('colRegister')}</TableHeaderCell>
                      <TableHeaderCell>{t('colTake')}</TableHeaderCell>
                    </tr>
                  </thead>
                  <tbody>
                    {proposals.map((p) => (
                      <tr key={p.path} data-path={p.path} data-kind={p.kind}>
                        <TableCell>{label(p.path)}</TableCell>
                        <TableCell>{shown(p, p.current)}</TableCell>
                        <TableCell>{shown(p, p.register)}</TableCell>
                        <TableCell>
                          {p.register === '' ? (
                            t('keeps')
                          ) : (
                            <Checkbox
                              label={
                                <span className="visually-hidden">
                                  {t('takeField', { field: label(p.path) })}
                                </span>
                              }
                              checked={take.has(p.path)}
                              onChange={(e) => {
                                const next = new Set(take);
                                if (e.target.checked) next.add(p.path);
                                else next.delete(p.path);
                                setTake(next);
                              }}
                            />
                          )}
                        </TableCell>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </>
            )
          ) : (
            <>
              <Field label={t('search')}>
                <TextInput
                  value={query}
                  autoComplete="off"
                  maxLength={100}
                  onChange={(e) => {
                    setQuery(e.target.value);
                  }}
                />
              </Field>
              {failed ? <p role="alert">{t('failed')}</p> : null}
              {found && found.length === 0 && !failed ? <p role="status">{t('none')}</p> : null}
              <ul className={styles['customerList']}>
                {(found ?? []).map((c) => (
                  <li key={c.id}>
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        compare(c);
                      }}
                    >
                      {c.name} · {c.postalCode} {c.city}
                    </Button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
