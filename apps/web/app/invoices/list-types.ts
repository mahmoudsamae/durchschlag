import type { InvoiceState } from '@durchschlag/core';

// What the list view needs, as plain data: the page fills it from the database, /styleguide/pages from fixtures.

export type SortKey = 'date' | 'number' | 'total';

export interface ListRow {
  readonly id: string;
  readonly number: string | null;
  readonly buyer: string | null;
  /** ISO date. */
  readonly date: string;
  readonly status: InvoiceState;
  readonly typeLabel: string;
  readonly totalCents: number | null;
}

export interface ListFilters {
  readonly q: string;
  readonly status: string;
  readonly type: string;
  readonly from: string;
  readonly to: string;
  readonly format: string;
}

export interface ListOption {
  readonly value: string;
  readonly label: string;
}

export interface ListLinks {
  /** The link of each sortable header (it flips the direction of the current sort). */
  readonly sort: Readonly<Record<SortKey, string>>;
  readonly reset: string;
  readonly firstPage: string | null;
  readonly nextPage: string | null;
  /** Null while uploads are off or the role may not upload. */
  readonly upload: string | null;
}

export interface ListExport {
  readonly id: string;
  readonly kind: 'gobd' | 'csv';
  readonly status: 'queued' | 'running' | 'ready' | 'failed';
  readonly invoiceCount: number;
}
