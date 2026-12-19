import type { SupabaseClient } from '@supabase/supabase-js';
import { DELIVERY_TIME_ZONE } from '@/lib/whatsapp/delivery-plan';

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
  broadcastDailyStartTime: string | null;
}

interface AccountControlRow {
  status?: string | null;
  sending_paused?: boolean | null;
  sending_pause_reason?: string | null;
  daily_message_cap?: number | null;
  message_delay_min_seconds?: number | null;
  message_delay_max_seconds?: number | null;
  broadcast_daily_start_time?: string | null;
}

const DAILY_START_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidDailyStartTime(value: unknown): value is string {
  return typeof value === 'string' && DAILY_START_TIME_RE.test(value);
}

function localParts(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
}

/**
 * Convert a local wall-clock time (e.g. '08:00') on a given calendar date in
 * `timeZone` into a UTC epoch millisecond timestamp.
 */
function zonedTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 2; i += 1) {
    const p = localParts(guess, timeZone);
    const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    const diff = targetAsUtc - localAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

/**
 * Next future UTC ISO timestamp where the wall-clock time in `timeZone`
 * matches `startTime` ('HH:MM'). Returns today if still ahead of `nowMs`,
 * otherwise tomorrow at `startTime`.
 */
export function nextDailyStartIso(
  startTime: string,
  nowMs: number = Date.now(),
  timeZone: string = DELIVERY_TIME_ZONE,
): string {
  if (!isValidDailyStartTime(startTime)) {
    throw new Error(`Invalid daily start time: ${startTime}`);
  }
  const [hour, minute] = startTime.split(':').map(Number);
  const localNow = localParts(nowMs, timeZone);
  const todayCandidate = zonedTimeToUtcMs(
    localNow.year,
    localNow.month,
    localNow.day,
    hour,
    minute,
    timeZone,
  );
  if (todayCandidate > nowMs) return new Date(todayCandidate).toISOString();

  const tomorrow = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day + 1));
  const tomorrowCandidate = zonedTimeToUtcMs(
    tomorrow.getUTCFullYear(),
    tomorrow.getUTCMonth() + 1,
    tomorrow.getUTCDate(),
    hour,
    minute,
    timeZone,
  );
  return new Date(tomorrowCandidate).toISOString();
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

  const broadcastDailyStartTime = isValidDailyStartTime(row.broadcast_daily_start_time)
    ? row.broadcast_daily_start_time
    : null;

  return {
    paused,
    reason,
    dailyMessageCap,
    delayMinSeconds,
    delayMaxSeconds,
    broadcastDailyStartTime,
  };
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
      broadcastDailyStartTime: null,
    };
  }

  let { data, error } = await db
    .from('accounts')
    .select(
      'status, sending_paused, sending_pause_reason, daily_message_cap, message_delay_min_seconds, message_delay_max_seconds, broadcast_daily_start_time',
    )
    .eq('id', accountId)
    .maybeSingle();

  // Rolling-deploy guards: fall back cleanly before newer migrations land.
  if (error) {
    const mid = await db
      .from('accounts')
      .select(
        'status, sending_paused, sending_pause_reason, daily_message_cap, message_delay_min_seconds, message_delay_max_seconds',
      )
      .eq('id', accountId)
      .maybeSingle();
    data = mid.data as typeof data;
    error = mid.error;
  }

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
      broadcastDailyStartTime: null,
    };
  }

  return parseControlRow(data as AccountControlRow);
}
