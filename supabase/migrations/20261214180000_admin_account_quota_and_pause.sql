-- Platform-admin per-account sending controls:
--   1. daily_message_cap: custom 24-hour sending allowance allotted by the
--      platform admin, bounded by Meta's verified policy tier.
--   2. sending_paused / sending_pause_reason: temporary outbound pause
--      controlled exclusively by platform admins (e.g. when a number turns
--      Red or low quality).

ALTER TABLE public.accounts
  ADD COLUMN IF NOT EXISTS daily_message_cap INTEGER,
  ADD COLUMN IF NOT EXISTS sending_paused BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS sending_pause_reason TEXT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'accounts_daily_message_cap_valid'
      AND conrelid = 'public.accounts'::regclass
  ) THEN
    ALTER TABLE public.accounts
      ADD CONSTRAINT accounts_daily_message_cap_valid
      CHECK (daily_message_cap IS NULL OR daily_message_cap BETWEEN 1 AND 1000000);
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
  ) AND current_user NOT IN ('postgres', 'service_role') THEN
    RAISE EXCEPTION 'Account sending controls are platform-managed'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_account_sending_controls_platform_only() FROM PUBLIC;

DROP TRIGGER IF EXISTS enforce_account_sending_controls_platform_only ON public.accounts;
CREATE TRIGGER enforce_account_sending_controls_platform_only
  BEFORE UPDATE ON public.accounts
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_account_sending_controls_platform_only();

-- Combine accounts.daily_message_cap (admin-allotted) and legacy
-- whatsapp_broadcast_account_limits while preserving Meta's portfolio
-- ceiling via get_whatsapp_meta_quota_snapshot.
CREATE OR REPLACE FUNCTION public.get_whatsapp_portfolio_quota_snapshot(
  p_account_id UUID, p_default_cap INTEGER, p_include_next_slot BOOLEAN
) RETURNS TABLE(used INTEGER, cap INTEGER, remaining INTEGER, verified BOOLEAN, meta_cap INTEGER,
  guarded_used INTEGER, next_slot_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  local_limit INTEGER;
  has_admin_cap BOOLEAN := false;
BEGIN
  SELECT COALESCE(a.daily_message_cap, l.daily_message_limit), (a.daily_message_cap IS NOT NULL)
    INTO local_limit, has_admin_cap
  FROM public.accounts AS a
  LEFT JOIN public.whatsapp_broadcast_account_limits AS l ON l.account_id = a.id
  WHERE a.id = p_account_id;

  IF local_limit IS NULL THEN
    RETURN QUERY SELECT * FROM public.get_whatsapp_meta_quota_snapshot(
      p_account_id, p_default_cap, p_include_next_slot);
    RETURN;
  END IF;

  RETURN QUERY
  WITH account_expiries AS MATERIALIZED (
    SELECT u.used_at + INTERVAL '24 hours' AS expires_at
    FROM public.whatsapp_queue_daily_usage AS u
    WHERE u.account_id = p_account_id AND u.used_at > statement_timestamp() - INTERVAL '24 hours'
    UNION ALL
    SELECT q.claimed_until FROM public.whatsapp_message_queue AS q
    WHERE q.account_id = p_account_id AND q.status = 'processing'
      AND q.claimed_until > statement_timestamp()
      AND NOT EXISTS (
        SELECT 1 FROM public.whatsapp_queue_daily_usage AS u
        WHERE u.recipient_id = q.id AND u.claim_token = q.claim_token
          AND u.used_at > statement_timestamp() - INTERVAL '24 hours'
      )
    UNION ALL
    SELECT r.sent_at + INTERVAL '24 hours'
    FROM public.broadcast_recipients AS r JOIN public.broadcasts AS b ON b.id = r.broadcast_id
    WHERE b.account_id = p_account_id AND r.sent_at > statement_timestamp() - INTERVAL '24 hours'
      AND r.whatsapp_message_id IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM public.whatsapp_queue_daily_usage AS u
        WHERE u.recipient_id = r.id AND u.used_at >= r.sent_at
      )
  ), account_usage AS (
    SELECT COUNT(*)::INTEGER AS quantity FROM account_expiries
  ), meta AS (
    SELECT m.*,
      CASE
        WHEN has_admin_cap THEN COALESCE(m.meta_cap, 250)
        ELSE m.cap
      END AS meta_ceiling
    FROM public.get_whatsapp_meta_quota_snapshot(p_account_id, p_default_cap, p_include_next_slot) AS m
  ), quota AS (
    SELECT u.quantity,
      LEAST(m.meta_ceiling, local_limit) AS effective_cap,
      m.verified, m.meta_cap,
      LEAST(m.meta_ceiling - m.guarded_used, local_limit - u.quantity) AS free_slots,
      m.next_slot_at AS portfolio_next_slot
    FROM account_usage AS u
    CROSS JOIN meta AS m
  )
  SELECT q.quantity, q.effective_cap, GREATEST(0, q.free_slots), q.verified, q.meta_cap,
    q.effective_cap - q.free_slots,
    GREATEST(q.portfolio_next_slot, CASE WHEN p_include_next_slot AND q.quantity >= local_limit THEN (
      SELECT e.expires_at FROM account_expiries AS e
      ORDER BY e.expires_at DESC LIMIT 1 OFFSET (local_limit - 1)
    ) END)
  FROM quota AS q;
END;
$$;

REVOKE ALL ON FUNCTION public.get_whatsapp_portfolio_quota_snapshot(UUID, INTEGER, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_whatsapp_portfolio_quota_snapshot(UUID, INTEGER, BOOLEAN) TO service_role;

CREATE OR REPLACE FUNCTION public.claim_whatsapp_batch(
  batch_limit INTEGER DEFAULT 15,
  daily_cap INTEGER DEFAULT 240,
  p_broadcast_id UUID DEFAULT NULL,
  p_claim_token UUID DEFAULT gen_random_uuid()
) RETURNS SETOF public.whatsapp_message_queue LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  slots INTEGER;
  campaign_account UUID;
  account_active BOOLEAN;
BEGIN
  -- Serialize quota checks and reservations even across different senders.
  PERFORM pg_advisory_xact_lock(71291, 240);
  SELECT b.account_id, (a.status = 'active' AND NOT a.sending_paused)
    INTO campaign_account, account_active
  FROM public.broadcasts AS b
  JOIN public.accounts AS a ON a.id = b.account_id
  WHERE b.id = p_broadcast_id;
  IF NOT COALESCE(account_active, false) THEN RETURN; END IF;

  SELECT quota.remaining INTO slots FROM public.get_whatsapp_portfolio_quota(campaign_account, daily_cap) AS quota;
  IF slots <= 0 THEN RETURN; END IF;

  RETURN QUERY WITH due AS (
    SELECT q.id, COALESCE(c.phone_normalized, '') AS phone
    FROM public.whatsapp_message_queue AS q
    JOIN public.broadcasts AS b ON b.id = q.broadcast_id AND b.account_id = q.account_id
    JOIN public.accounts AS a ON a.id = q.account_id
    JOIN public.broadcast_recipients AS r ON r.id = q.id AND r.status = 'pending'
    LEFT JOIN public.contacts AS c ON c.id = r.contact_id AND c.account_id = q.account_id
    WHERE (p_broadcast_id IS NULL OR b.id = p_broadcast_id) AND b.status = 'sending'
      AND a.status = 'active' AND NOT a.sending_paused
      AND q.next_retry_at <= clock_timestamp()
      AND (q.status = 'pending' OR (q.status = 'processing' AND q.claimed_until <= clock_timestamp()))
      AND NOT EXISTS (
        SELECT 1 FROM public.broadcast_queue_senders AS s WHERE s.account_id = q.account_id AND s.cooldown_until > clock_timestamp()
      )
    ORDER BY q.next_retry_at, q.created_at, q.id
    LIMIT LEAST(GREATEST(COALESCE(batch_limit, 15), 1), 15, slots)
    FOR UPDATE OF q SKIP LOCKED
  ), claimed AS (
    UPDATE public.whatsapp_message_queue AS q
    SET status = 'processing', phone = due.phone, claim_token = p_claim_token,
        claimed_until = clock_timestamp() + INTERVAL '2 minutes', updated_at = clock_timestamp()
    FROM due WHERE q.id = due.id RETURNING q.*
  )
  SELECT * FROM claimed ORDER BY next_retry_at, created_at, id;
END;
$$;

CREATE OR REPLACE FUNCTION public.begin_whatsapp_queue_send(
  p_recipient_id UUID, p_claim_token UUID, p_phone TEXT, p_default_cap INTEGER DEFAULT 240
) RETURNS BOOLEAN LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  campaign_id UUID;
  campaign_account UUID;
  account_active BOOLEAN;
  portfolio TEXT;
BEGIN
  SELECT broadcast_id INTO campaign_id FROM public.broadcast_recipients WHERE id = p_recipient_id;
  IF NOT FOUND THEN RETURN false; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('broadcast-delivery:' || campaign_id::text, 0));
  PERFORM pg_advisory_xact_lock(71291, 240);

  SELECT b.account_id, (a.status = 'active' AND NOT a.sending_paused)
    INTO campaign_account, account_active
  FROM public.broadcasts AS b
  JOIN public.accounts AS a ON a.id = b.account_id
  WHERE b.id = campaign_id;
  IF NOT COALESCE(account_active, false) THEN RETURN false; END IF;

  IF EXISTS (SELECT 1 FROM public.get_whatsapp_portfolio_quota(campaign_account, p_default_cap) AS quota
    WHERE quota.guarded_used > quota.cap) THEN RETURN false; END IF;
  SELECT v.portfolio_id INTO portfolio FROM public.whatsapp_verified_portfolios AS v WHERE v.account_id = campaign_account;

  UPDATE public.broadcast_recipients AS r
  SET attempt_started_at = clock_timestamp(), attempt_count = r.attempt_count + 1
  WHERE r.id = p_recipient_id AND r.status = 'pending' AND r.attempt_started_at IS NULL
    AND EXISTS (
      SELECT 1 FROM public.whatsapp_message_queue AS q
      JOIN public.broadcasts AS b ON b.id = q.broadcast_id AND b.status = 'sending'
      JOIN public.accounts AS a ON a.id = b.account_id AND a.status = 'active' AND NOT a.sending_paused
      JOIN public.contacts AS c ON c.id = r.contact_id AND c.account_id = q.account_id
      WHERE q.id = r.id AND q.status = 'processing' AND q.claim_token = p_claim_token
        AND q.claimed_until > clock_timestamp() AND q.phone = p_phone AND c.phone_normalized = p_phone
    );
  IF NOT FOUND THEN RETURN false; END IF;

  INSERT INTO public.whatsapp_queue_daily_usage (recipient_id, claim_token, phone, account_id, portfolio_id, used_at)
  VALUES (p_recipient_id, p_claim_token, p_phone, campaign_account, portfolio, clock_timestamp() + INTERVAL '10 seconds');
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_broadcast_worker_plan(p_default_cap INTEGER)
RETURNS JSONB
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH campaign_windows AS MATERIALIZED (
    SELECT b.id, b.account_id, b.updated_at,
      GREATEST(statement_timestamp(), s.locked_until, s.cooldown_until,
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
      (q.status = 'processing' AND q.claimed_until > statement_timestamp()
        AND r.attempt_started_at > statement_timestamp() - INTERVAL '15 seconds') AS sending_now,
      CASE WHEN b.status IN ('sending', 'scheduled') AND r.attempt_started_at IS NULL
          AND v.portfolio_id IS NOT NULL AND a.status = 'active' AND NOT a.sending_paused
          AND cfg.status = 'connected'
        THEN GREATEST(statement_timestamp(), q.next_retry_at, s.cooldown_until,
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
    'campaigns', COALESCE((SELECT jsonb_agg(jsonb_build_object('accountId', account_id, 'id', broadcast_id,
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
