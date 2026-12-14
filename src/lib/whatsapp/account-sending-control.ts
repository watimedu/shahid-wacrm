import type { SupabaseClient } from '@supabase/supabase-js';

export const ACCOUNT_SENDING_PAUSED_MESSAGE =
  'WhatsApp sending is temporarily paused for this account by the platform administrator.';

export const DEFAULT_MESSAGE_DELAY_MIN_SECONDS = 30;
export const DEFAULT_MESSAGE_DELAY_MAX_SECONDS = 60;
export const MAX_MESSAGE_DELAY_SECONDS = 3600;

export interface AccountSendingControl {
  paused: boolean;
  reason: string | null;
  dailyMessageCap: number | null;
  delayMinSeconds: number | null;
  delayMaxSeconds: number | null;
}

interface AccountControlRow {
  status?: string | null;
  sending_paused?: boolean | null;
  sending_pause_reason?: string | null;
  daily_message_cap?: number | null;
  message_delay_min_seconds?: number | null;
  message_delay_max_seconds?: number | null;
}

function parseControlRow(row: AccountControlRow): AccountSendingControl {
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
  const rawMin = row.message_delay_min_seconds;
  const rawMax = row.message_delay_max_seconds;
  const hasDelay =
    typeof rawMin === 'number' &&
    Number.isInteger(rawMin) &&
    typeof rawMax === 'number' &&
    Number.isInteger(rawMax);
  const delayMinSeconds = hasDelay
    ? Math.max(0, Math.min(MAX_MESSAGE_DELAY_SECONDS, rawMin))
    : null;
  const delayMaxSeconds =
    hasDelay && delayMinSeconds !== null
      ? Math.max(delayMinSeconds, Math.min(MAX_MESSAGE_DELAY_SECONDS, rawMax))
      : null;

  return { paused, reason, dailyMessageCap, delayMinSeconds, delayMaxSeconds };
}

export function pickRandomDelayMs(
  minSeconds: number,
  maxSeconds: number,
  random: () => number = Math.random,
): number {
  const minMs = Math.max(0, Math.round(minSeconds * 1000));
  const maxMs = Math.max(minMs, Math.round(maxSeconds * 1000));
  if (maxMs === minMs) return minMs;
  const roll = Math.min(0.999999999999, Math.max(0, random()));
  return minMs + Math.floor(roll * (maxMs - minMs + 1));
}

export async function getAccountSendingControl(
  db: SupabaseClient,
  accountId: string,
): Promise<AccountSendingControl> {
  if (typeof (db as { from?: unknown })?.from !== 'function') {
    return {
      paused: false,
      reason: null,
      dailyMessageCap: null,
      delayMinSeconds: null,
      delayMaxSeconds: null,
    };
  }

  let { data, error } = await db
    .from('accounts')
    .select(
      'status, sending_paused, sending_pause_reason, daily_message_cap, message_delay_min_seconds, message_delay_max_seconds',
    )
    .eq('id', accountId)
    .maybeSingle();

  // Rolling-deploy guard: fall back cleanly before migration 20261215000000 lands.
  if (error) {
    const fallback = await db
      .from('accounts')
      .select('status, sending_paused, sending_pause_reason, daily_message_cap')
      .eq('id', accountId)
      .maybeSingle();
    data = fallback.data as typeof data;
    error = fallback.error;
  }

  if (error || !data) {
    return {
      paused: false,
      reason: null,
      dailyMessageCap: null,
      delayMinSeconds: null,
      delayMaxSeconds: null,
    };
  }

  return parseControlRow(data as AccountControlRow);
}
