import {
  addCents,
  cents,
  formatCentsDe,
  parseVatRate,
  sumCents,
  vatAmountCents,
  type Cents,
} from '@durchschlag/core';
import { Table, TableCell, TableHeaderCell } from '@durchschlag/ui';
import { getTranslations } from 'next-intl/server';

// Fictitious sample lines. Amounts are integer cents; totals come from core, formatting goes through core.
const LINES = [
  { key: 'line1', qty: '1', unit: cents(120000), total: cents(120000) },
  { key: 'line2', qty: '2', unit: cents(48550), total: cents(97100) },
  { key: 'line3', qty: '38', unit: cents(30), total: cents(1140) },
] as const;

const rate = parseVatRate('19');
if (!rate.ok) throw new Error('sample VAT rate does not parse');
const NET = sumCents(LINES.map((l) => l.total));
const VAT = vatAmountCents(NET, rate.value);
const GROSS = addCents(NET, VAT);

const fmt = (c: Cents) => formatCentsDe(c);

export async function InvoiceTable() {
  const t = await getTranslations('styleguide.sheet');
  return (
    <Table caption={t('caption')}>
      <thead>
        <tr>
          <TableHeaderCell numeric>{t('position')}</TableHeaderCell>
          <TableHeaderCell>{t('description')}</TableHeaderCell>
          <TableHeaderCell numeric>{t('quantity')}</TableHeaderCell>
          <TableHeaderCell numeric>{t('unitPrice')}</TableHeaderCell>
          <TableHeaderCell numeric>{t('total')}</TableHeaderCell>
        </tr>
      </thead>
      <tbody>
        {LINES.map((line, i) => (
          <tr key={line.key}>
            <TableCell numeric>{i + 1}</TableCell>
            <TableCell>{t(line.key)}</TableCell>
            <TableCell numeric>{line.qty}</TableCell>
            <TableCell numeric>{fmt(line.unit)}</TableCell>
            <TableCell numeric>{fmt(line.total)}</TableCell>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <TableHeaderCell scope="row" colSpan={4}>
            {t('net')}
          </TableHeaderCell>
          <TableCell numeric>{fmt(NET)}</TableCell>
        </tr>
        <tr>
          <TableHeaderCell scope="row" colSpan={4}>
            {t('vat')}
          </TableHeaderCell>
          <TableCell numeric>{fmt(VAT)}</TableCell>
        </tr>
        <tr>
          <TableHeaderCell scope="row" colSpan={4}>
            {t('gross')}
          </TableHeaderCell>
          <TableCell numeric>{fmt(GROSS)}</TableCell>
        </tr>
      </tfoot>
    </Table>
  );
}
