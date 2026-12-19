import type { ConfidenceReason, FieldSource } from '@durchschlag/core';

// The mutable working state of one extraction. Values are strings exactly as ExtractionResult wants them; reasons
// decide the confidence (confidence.ts) when the result is built, so a later cap (totals_mismatch) is just one more
// reason, never a number overwritten somewhere.

export interface FieldValue {
  value: string;
  reasons: ConfidenceReason[];
  source: FieldSource;
}

export const BUYER_FIELDS = [
  'name',
  'street',
  'postalCode',
  'city',
  'country',
  'vatId',
  'email',
] as const;
export type BuyerField = (typeof BUYER_FIELDS)[number];

export const SCALAR_FIELDS = [
  'documentType',
  'issueDate',
  'dueDate',
  'deliveryDate',
  'buyerReference',
] as const;
export type ScalarField = (typeof SCALAR_FIELDS)[number];

export const LINE_FIELDS = ['name', 'quantity', 'unitCode', 'unitPrice', 'vatRate'] as const;
export type LineField = (typeof LINE_FIELDS)[number];

export interface LineDraft {
  fields: Partial<Record<LineField, FieldValue>>;
  /** The printed line net, for the per-line cross-check only (not part of ExtractionResult). */
  printedAmount: string | null;
}

export interface AdjustmentDraft {
  reason?: FieldValue;
  amount?: FieldValue;
  vatRate?: FieldValue;
}

export interface Printed {
  lineTotal: string | null;
  taxExclusive: string | null;
  taxTotal: string | null;
  taxInclusive: string | null;
  payable: string | null;
}

export interface Draft {
  scalars: Partial<Record<ScalarField, FieldValue>>;
  buyer: Partial<Record<BuyerField, FieldValue>>;
  lines: LineDraft[];
  allowances: AdjustmentDraft[];
  charges: AdjustmentDraft[];
  printed: Printed;
  /** VAT rates printed in tax rows ("USt 19 %"), canonical. */
  rates: Set<string>;
  /** The document is titled "Gutschrift" (self-billing in German VAT law): the type stays open for the human. */
  selfBillingTitle: boolean;
}

export const emptyDraft = (): Draft => ({
  scalars: {},
  buyer: {},
  lines: [],
  allowances: [],
  charges: [],
  printed: {
    lineTotal: null,
    taxExclusive: null,
    taxTotal: null,
    taxInclusive: null,
    payable: null,
  },
  rates: new Set(),
  selfBillingTitle: false,
});

export const ruleValue = (value: string, ...reasons: ConfidenceReason[]): FieldValue => ({
  value,
  reasons: reasons.length > 0 ? reasons : ['label_and_format'],
  source: 'rule',
});
