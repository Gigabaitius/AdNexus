-- Keep verification of an existing address separate from a pending replacement.
ALTER TABLE user_verification_tokens
  DROP CONSTRAINT user_verification_tokens_type_check,
  ADD CONSTRAINT user_verification_tokens_type_check
    CHECK (type IN ('email', 'phone', 'password_reset', 'api_activation', 'email_change'));
