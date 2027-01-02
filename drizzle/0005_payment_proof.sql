ALTER TABLE registrations
  ADD COLUMN payment_proof bytea,
  ADD COLUMN payment_proof_mime text,
  ADD COLUMN payment_proof_at timestamptz,
  ADD CONSTRAINT registrations_payment_proof_chk CHECK (
    (
      payment_proof IS NULL
      AND payment_proof_mime IS NULL
      AND payment_proof_at IS NULL
    )
    OR (
      payment_proof IS NOT NULL
      AND payment_proof_mime IN ('image/jpeg', 'image/png', 'image/webp')
      AND payment_proof_at IS NOT NULL
      AND octet_length(payment_proof) BETWEEN 1 AND 4194304
    )
  );
