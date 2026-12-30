-- Match the existing pilot rule. Keep archived rows for history without
-- charging them against the owner's active platform limit.
CREATE OR REPLACE FUNCTION public.check_subscription_limits_on_platform_create()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
  PERFORM 1 FROM public.users WHERE id=NEW.user_id FOR UPDATE;
  IF EXISTS (SELECT FROM public.user_finances WHERE user_id=NEW.user_id AND subscription_plan='free')
     AND (SELECT count(*) FROM public.platforms WHERE user_id=NEW.user_id AND deleted_at IS NULL)>=3 THEN
    RAISE EXCEPTION 'Free plan allows only 3 platforms';
  END IF;
  RETURN NEW;
END;
$$;
