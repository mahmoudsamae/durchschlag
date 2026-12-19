import pg from 'pg';

import { DEMO_TENANT_ID } from './seed-demo.js';

// 10 000 fictitious invoices for list measurements (ADR-0018). Never called from migrate, tests or production start.

const COUNT = 10_000;

export async function seedList(migratorUrl: string): Promise<{ inserted: number }> {
  const client = new pg.Client({ connectionString: migratorUrl });
  await client.connect();
  try {
    const tenant = await client.query('SELECT 1 FROM tenants WHERE id = $1', [DEMO_TENANT_ID]);
    if (tenant.rowCount !== 1) throw new Error('demo tenant missing: run seed-demo first');
    const existing = await client.query<{ n: string }>(
      `SELECT count(*) AS n FROM invoices WHERE tenant_id = $1 AND draft -> 'buyer' ->> 'name' LIKE 'Listenkunde %'`,
      [DEMO_TENANT_ID],
    );
    if (Number(existing.rows[0]?.n) >= COUNT) return { inserted: 0 };

    await client.query('BEGIN');
    const batch = 500;
    let inserted = 0;
    for (let start = 0; start < COUNT; start += batch) {
      const values: unknown[] = [];
      const rows: string[] = [];
      for (let i = 0; i < batch && start + i < COUNT; i += 1) {
        const n = start + i + 1;
        const day = String((n % 28) + 1).padStart(2, '0');
        const month = String((n % 12) + 1).padStart(2, '0');
        const draft = {
          documentType: '380',
          issueDate: `2026-${month}-${day}`,
          buyer: {
            name: `Listenkunde ${String(n)} GmbH`,
            address: {
              street: 'Beispielweg 2',
              postalCode: '93049',
              city: 'Regensburg',
              country: 'DE',
            },
          },
          lines: [
            {
              id: '1',
              name: 'Leistung',
              quantity: '1',
              unitCode: 'H87',
              unitPrice: '10.00',
              vat: { category: 'S', rate: '19' },
            },
          ],
        };
        const base = values.length;
        values.push(DEMO_TENANT_ID, JSON.stringify(draft));
        rows.push(
          `($${String(base + 1)}, 'uploaded', '380', $${String(base + 2)}::jsonb,
            1000, 0, 0, 1000, 190, 1190, 0, 0, 1190)`,
        );
      }
      const r = await client.query(
        `INSERT INTO invoices (tenant_id, status, document_type, draft,
            line_total, allowance_total, charge_total, tax_exclusive, tax_total, tax_inclusive,
            prepaid, rounding_amount, payable)
         VALUES ${rows.join(', ')}`,
        values,
      );
      inserted += r.rowCount ?? 0;
    }
    await client.query('COMMIT');
    return { inserted };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}
