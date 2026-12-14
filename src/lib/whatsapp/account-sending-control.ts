import type { SupabaseClient } from '@supabase/supabase-js';

export const ACCOUNT_SENDING_PAUSED_MESSAGE =
  'WhatsApp sending is temporarily paused for this account by the platform administrator.';

export interface AccountSendingControl {
  paused: boolean;
  reason: string | null;
  dailyMessageCap: number | null;
}

export async function getAccountSendingControl(
  db: SupabaseClient,
  accountId: string,
): Promise<AccountSendingControl> {
  if (typeof (db as { from?: unknown })?.from !== 'function') {
    return { paused: false, reason: null, dailyMessageCap: null };
  }

  const { data, error } = await db
    .from('accounts')
    .select('status, sending_paused, sending_pause_reason, daily_message_cap')
    .eq('id', accountId)
    .maybeSingle();

  if (error || !data) {
    return { paused: false, reason: null, dailyMessageCap: null };
  }

  const row = data as {
    status?: string | null;
    sending_paused?: boolean | null;
    sending_pause_reason?: string | null;
    daily_message_cap?: number | null;
  };
  const inactive = typeof row.status === 'string' && row.status !== 'active';
  const paused = row.sending_paused === true || inactive;
  const reason =
    typeof row.sending_pause_reason === 'string' && row.sending_pause_reason.trim()
      ? row.sending_pause_reason.trim()
      : null;
  const dailyMessageCap =
    typeof row.daily_message_cap === 'number' && Number.isInteger(row.daily_message_cap)
      ? row.daily_message_cap
      : null;

  return { paused, reason, dailyMessageCap };
}
