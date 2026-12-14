import { describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';

import {
  getAccountSendingControl,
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
        }),
        'a-1',
      ),
    ).resolves.toEqual({
      paused: false,
      reason: null,
      dailyMessageCap: 200,
      delayMinSeconds: 30,
      delayMaxSeconds: 60,
    });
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
    });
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
