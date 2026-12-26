// A field path of the reader or the recomputation ("totals.payable", "lines[0].netAmount") as the parts of a label a
// person can read. A name without a label stays as it is.

export const INCOMING_FIELDS = [
  'amount',
  'baseQuantity',
  'buyerReference',
  'city',
  'country',
  'deliveryDate',
  'description',
  'dueDate',
  'email',
  'exemptionReason',
  'issueDate',
  'name',
  'netAmount',
  'paymentMeansCode',
  'paymentReference',
  'paymentTerms',
  'phone',
  'postalCode',
  'prepaid',
  'profile',
  'quantity',
  'rate',
  'rounding',
  'street',
  'tax',
  'taxable',
  'taxExclusive',
  'taxInclusive',
  'taxTotal',
  'allowanceTotal',
  'chargeTotal',
  'lineTotal',
  'payable',
  'unitPrice',
] as const;
export type IncomingField = (typeof INCOMING_FIELDS)[number];

const GROUPS = { lines: 'line', vatGroups: 'vatGroup', seller: 'seller', buyer: 'buyer' } as const;

export interface FieldLabel {
  readonly field: IncomingField | null;
  readonly group: (typeof GROUPS)[keyof typeof GROUPS] | null;
  /** 1-based number of the line or VAT group. */
  readonly n: number;
}

export function incomingFieldLabel(path: string): FieldLabel {
  const parts = path.split('.');
  const last = (parts.at(-1) ?? '').replace(/\[\d+\]$/, '');
  const head = parts.length > 1 ? /^(\w+)(?:\[(\d+)\])?$/.exec(parts[0] ?? '') : null;
  const name = head?.[1] ?? '';
  return {
    field: (INCOMING_FIELDS as readonly string[]).includes(last) ? (last as IncomingField) : null,
    group: name in GROUPS ? GROUPS[name as keyof typeof GROUPS] : null,
    n: Number(head?.[2] ?? 0) + 1,
  };
}
