ALTER TABLE transactional_email_outbox
  DROP CONSTRAINT transactional_email_template,
  ADD CONSTRAINT transactional_email_template CHECK (
    template_code IN (
      'ACCOUNT_CREATED', 'CUSTOMER_PATIENT_OTP', 'CUSTOMER_COMMERCE_OTP',
      'CUSTOMER_PASSWORD_RESET', 'APPOINTMENT_CONFIRMED', 'APPOINTMENT_REMINDER',
      'ORDER_CONFIRMED', 'PAYMENT_CONFIRMED', 'POS_PAYMENT_RECEIPT',
      'POS_FINAL_RECEIPT', 'SHIPPING_UPDATE', 'APPOINTMENT_PROFESSIONAL', 'QUOTATION_EMAIL'
    )
  );

CREATE INDEX transactional_email_quotation_recent
  ON transactional_email_outbox (sale_id, created_at DESC)
  WHERE template_code = 'QUOTATION_EMAIL';
