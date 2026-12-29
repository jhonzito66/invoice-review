-- The catalogue comes only from seed.sql, which sets the ids.
CREATE TABLE suppliers (
  id int PRIMARY KEY,
  name text NOT NULL UNIQUE,
  tax_id text UNIQUE,
  aliases text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE items (
  id int PRIMARY KEY,
  supplier_id int NOT NULL REFERENCES suppliers,
  sku text NOT NULL,
  description text NOT NULL,
  UNIQUE (supplier_id, sku)
);

-- The invoice row is also the job: attempts, available_at and claim_id belong to the worker.
CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),

  file_name text NOT NULL,
  file_type text NOT NULL CHECK (file_type IN ('application/pdf', 'image/png', 'image/jpeg', 'image/webp')),
  file_size int NOT NULL,
  file_sha256 text NOT NULL,
  file_bytes bytea NOT NULL,

  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'processing', 'needs_review', 'approved', 'rejected')),
  attempts int NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  claim_id uuid,
  last_error text,

  -- What the model said. Corrections go to "fields", never here.
  extraction jsonb,
  extraction_meta jsonb,

  fields jsonb,
  supplier_id int REFERENCES suppliers,
  -- Spaces, control characters and everything Unicode calls default-ignorable: nobody sees them, so with them the same number
  -- could be approved twice. Listed, because \s misses most of them and depends on the locale. Keep key() in matching.ts in step.
  invoice_number_key text GENERATED ALWAYS AS
    (upper(regexp_replace(fields->>'invoiceNumber', '[\u0001-\u0020\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\U0001bca0-\U0001bca3\U0001d173-\U0001d17a\U000e0000-\U000e0fff]', '', 'g'))) STORED,
  version int NOT NULL DEFAULT 1,

  decided_by text,
  decided_at timestamptz,
  decision_reason text,

  -- Proves that a decision carries a name and a time, not that a human typed them.
  CONSTRAINT decided_by_a_person CHECK (
    (status IN ('approved', 'rejected')) =
    (decided_by IS NOT NULL AND decided_by ~ '\S' AND decided_at IS NOT NULL)),
  -- Without this, NULLs would slip past the unique index below.
  CONSTRAINT approved_is_identifiable CHECK (
    status <> 'approved' OR
    (supplier_id IS NOT NULL AND invoice_number_key IS NOT NULL AND invoice_number_key <> ''))
);

CREATE UNIQUE INDEX one_approved_per_number
  ON invoices (supplier_id, invoice_number_key) WHERE status = 'approved';

CREATE UNIQUE INDEX one_open_copy_per_file
  ON invoices (file_sha256) WHERE status <> 'rejected';

CREATE TABLE audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id uuid NOT NULL REFERENCES invoices,
  at timestamptz NOT NULL DEFAULT now(),
  actor_type text NOT NULL CHECK (actor_type IN ('system', 'model', 'person')),
  actor text NOT NULL,
  type text NOT NULL CHECK (type IN ('uploaded', 'extracted', 'extraction_failed', 'field_changed',
    'retry_requested', 'approved', 'rejected')),
  detail jsonb NOT NULL DEFAULT '{}'
);

CREATE INDEX ON audit_events (invoice_id);

CREATE FUNCTION refuse_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only: % refused', TG_OP;
END
$$;

-- Protects against application bugs. The table owner could still drop the trigger.
CREATE TRIGGER append_only
  BEFORE UPDATE OR DELETE OR TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION refuse_history_change();
