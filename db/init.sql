-- Audit store for eTIMS submissions.
-- Every invoice that reaches the workflow gets exactly one row in `invoices`,
-- and every call to eTIMS gets a row in `submission_log`.

CREATE TABLE IF NOT EXISTS invoices (
    id                  SERIAL PRIMARY KEY,
    invoice_no          TEXT UNIQUE NOT NULL,
    customer_name       TEXT,
    customer_pin        TEXT,
    total_amount        NUMERIC(14, 2),
    total_tax           NUMERIC(14, 2),
    status              TEXT NOT NULL DEFAULT 'received'
                        CHECK (status IN ('received', 'submitted', 'failed', 'rejected', 'dead_letter')),
    attempts            INTEGER NOT NULL DEFAULT 0,
    source_payload      JSONB,
    oscu_payload        JSONB,
    etims_receipt_no    INTEGER,
    etims_signature     TEXT,
    etims_internal_data TEXT,
    etims_sdc_datetime  TEXT,
    last_error          TEXT,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices (status);

CREATE TABLE IF NOT EXISTS submission_log (
    id          SERIAL PRIMARY KEY,
    invoice_no  TEXT NOT NULL,
    outcome     TEXT NOT NULL,          -- accepted | rejected | error
    result_cd   TEXT,
    message     TEXT,
    logged_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_log_invoice ON submission_log (invoice_no);
