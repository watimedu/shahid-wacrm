-- Security and index hardening migration
-- 1. Lock search_path on functions flagged by Supabase advisor (0011).
-- 2. Revoke unnecessary EXECUTE privileges on SECURITY DEFINER trigger
--    functions from PUBLIC/anon/authenticated (0028/0029).
-- 3. Revoke PUBLIC/anon EXECUTE on authenticated-only SECURITY DEFINER RPCs
--    while preserving authenticated and service_role access.
--    Note: peek_invitation(text) stays executable by anon (public /join page),
--    and is_account_member(...) stays executable because 110 public-role RLS
--    policies reference it.
-- 4. Wrap auth.uid() in (select auth.uid()) on the 7 RLS policies flagged
--    by auth_rls_initplan (0003).
-- 5. Add covering indexes for all 39 unindexed foreign keys (0001).

-- ---------------------------------------------------------------------------
-- 1. Lock mutable search_path on public functions
-- ---------------------------------------------------------------------------
ALTER FUNCTION public._bcast_cols_for_status(text)
  SET search_path = pg_catalog, public;

ALTER FUNCTION public.update_updated_at_column()
  SET search_path = pg_catalog, public;

ALTER FUNCTION public.update_ai_knowledge_documents_updated_at()
  SET search_path = pg_catalog, public;

ALTER FUNCTION public.update_ai_configs_updated_at()
  SET search_path = pg_catalog, public;

-- ---------------------------------------------------------------------------
-- 2. Trigger-only SECURITY DEFINER functions: block direct RPC execution
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.broadcast_recipient_aggregate_trigger()
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.guard_consent_for_excluded()
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.handle_new_user()
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.notify_conversation_assigned()
  FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.revoke_consent_on_exclusion()
  FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. Authenticated-only SECURITY DEFINER RPCs: revoke PUBLIC & anon
-- ---------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.redeem_invitation(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.remove_account_member(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_account_member(uuid)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.set_member_role(uuid, public.account_role_enum)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_member_role(uuid, public.account_role_enum)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.touch_presence(text)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.touch_presence(text)
  TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.transfer_account_ownership(uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_account_ownership(uuid)
  TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4. Fix auth_rls_initplan on 7 RLS policies (same semantics, cached uid)
-- ---------------------------------------------------------------------------
ALTER POLICY accounts_select ON public.accounts
  USING (EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.user_id = (SELECT auth.uid())
      AND p.account_id = accounts.id
  ));

ALTER POLICY notifications_select ON public.notifications
  USING ((SELECT auth.uid()) = user_id AND public.is_account_member(account_id));

ALTER POLICY notifications_update ON public.notifications
  USING ((SELECT auth.uid()) = user_id AND public.is_account_member(account_id))
  WITH CHECK ((SELECT auth.uid()) = user_id AND public.is_account_member(account_id));

ALTER POLICY platform_admins_select_self ON public.platform_admins
  USING (user_id = (SELECT auth.uid()));

ALTER POLICY profiles_insert ON public.profiles
  WITH CHECK ((SELECT auth.uid()) = user_id);

ALTER POLICY profiles_select ON public.profiles
  USING ((SELECT auth.uid()) = user_id OR public.is_account_member(account_id));

ALTER POLICY profiles_update ON public.profiles
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

-- ---------------------------------------------------------------------------
-- 5. Covering indexes for all 39 unindexed foreign keys
-- ---------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_account_invitations_accepted_by_user_id
  ON public.account_invitations (accepted_by_user_id);

CREATE INDEX IF NOT EXISTS idx_account_invitations_created_by_user_id
  ON public.account_invitations (created_by_user_id);

CREATE INDEX IF NOT EXISTS idx_ai_configs_created_by
  ON public.ai_configs (created_by);

CREATE INDEX IF NOT EXISTS idx_ai_configs_handoff_agent_id
  ON public.ai_configs (handoff_agent_id);

CREATE INDEX IF NOT EXISTS idx_ai_knowledge_documents_created_by
  ON public.ai_knowledge_documents (created_by);

CREATE INDEX IF NOT EXISTS idx_ai_usage_log_conversation_id
  ON public.ai_usage_log (conversation_id);

CREATE INDEX IF NOT EXISTS idx_api_keys_created_by
  ON public.api_keys (created_by);

CREATE INDEX IF NOT EXISTS idx_automation_logs_contact_id
  ON public.automation_logs (contact_id);

CREATE INDEX IF NOT EXISTS idx_automation_pending_executions_automation_id
  ON public.automation_pending_executions (automation_id);

CREATE INDEX IF NOT EXISTS idx_automation_pending_executions_contact_id
  ON public.automation_pending_executions (contact_id);

CREATE INDEX IF NOT EXISTS idx_automation_pending_executions_log_id
  ON public.automation_pending_executions (log_id);

CREATE INDEX IF NOT EXISTS idx_automation_pending_executions_parent_step_id
  ON public.automation_pending_executions (parent_step_id);

CREATE INDEX IF NOT EXISTS idx_automation_pending_executions_user_id
  ON public.automation_pending_executions (user_id);

CREATE INDEX IF NOT EXISTS idx_broadcasts_user_id
  ON public.broadcasts (user_id);

CREATE INDEX IF NOT EXISTS idx_contact_custom_values_custom_field_id
  ON public.contact_custom_values (custom_field_id);

CREATE INDEX IF NOT EXISTS idx_contact_exclusions_created_by
  ON public.contact_exclusions (created_by);

CREATE INDEX IF NOT EXISTS idx_contact_lists_created_by
  ON public.contact_lists (created_by);

CREATE INDEX IF NOT EXISTS idx_contact_notes_contact_id
  ON public.contact_notes (contact_id);

CREATE INDEX IF NOT EXISTS idx_contact_notes_user_id
  ON public.contact_notes (user_id);

CREATE INDEX IF NOT EXISTS idx_contacts_consent_recorded_by
  ON public.contacts (consent_recorded_by);

CREATE INDEX IF NOT EXISTS idx_conversations_contact_id_account_id
  ON public.conversations (contact_id, account_id);

CREATE INDEX IF NOT EXISTS idx_custom_fields_user_id
  ON public.custom_fields (user_id);

CREATE INDEX IF NOT EXISTS idx_deals_contact_id
  ON public.deals (contact_id);

CREATE INDEX IF NOT EXISTS idx_deals_conversation_id
  ON public.deals (conversation_id);

CREATE INDEX IF NOT EXISTS idx_deals_user_id
  ON public.deals (user_id);

CREATE INDEX IF NOT EXISTS idx_flow_runs_contact_id
  ON public.flow_runs (contact_id);

CREATE INDEX IF NOT EXISTS idx_flow_runs_conversation_id
  ON public.flow_runs (conversation_id);

CREATE INDEX IF NOT EXISTS idx_flow_runs_last_prompt_message_id
  ON public.flow_runs (last_prompt_message_id);

CREATE INDEX IF NOT EXISTS idx_flow_runs_user_id
  ON public.flow_runs (user_id);

CREATE INDEX IF NOT EXISTS idx_notifications_account_id
  ON public.notifications (account_id);

CREATE INDEX IF NOT EXISTS idx_notifications_actor_user_id
  ON public.notifications (actor_user_id);

CREATE INDEX IF NOT EXISTS idx_notifications_contact_id
  ON public.notifications (contact_id);

CREATE INDEX IF NOT EXISTS idx_notifications_conversation_id
  ON public.notifications (conversation_id);

CREATE INDEX IF NOT EXISTS idx_pipelines_user_id
  ON public.pipelines (user_id);

CREATE INDEX IF NOT EXISTS idx_quick_replies_user_id
  ON public.quick_replies (user_id);

CREATE INDEX IF NOT EXISTS idx_tags_user_id
  ON public.tags (user_id);

CREATE INDEX IF NOT EXISTS idx_webhook_endpoints_created_by
  ON public.webhook_endpoints (created_by);

CREATE INDEX IF NOT EXISTS idx_whatsapp_config_user_id
  ON public.whatsapp_config (user_id);

CREATE INDEX IF NOT EXISTS idx_whatsapp_message_queue_account_id
  ON public.whatsapp_message_queue (account_id);
