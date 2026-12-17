import { type ExtractionResult, ExtractionResultSchema } from '@durchschlag/core';

import type { Spec } from './specs.js';

// The correct ExtractionResult of a fixture: what a careful person would type from the document. Derived from the
// same spec the file is rendered from. The image-only PDF shows no invoice text at all, so nothing is expected from
// it: there, the only correct answer is to invent nothing.

const v = (value: string) => ({ value, confidence: 1 });

export function expectedOf(spec: Spec): ExtractionResult {
  if (spec.layout === 'image') return ExtractionResultSchema.parse({ lines: [] });
  const b = spec.buyer;
  return ExtractionResultSchema.parse({
    documentType: v(spec.documentType),
    issueDate: v(spec.issueDate),
    ...(spec.deliveryDate ? { deliveryDate: v(spec.deliveryDate) } : {}),
    ...(spec.dueDate ? { dueDate: v(spec.dueDate) } : {}),
    ...(spec.buyerReference ? { buyerReference: v(spec.buyerReference) } : {}),
    buyer: {
      name: v(b.name),
      street: v(b.street),
      postalCode: v(b.postalCode),
      city: v(b.city),
      country: v(b.country),
    },
    lines: spec.lines.map((l) => ({
      name: v(l.name),
      quantity: v(l.quantity),
      unitCode: v(l.unitCode),
      unitPrice: v(l.unitPrice),
      vatRate: v(l.vatRate),
    })),
    allowances: (spec.allowances ?? []).map((a) => ({ reason: v(a.reason), amount: v(a.amount), vatRate: v(a.vatRate) })),
    charges: (spec.charges ?? []).map((c) => ({ reason: v(c.reason), amount: v(c.amount), vatRate: v(c.vatRate) })),
  });
}
