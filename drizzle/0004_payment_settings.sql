CREATE TABLE payment_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  upi_id text,
  payee_name text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_settings_upi_chk CHECK (
    upi_id IS NULL
    OR upi_id ~ '^[A-Za-z0-9._-]{2,255}@[A-Za-z0-9.-]{2,64}$'
  ),
  CONSTRAINT payment_settings_payee_chk CHECK (
    payee_name IS NULL
    OR (char_length(payee_name) > 0 AND payee_name = btrim(payee_name))
  )
);

INSERT INTO payment_settings (id) VALUES (true);

ALTER TABLE payment_settings ENABLE ROW LEVEL SECURITY;
