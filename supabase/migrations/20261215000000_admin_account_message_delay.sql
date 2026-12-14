-- Platform-admin per-account outbound message pacing delay:
--   - message_delay_min_seconds (default 30) / message_delay_max_seconds (default 60)
--     enforce a random delay after each broadcast message sent so WhatsApp numbers
--     send steadily and keep high quality ratings.
--   - broadcast_queue_senders.next_send_at persists the earliest timestamp for
--     the next outbound message across cron worker ticks and manual nudges.

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS message_delay_min_seconds INTEGER NOT NULL DEFAULT 30,
  ADD COLUMN IF NOT EXISTS message_delay_max_seconds INTEGER NOT NULL DEFAULT 60;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'accounts_message_delay_min_valid'
      AND conrelid = 'public.accounts'::regclass
  ) THEN
    ALTER TABLE public.accounts
      ADD CONSTRAINT accounts_message_delay_min_valid
      CHECK (message_delay_min_seconds BETWEEN 0 AND 3600);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'accounts_message_delay_max_valid'
      AND conrelid = 'public.accounts'::regclass
  ) THEN
    ALTER TABLE public.accounts
      ADD CONSTRAINT accounts_message_delay_max_valid
      CHECK (
        message_delay_max_seconds BETWEEN 0 AND 3600
        AND message_delay_max_seconds >= message_delay_min_seconds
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
  ) AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'Account sending controls are platform-managed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_account_sending_controls_platform_only() FROM PUBLIC;

ALTER TABLE public.broadcast_queue_senders
  ADD COLUMN IF NOT EXISTS next_send_at TIMESTAMPTZ;

DROP FUNCTION IF EXISTS public.claim_broadcast_queue_sender(UUID, UUID, TIMESTAMPTZ);
CREATE FUNCTION public.claim_broadcast_queue_sender(
  p_account_id UUID, p_token UUID, p_locked_until TIMESTAMPTZ
) RETURNS TABLE(rate_limit_count INTEGER, next_send_at TIMESTAMPTZ)
LANGUAGE sql
SET search_path = ''
AS $$
  INSERT INTO public.broadcast_queue_senders AS sender (account_id, lease_token, locked_until)
  VALUES (p_account_id, p_token, p_locked_until)
  ON CONFLICT (account_id) DO UPDATE
     SET lease_token = EXCLUDED.lease_token, locked_until = EXCLUDED.locked_until
   WHERE (sender.locked_until IS NULL OR sender.locked_until <= now())
     AND (sender.cooldown_until IS NULL OR sender.cooldown_until <= now())
  RETURNING sender.rate_limit_count, sender.next_send_at;
$$;

REVOKE ALL ON FUNCTION public.claim_broadcast_queue_sender(UUID, UUID, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_broadcast_queue_sender(UUID, UUID, TIMESTAMPTZ) TO service_role;

-- Wake broadcasts slightly before s.next_send_at (within the 50s worker tick budget)
-- so 30-60s pacing keeps sending smoothly on 1-minute cron schedules, while
-- multi-minute delays stay skipped until their scheduled minute arrives.
CREATE OR REPLACE FUNCTION public.get_broadcast_worker_plan(p_default_cap INTEGER)
RETURNS JSONB
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH campaign_windows AS MATERIALIZED (
    SELECT b.id, b.account_id, b.updated_at,
      GREATEST(statement_timestamp(), s.locked_until, s.cooldown_until,
        s.next_send_at - INTERVAL '50 seconds',
        b.delivery_locked_at + INTERVAL '2 minutes',
        CASE WHEN b.status = 'scheduled' THEN b.scheduled_at END) AS available_at
    FROM public.broadcasts AS b
    JOIN public.accounts AS a ON a.id = b.account_id
    LEFT JOIN public.broadcast_queue_senders AS s ON s.account_id = b.account_id
    WHERE b.status IN ('sending', 'scheduled')
      AND a.status = 'active'
      AND NOT a.sending_paused
  ), work AS MATERIALIZED (
    SELECT b.id, b.account_id, b.updated_at,
      (NOT EXISTS (SELECT 1 FROM public.broadcast_recipients AS r
        WHERE r.broadcast_id = b.id AND r.status = 'pending')
        OR EXISTS (SELECT 1 FROM public.broadcast_recipients AS r
          WHERE r.broadcast_id = b.id AND r.status = 'pending' AND r.attempt_started_at IS NOT NULL)
      ) AS needs_maintenance,
      LEAST(
        (SELECT q.next_retry_at FROM public.whatsapp_message_queue AS q
          JOIN public.broadcast_recipients AS r ON r.id = q.id AND r.status = 'pending'
          WHERE q.broadcast_id = b.id AND q.account_id = b.account_id AND q.status = 'pending'
          ORDER BY q.next_retry_at, q.created_at, q.id LIMIT 1),
        (SELECT MIN(GREATEST(q.next_retry_at, q.claimed_until)) FROM public.whatsapp_message_queue AS q
          JOIN public.broadcast_recipients AS r ON r.id = q.id AND r.status = 'pending'
          WHERE q.broadcast_id = b.id AND q.account_id = b.account_id AND q.status = 'processing'
            AND q.claimed_until IS NOT NULL)
      ) AS recipient_at
    FROM campaign_windows AS b WHERE b.available_at <= statement_timestamp()
  ), quotas AS MATERIALIZED (
    SELECT a.account_id, q.used, q.cap, q.remaining, q.next_slot_at
    FROM (SELECT DISTINCT account_id FROM work WHERE recipient_at <= statement_timestamp()) AS a
    CROSS JOIN LATERAL public.get_whatsapp_portfolio_quota_snapshot(a.account_id, p_default_cap, true) AS q
  ), timed_work AS (
    SELECT w.id, w.updated_at, CASE
      WHEN w.needs_maintenance THEN statement_timestamp()
      WHEN q.remaining = 0 THEN q.next_slot_at
      WHEN w.recipient_at IS NOT NULL THEN GREATEST(w.recipient_at, statement_timestamp())
    END AS ready_at
    FROM work AS w LEFT JOIN quotas AS q ON q.account_id = w.account_id AND w.recipient_at <= statement_timestamp()
  ), ready AS (
    SELECT id, updated_at FROM timed_work WHERE ready_at <= statement_timestamp()
    ORDER BY updated_at, id LIMIT 25
  ), timing AS (
    SELECT LEAST((SELECT MIN(ready_at) FROM timed_work),
      (SELECT MIN(available_at) FROM campaign_windows WHERE available_at > statement_timestamp())
    ) AS next_work_at
  )
  SELECT jsonb_build_object(
    'nextWorkAt', next_work_at,
    'wakeAt', next_work_at - INTERVAL '30 minutes',
    'broadcastIds', COALESCE((SELECT jsonb_agg(id ORDER BY updated_at, id) FROM ready), '[]'::jsonb),
    'blockedQuotas', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'accountId', account_id, 'used', used, 'cap', cap, 'remaining', remaining
    )) FROM quotas WHERE remaining = 0), '[]'::jsonb)
  ) FROM timing;
$$;

CREATE OR REPLACE FUNCTION public.get_whatsapp_delivery_forecast_inputs(p_default_cap INTEGER DEFAULT 240)
RETURNS JSONB LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH queue_rows AS MATERIALIZED (
    SELECT q.account_id, q.broadcast_id, b.status, v.portfolio_id,
      a.message_delay_min_seconds, a.message_delay_max_seconds,
      (q.status = 'processing' AND q.claimed_until > statement_timestamp()
        AND r.attempt_started_at > statement_timestamp() - INTERVAL '15 seconds') AS sending_now,
      CASE WHEN b.status IN ('sending', 'scheduled') AND r.attempt_started_at IS NULL
          AND v.portfolio_id IS NOT NULL AND a.status = 'active' AND NOT a.sending_paused
          AND cfg.status = 'connected'
        THEN GREATEST(statement_timestamp(), q.next_retry_at, s.cooldown_until, s.next_send_at,
          CASE WHEN b.status = 'scheduled' THEN b.scheduled_at END)
      END AS ready_at,
      q.created_at
    FROM public.whatsapp_message_queue AS q
    JOIN public.broadcasts AS b ON b.id = q.broadcast_id AND b.account_id = q.account_id
    JOIN public.broadcast_recipients AS r ON r.id = q.id AND r.status = 'pending'
    JOIN public.accounts AS a ON a.id = q.account_id
    LEFT JOIN public.whatsapp_config AS cfg ON cfg.account_id = q.account_id
    LEFT JOIN public.whatsapp_verified_portfolios AS v ON v.account_id = q.account_id
    LEFT JOIN public.broadcast_queue_senders AS s ON s.account_id = q.account_id
    WHERE q.status IN ('pending', 'processing')
      AND (b.status IN ('sending', 'scheduled', 'paused') OR
        (b.status = 'cancelled' AND q.status = 'processing' AND q.claimed_until > statement_timestamp()
          AND r.attempt_started_at > statement_timestamp() - INTERVAL '15 seconds'))
  ), campaigns AS (
    SELECT account_id, broadcast_id,
      MIN(message_delay_min_seconds)::INTEGER AS delay_min_seconds,
      MIN(message_delay_max_seconds)::INTEGER AS delay_max_seconds,
      (COUNT(*) FILTER (WHERE sending_now))::INTEGER AS sending_now,
      (COUNT(*) FILTER (WHERE sending_now IS NOT TRUE AND status <> 'cancelled'))::INTEGER AS pending
    FROM queue_rows GROUP BY account_id, broadcast_id
  ), entries AS (
    SELECT broadcast_id, portfolio_id, ready_at, MIN(created_at) AS priority, COUNT(*)::INTEGER AS count
    FROM queue_rows WHERE ready_at IS NOT NULL
    GROUP BY broadcast_id, portfolio_id, ready_at
    ORDER BY ready_at, priority, broadcast_id
    LIMIT 20000
  ), groups AS (
    SELECT portfolio_id, MIN(account_id::text)::UUID AS sample_account FROM queue_rows
    WHERE ready_at IS NOT NULL GROUP BY portfolio_id
  ), policies AS (
    SELECT g.portfolio_id, p.cap FROM groups AS g
    CROSS JOIN LATERAL public.get_whatsapp_portfolio_quota(g.sample_account, p_default_cap) AS p
  ), recent AS (
    SELECT u.phone, u.used_at + INTERVAL '24 hours' AS expires_at,
      COALESCE(u.portfolio_id, CASE WHEN u.used_at >= v.config_updated_at THEN v.portfolio_id END) AS portfolio_id
    FROM public.whatsapp_queue_daily_usage AS u
    LEFT JOIN public.whatsapp_verified_portfolios AS v ON v.account_id = u.account_id
    WHERE u.used_at > statement_timestamp() - INTERVAL '24 hours'
    UNION ALL
    SELECT q.phone, r.sent_at + INTERVAL '24 hours',
      CASE WHEN r.sent_at >= v.config_updated_at THEN v.portfolio_id END
    FROM public.whatsapp_message_queue AS q JOIN public.broadcast_recipients AS r ON r.id = q.id
    LEFT JOIN public.whatsapp_verified_portfolios AS v ON v.account_id = q.account_id
    WHERE q.status = 'sent' AND q.updated_at > statement_timestamp() - INTERVAL '24 hours'
      AND r.sent_at > statement_timestamp() - INTERVAL '24 hours'
      AND NOT EXISTS (SELECT 1 FROM public.whatsapp_queue_daily_usage AS u
        WHERE u.recipient_id = q.id AND u.used_at >= r.sent_at)
  ), expiries AS (
    SELECT p.portfolio_id, r.phone, MAX(r.expires_at) AS expires_at
    FROM policies AS p JOIN recent AS r ON r.portfolio_id IS NULL OR r.portfolio_id = p.portfolio_id
    WHERE r.phone ~ '^[1-9][0-9]{7,14}$' GROUP BY p.portfolio_id, r.phone
  )
  SELECT jsonb_build_object(
    'observedAt', statement_timestamp(),
    'campaigns', COALESCE((SELECT jsonb_agg(jsonb_build_object(
      'accountId', account_id, 'id', broadcast_id,
      'delayMinSeconds', delay_min_seconds, 'delayMaxSeconds', delay_max_seconds,
      'sendingNow', sending_now, 'pending', pending)) FROM campaigns), '[]'::JSONB),
    'entries', COALESCE((SELECT jsonb_agg(jsonb_build_object('campaignId', broadcast_id, 'portfolioId', portfolio_id,
      'readyAt', ready_at, 'count', count) ORDER BY ready_at, priority, broadcast_id) FROM entries), '[]'::JSONB),
    'portfolios', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', p.portfolio_id, 'cap', p.cap,
      'expiries', COALESCE((SELECT jsonb_agg(e.expires_at ORDER BY e.expires_at DESC) FROM (
        SELECT expires_at FROM expiries WHERE portfolio_id = p.portfolio_id
        ORDER BY expires_at DESC LIMIT p.cap
      ) AS e), '[]'::JSONB))) FROM policies AS p), '[]'::JSONB)
  );
$$;
