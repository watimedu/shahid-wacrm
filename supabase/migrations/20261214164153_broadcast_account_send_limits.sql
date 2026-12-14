-- The optional CRM ceilings constrain one account without reducing the
-- Meta portfolio limit available to the other accounts in that portfolio.
CREATE TABLE public.whatsapp_broadcast_account_limits (
  account_id UUID PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  crm_ceiling INTEGER NOT NULL CHECK (crm_ceiling BETWEEN 1 AND 1000000),
  daily_message_limit INTEGER NOT NULL CHECK (daily_message_limit BETWEEN 1 AND crm_ceiling)
);
ALTER TABLE public.whatsapp_broadcast_account_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_broadcast_account_limits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.whatsapp_broadcast_account_limits TO service_role;

ALTER FUNCTION public.get_whatsapp_portfolio_quota_snapshot(UUID, INTEGER, BOOLEAN)
  RENAME TO get_whatsapp_meta_quota_snapshot;

CREATE FUNCTION public.get_whatsapp_portfolio_quota_snapshot(
  p_account_id UUID, p_default_cap INTEGER, p_include_next_slot BOOLEAN
) RETURNS TABLE(used INTEGER, cap INTEGER, remaining INTEGER, verified BOOLEAN, meta_cap INTEGER,
  guarded_used INTEGER, next_slot_at TIMESTAMPTZ)
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE local_limit INTEGER;
BEGIN
  SELECT l.daily_message_limit INTO local_limit
  FROM public.whatsapp_broadcast_account_limits AS l WHERE l.account_id = p_account_id;

  IF NOT FOUND THEN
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
    -- Preserve a recorded acceptance even when its quota reservation was released.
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
  ), quota AS (
    SELECT u.quantity, LEAST(m.cap, local_limit) AS effective_cap, m.verified, m.meta_cap,
      LEAST(m.cap - m.guarded_used, local_limit - u.quantity) AS free_slots,
      m.next_slot_at AS portfolio_next_slot
    FROM account_usage AS u
    CROSS JOIN public.get_whatsapp_meta_quota_snapshot(p_account_id, p_default_cap, p_include_next_slot) AS m
  )
  SELECT q.quantity, q.effective_cap, GREATEST(0, q.free_slots), q.verified, q.meta_cap,
    -- The atomic reservation permits equality because it already counts the claim.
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

CREATE OR REPLACE FUNCTION public.get_whatsapp_portfolio_quota(p_account_id UUID, p_default_cap INTEGER DEFAULT 240)
RETURNS TABLE(used INTEGER, cap INTEGER, remaining INTEGER, verified BOOLEAN, meta_cap INTEGER, guarded_used INTEGER)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT q.used, q.cap, q.remaining, q.verified, q.meta_cap, q.guarded_used
  FROM public.get_whatsapp_portfolio_quota_snapshot(p_account_id, p_default_cap, false) AS q;
$$;
