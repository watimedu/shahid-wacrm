-- Per-account default daily campaign start time (local time in Asia/Karachi).
-- NULL keeps immediate sending unchanged for all other accounts/variants.
-- When set (e.g. '08:00' for Suleman Roshan Medical College), new campaigns
-- queued without an explicit scheduled_at are parked as 'scheduled' for the
-- next occurrence of that Asia/Karachi time.

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS broadcast_daily_start_time TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'accounts_broadcast_daily_start_time_valid'
      AND conrelid = 'public.accounts'::regclass
  ) THEN
    ALTER TABLE public.accounts
      ADD CONSTRAINT accounts_broadcast_daily_start_time_valid
      CHECK (
        broadcast_daily_start_time IS NULL
        OR broadcast_daily_start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
      );
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.enforce_account_sending_controls_platform_only()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF (
    NEW.daily_message_cap IS DISTINCT FROM OLD.daily_message_cap
    OR NEW.sending_paused IS DISTINCT FROM OLD.sending_paused
    OR NEW.sending_pause_reason IS DISTINCT FROM OLD.sending_pause_reason
    OR NEW.message_delay_min_seconds IS DISTINCT FROM OLD.message_delay_min_seconds
    OR NEW.message_delay_max_seconds IS DISTINCT FROM OLD.message_delay_max_seconds
    OR NEW.broadcast_daily_start_time IS DISTINCT FROM OLD.broadcast_daily_start_time
  ) AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'Account sending controls are platform-managed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_account_sending_controls_platform_only() FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.next_account_broadcast_start_at(
  p_start_time TEXT,
  p_now TIMESTAMPTZ DEFAULT statement_timestamp()
) RETURNS TIMESTAMPTZ
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH local_now AS (
    SELECT
      (p_now AT TIME ZONE 'Asia/Karachi')::date AS local_date,
      make_time(
        split_part(p_start_time, ':', 1)::int,
        split_part(p_start_time, ':', 2)::int,
        0
      ) AS target_time
  ), candidate AS (
    SELECT (local_date + target_time) AT TIME ZONE 'Asia/Karachi' AS today_at,
           local_date,
           target_time
    FROM local_now
  )
  SELECT CASE
    WHEN today_at > p_now THEN today_at
    ELSE ((local_date + 1) + target_time) AT TIME ZONE 'Asia/Karachi'
  END
  FROM candidate;
$$;

REVOKE ALL ON FUNCTION public.next_account_broadcast_start_at(TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_account_broadcast_start_at(TEXT, TIMESTAMPTZ) TO service_role;

CREATE OR REPLACE FUNCTION public.apply_account_broadcast_start_time()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_start_time TEXT;
BEGIN
  IF NEW.status = 'sending'
     AND NEW.scheduled_at IS NULL
     AND (TG_OP = 'INSERT' OR OLD.status = 'draft')
  THEN
    SELECT a.broadcast_daily_start_time
      INTO v_start_time
      FROM public.accounts AS a
     WHERE a.id = NEW.account_id;

    IF v_start_time IS NOT NULL THEN
      NEW.status := 'scheduled';
      NEW.scheduled_at := public.next_account_broadcast_start_at(
        v_start_time,
        statement_timestamp()
      );
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_account_broadcast_start_time() FROM PUBLIC;

DROP TRIGGER IF EXISTS apply_account_broadcast_start_time ON public.broadcasts;
CREATE TRIGGER apply_account_broadcast_start_time
  BEFORE INSERT OR UPDATE OF status ON public.broadcasts
  FOR EACH ROW
  EXECUTE FUNCTION public.apply_account_broadcast_start_time();

-- Configure ONLY Suleman Roshan Medical College (sulemanroshanmc@gmail.com)
-- to start newly launched campaigns at 08:00 AM PKT (Asia/Karachi).
UPDATE public.accounts
SET broadcast_daily_start_time = '08:00'
WHERE id = 'e9986957-5efc-457d-b664-62c7627a4d4e';
