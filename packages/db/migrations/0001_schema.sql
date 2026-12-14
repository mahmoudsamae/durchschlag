-- 0001: tables, constraints and indexes. Runs as durchschlag_migrator (the owner).
-- Row level security, helper functions and privileges follow in 0002. See ADR-0008.

CREATE TABLE tenants (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- user_id: the id of the auth provider's user (session 7). There is no users table yet.
CREATE TABLE memberships (
  tenant_id          uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  user_id            uuid NOT NULL,
  role               text NOT NULL CHECK (role IN ('owner', 'member', 'advisor')),
  advisor_expires_at timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id),
  -- Advisor access is always time limited (docs/security.md, T6); other roles have no expiry.
  CONSTRAINT memberships_advisor_expiry CHECK ((role = 'advisor') = (advisor_expires_at IS NOT NULL))
);

CREATE TABLE customers (
  tenant_id  uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id         uuid NOT NULL DEFAULT gen_random_uuid(),
  name       text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 1000),
  vat_id     text,
  address    jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(address) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);

CREATE TABLE invoices (
  tenant_id       uuid NOT NULL REFERENCES tenants (id) ON DELETE CASCADE,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  -- Exactly INVOICE_STATES of packages/core (a test compares both lists).
  status          text NOT NULL DEFAULT 'uploaded' CHECK (status IN (
                    'uploaded', 'extracting', 'extracted', 'in_review', 'reviewed', 'validated',
                    'finalized', 'sent', 'failed', 'validation_failed', 'cancelled')),
  -- The two origins of `failed` in the core state machine (ADR-0007). Set exactly when status = 'failed'.
  failed_origin   text CHECK (failed_origin IN ('extracting', 'reviewed')),
  -- Assigned at finalization (part 2 of prompt 04); both or neither.
  invoice_number  text,
  number_year     integer CHECK (number_year BETWEEN 2000 AND 9999),
  document_type   text NOT NULL CHECK (document_type IN ('380', '381')),
  -- The review draft; validated with InvoiceDraftSchema of packages/core in code, here only shape-checked.
  draft           jsonb NOT NULL CHECK (jsonb_typeof(draft) = 'object'),
  -- Totals in integer cents (BT-106 .. BT-115). NULL until computed, then all of them.
  line_total      bigint,
  allowance_total bigint,
  charge_total    bigint,
  tax_exclusive   bigint,
  tax_total       bigint,
  tax_inclusive   bigint,
  prepaid         bigint,
  rounding_amount bigint,
  payable         bigint,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id),
  CONSTRAINT invoices_failed_origin_with_failed CHECK ((status = 'failed') = (failed_origin IS NOT NULL)),
  CONSTRAINT invoices_number_with_year CHECK ((invoice_number IS NULL) = (number_year IS NULL)),
  CONSTRAINT invoices_totals_all_or_none CHECK (
    num_nulls(line_total, allowance_total, charge_total, tax_exclusive, tax_total, tax_inclusive, prepaid,
              rounding_amount, payable) IN (0, 9))
);

CREATE INDEX invoices_tenant_status_idx  ON invoices (tenant_id, status);
CREATE INDEX invoices_tenant_created_idx ON invoices (tenant_id, created_at);
