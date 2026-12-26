'use client';

import type { IncomingInvoice, IncomingParty } from '@durchschlag/core';
import {
  type DateLocale,
  formatDateText,
  Table,
  TableCell,
  TableHeaderCell,
} from '@durchschlag/ui';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import styles from '../incoming.module.css';
import { amount, decimalDe, price } from '../money';

// The fields of a received invoice laid out like an invoice: the paper of the X-ray. Every value is what the
// document says; hovering one highlights its XML line.

export interface ReadableInvoiceProps {
  readonly invoice: IncomingInvoice;
  readonly locale: DateLocale;
  readonly linked: string | undefined;
  readonly onHover: (path: string | undefined) => void;
}

export function ReadableInvoice({ invoice, locale, linked, onHover }: ReadableInvoiceProps) {
  const t = useTranslations('incoming.paper');
  const currency = invoice.currency;
  const date = (iso: string | null) => (iso === null ? null : formatDateText(iso, locale));

  const value = (path: string, content: ReactNode) => (
    <span
      className={styles['value']}
      data-field={path}
      data-active={linked === path ? '' : undefined}
      onMouseEnter={() => {
        onHover(path);
      }}
      onMouseLeave={() => {
        onHover(undefined);
      }}
    >
      {content ?? '—'}
    </span>
  );
  const fact = (path: string, label: string, content: ReactNode) =>
    content === null ? null : (
      <div>
        <dt>{label}</dt>
        <dd>{value(path, content)}</dd>
      </div>
    );

  const party = (at: 'seller' | 'buyer', p: IncomingParty) => (
    <section className={styles['party']}>
      <h3>{t(at)}</h3>
      <p>
        <strong>{value(`${at}.name`, p.name)}</strong>
      </p>
      <p>
        {p.street === null ? null : <>{value(`${at}.street`, p.street)}, </>}
        {p.postalCode === null ? null : <>{value(`${at}.postalCode`, p.postalCode)} </>}
        {p.city === null ? null : value(`${at}.city`, p.city)}
        {p.country === null ? null : <> ({value(`${at}.country`, p.country)})</>}
      </p>
      <dl className={styles['facts']}>
        {fact(`${at}.vatId`, t('vatId'), p.vatId)}
        {fact(`${at}.taxNumber`, t('taxNumber'), p.taxNumber)}
        {fact(`${at}.contact`, t('contact'), p.contact)}
        {fact(`${at}.phone`, t('phone'), p.phone)}
        {fact(`${at}.email`, t('email'), p.email)}
      </dl>
    </section>
  );

  return (
    <div className={styles['paper']}>
      <div className={styles['parties']}>
        {party('seller', invoice.seller)}
        {party('buyer', invoice.buyer)}
      </div>

      <dl className={styles['facts']}>
        {fact('number', t('number'), invoice.number)}
        {fact('issueDate', t('issueDate'), date(invoice.issueDate))}
        {fact('deliveryDate', t('deliveryDate'), date(invoice.deliveryDate))}
        {fact('dueDate', t('dueDate'), date(invoice.dueDate))}
        {fact('buyerReference', t('buyerReference'), invoice.buyerReference)}
        {fact('orderReference', t('orderReference'), invoice.orderReference)}
      </dl>

      {invoice.lines.length === 0 ? (
        <p>{t('noLines')}</p>
      ) : (
        <Table caption={<span className="visually-hidden">{t('lines')}</span>}>
          <thead>
            <tr>
              <TableHeaderCell>{t('item')}</TableHeaderCell>
              <TableHeaderCell numeric>{t('quantity')}</TableHeaderCell>
              <TableHeaderCell numeric>{t('unitPrice')}</TableHeaderCell>
              <TableHeaderCell numeric>{t('vat')}</TableHeaderCell>
              <TableHeaderCell numeric>{t('net')}</TableHeaderCell>
            </tr>
          </thead>
          <tbody>
            {invoice.lines.map((line, i) => (
              <tr key={i}>
                <TableCell>
                  {value(`lines[${String(i)}].name`, line.name)}
                  {line.description === null ? null : (
                    <span className={styles['sub']}>{line.description}</span>
                  )}
                </TableCell>
                <TableCell numeric>
                  {value(`lines[${String(i)}].quantity`, decimalDe(line.quantity))} {line.unitCode}
                </TableCell>
                <TableCell numeric>
                  {value(`lines[${String(i)}].unitPrice`, price(line.unitPrice, currency))}
                </TableCell>
                <TableCell numeric>
                  {value(`lines[${String(i)}].rate`, decimalDe(line.rate))} %
                </TableCell>
                <TableCell numeric>
                  {value(`lines[${String(i)}].netAmount`, amount(line.netAmount, currency))}
                </TableCell>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <dl className={styles['totals']}>
        {invoice.adjustments.map((a, i) => (
          <div key={i}>
            <dt>{a.reason ?? t(a.charge ? 'charge' : 'allowance')}</dt>
            <dd>{value(`adjustments[${String(i)}].amount`, amount(a.amount, currency))}</dd>
          </div>
        ))}
        <div>
          <dt>{t('taxExclusive')}</dt>
          <dd>{value('totals.taxExclusive', amount(invoice.totals.taxExclusive, currency))}</dd>
        </div>
        {invoice.vatGroups.map((group, i) => (
          <div key={i}>
            <dt>
              {t('vatGroup', {
                category: group.category ?? '?',
                rate: decimalDe(group.rate ?? '0'),
              })}
              {group.exemptionReason === null ? null : (
                <span className={styles['sub']}>{group.exemptionReason}</span>
              )}
            </dt>
            <dd>{value(`vatGroups[${String(i)}].tax`, amount(group.tax, currency))}</dd>
          </div>
        ))}
        <div>
          <dt>{t('taxInclusive')}</dt>
          <dd>{value('totals.taxInclusive', amount(invoice.totals.taxInclusive, currency))}</dd>
        </div>
        {invoice.totals.prepaid === null ? null : (
          <div>
            <dt>{t('prepaid')}</dt>
            <dd>{value('totals.prepaid', amount(invoice.totals.prepaid, currency))}</dd>
          </div>
        )}
        <div className={styles['payable']}>
          <dt>{t('payable')}</dt>
          <dd>{value('totals.payable', amount(invoice.totals.payable, currency))}</dd>
        </div>
      </dl>

      <dl className={styles['facts']}>
        {invoice.accounts.map((account, i) => (
          <div key={i}>
            <dt>{t('iban')}</dt>
            <dd>
              {value(`accounts[${String(i)}].iban`, account.iban)}
              {account.bic === null ? null : <span className={styles['sub']}>{account.bic}</span>}
              {account.holder === null ? null : (
                <span className={styles['sub']}>{account.holder}</span>
              )}
            </dd>
          </div>
        ))}
        {fact('payeeName', t('payee'), invoice.payeeName)}
        {fact('paymentReference', t('paymentReference'), invoice.paymentReference)}
        {fact('paymentTerms', t('paymentTerms'), invoice.paymentTerms)}
      </dl>
      {invoice.notes.map((note, i) => (
        <p key={i} className={styles['note']}>
          {value(`notes[${String(i)}]`, note)}
        </p>
      ))}
    </div>
  );
}
