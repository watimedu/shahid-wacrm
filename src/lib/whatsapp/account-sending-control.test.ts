import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  getAccountSendingControl,
  nextDailyStartIso,
  pickRandomDelayMs,
} from './account-sending-control';

function mockDb(row: Record<string, unknown> | null, error: unknown = null) {
  return {
    from: () => {
      const chain = {
        select: () => chain,
        eq: () => chain,
        maybeSingle: async () => ({ data: row, error }),
      };
      return chain;
    },
  } as unknown as SupabaseClient;
}

describe('getAccountSendingControl', () => {
  it('returns unpaused defaults when row is absent or active', async () => {
    await expect(getAccountSendingControl(mockDb(null), 'a-1')).resolves.toEqual({
      paused: false,
      reason: null,
      dailyMessageCap: null,
      delayMinSeconds: null,
      delayMaxSeconds: null,
      broadcastDailyStartTime: null,
    });
    await expect(
      getAccountSendingControl(
        mockDb({
          status: 'active',
          sending_paused: false,
          sending_pause_reason: null,
          daily_message_cap: 200,
          message_delay_min_seconds: 30,
          message_delay_max_seconds: 60,
          broadcast_daily_start_time: '08:00',
        }),
        'a-1',
      ),
    ).resolves.toEqual({
      paused: false,
      reason: null,
      dailyMessageCap: 200,
      delayMinSeconds: 30,
      delayMaxSeconds: 60,
      broadcastDailyStartTime: '08:00',
    });
  });

  it('ignores invalid broadcast_daily_start_time values', async () => {
    await expect(
      getAccountSendingControl(
        mockDb({
          status: 'active',
          sending_paused: false,
          broadcast_daily_start_time: '25:99',
        }),
        'a-1',
      ),
    ).resolves.toMatchObject({ broadcastDailyStartTime: null });
  });

  it('marks sending paused when sending_paused is true or account is inactive', async () => {
    await expect(
      getAccountSendingControl(
        mockDb({ status: 'active', sending_paused: true, sending_pause_reason: '  Red quality  ', daily_message_cap: 100 }),
        'a-1',
      ),
    ).resolves.toEqual({
      paused: true,
      reason: 'Red quality',
      dailyMessageCap: 100,
      delayMinSeconds: null,
      delayMaxSeconds: null,
      broadcastDailyStartTime: null,
    });

    await expect(
      getAccountSendingControl(
        mockDb({ status: 'suspended', sending_paused: false, sending_pause_reason: null, daily_message_cap: null }),
        'a-1',
      ),
    ).resolves.toEqual({
      paused: true,
      reason: null,
      dailyMessageCap: null,
      delayMinSeconds: null,
      delayMaxSeconds: null,
      broadcastDailyStartTime: null,
    });
  });
});

describe('nextDailyStartIso', () => {
  it('returns tomorrow 08:00 PKT when called at 21:55 PKT', () => {
    const nowMs = Date.parse('2026-12-19T16:55:00.000Z'); // 21:55 PKT
    expect(nextDailyStartIso('08:00', nowMs)).toBe('2026-12-20T03:00:00.000Z');
  });

  it('returns same-day 08:00 PKT when called before 08:00 PKT', () => {
    const nowMs = Date.parse('2026-12-19T22:00:00.000Z'); // 2026-12-20 03:00 PKT
    expect(nextDailyStartIso('08:00', nowMs)).toBe('2026-12-20T03:00:00.000Z');

    const fiveMinBefore = Date.parse('2026-12-20T02:55:00.000Z'); // 2026-12-20 07:55 PKT
    expect(nextDailyStartIso('08:00', fiveMinBefore)).toBe('2026-12-20T03:00:00.000Z');
  });

  it('returns next-day 08:00 PKT when called at or after 08:00 PKT', () => {
    const exact = Date.parse('2026-12-20T03:00:00.000Z'); // 2026-12-20 08:00 PKT
    expect(nextDailyStartIso('08:00', exact)).toBe('2026-12-21T03:00:00.000Z');
  });

  it('throws on invalid HH:MM input', () => {
    expect(() => nextDailyStartIso('8:00')).toThrow();
  });
});

describe('pickRandomDelayMs', () => {
  it('picks inclusive bounds in milliseconds across min..max', () => {
    expect(pickRandomDelayMs(30, 60, () => 0)).toBe(30_000);
    expect(pickRandomDelayMs(30, 60, () => 0.999999)).toBe(60_000);
    expect(pickRandomDelayMs(30, 60, () => 0.5)).toBe(45_000);
    expect(pickRandomDelayMs(45, 45, () => 0.7)).toBe(45_000);
  });
});
