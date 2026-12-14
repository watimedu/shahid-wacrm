import { describe, expect, it } from 'vitest';

import {
  generateTempPassword,
  normalizeCollegeStatus,
  validateCollegeUpdate,
  validateNewCollege,
} from './colleges';

describe('validateNewCollege', () => {
  it('trims fields and lowercases the email', () => {
    expect(
      validateNewCollege({ collegeName: '  Watim College ', adminName: ' Ali ', adminEmail: ' Ali@Example.COM ' }),
    ).toEqual({ ok: true, value: { collegeName: 'Watim College', adminName: 'Ali', adminEmail: 'ali@example.com' } });
  });

  it.each([
    [{ collegeName: 'A', adminName: 'Ali', adminEmail: 'a@b.co' }, 'collegeName'],
    [{ collegeName: 'Watim', adminName: '', adminEmail: 'a@b.co' }, 'adminName'],
    [{ collegeName: 'Watim', adminName: 'Ali', adminEmail: 'not-an-email' }, 'adminEmail'],
    [null, 'collegeName'],
  ])('rejects %j on %s', (body, field) => {
    expect(validateNewCollege(body)).toEqual({ ok: false, field });
  });
});

describe('validateCollegeUpdate', () => {
  it('accepts a status change', () => {
    expect(validateCollegeUpdate({ status: 'suspended' })).toEqual({ ok: true, value: { status: 'suspended' } });
  });

  it('rejects an unknown status', () => {
    expect(validateCollegeUpdate({ status: 'deleted' })).toEqual({ ok: false, field: 'status' });
  });

  it('parses a PKR rate and clears it with null or empty string', () => {
    expect(validateCollegeUpdate({ broadcastRatePkr: '12.5' })).toEqual({ ok: true, value: { broadcast_rate_pkr: 12.5 } });
    expect(validateCollegeUpdate({ broadcastRatePkr: '' })).toEqual({ ok: true, value: { broadcast_rate_pkr: null } });
    expect(validateCollegeUpdate({ broadcastRatePkr: null })).toEqual({ ok: true, value: { broadcast_rate_pkr: null } });
  });

  it('rejects an invalid rate', () => {
    expect(validateCollegeUpdate({ broadcastRatePkr: '-1' })).toEqual({ ok: false, field: 'broadcastRatePkr' });
    expect(validateCollegeUpdate({ broadcastRatePkr: '100000' })).toEqual({ ok: false, field: 'broadcastRatePkr' });
  });

  it('rejects an empty body', () => {
    expect(validateCollegeUpdate({})).toEqual({ ok: false, field: 'body' });
  });

  it('validates dailyMessageCap and clears it with null or empty string', () => {
    expect(validateCollegeUpdate({ dailyMessageCap: 100 })).toEqual({ ok: true, value: { daily_message_cap: 100 } });
    expect(validateCollegeUpdate({ dailyMessageCap: '500' })).toEqual({ ok: true, value: { daily_message_cap: 500 } });
    expect(validateCollegeUpdate({ dailyMessageCap: '' })).toEqual({ ok: true, value: { daily_message_cap: null } });
    expect(validateCollegeUpdate({ dailyMessageCap: null })).toEqual({ ok: true, value: { daily_message_cap: null } });
    expect(validateCollegeUpdate({ dailyMessageCap: 0 })).toEqual({ ok: false, field: 'dailyMessageCap' });
    expect(validateCollegeUpdate({ dailyMessageCap: -5 })).toEqual({ ok: false, field: 'dailyMessageCap' });
    expect(validateCollegeUpdate({ dailyMessageCap: 12.5 })).toEqual({ ok: false, field: 'dailyMessageCap' });
  });

  it('validates sendingPaused and sendingPauseReason', () => {
    expect(
      validateCollegeUpdate({ sendingPaused: true, sendingPauseReason: '  Number is Red  ' }),
    ).toEqual({
      ok: true,
      value: { sending_paused: true, sending_pause_reason: 'Number is Red' },
    });
    expect(validateCollegeUpdate({ sendingPaused: false })).toEqual({
      ok: true,
      value: { sending_paused: false, sending_pause_reason: null },
    });
    expect(validateCollegeUpdate({ sendingPaused: 'yes' })).toEqual({
      ok: false,
      field: 'sendingPaused',
    });
    expect(validateCollegeUpdate({ sendingPauseReason: 'x'.repeat(301) })).toEqual({
      ok: false,
      field: 'sendingPauseReason',
    });
  });

  it('validates messageDelayMinSeconds and messageDelayMaxSeconds', () => {
    expect(
      validateCollegeUpdate({ messageDelayMinSeconds: 30, messageDelayMaxSeconds: 60 }),
    ).toEqual({
      ok: true,
      value: { message_delay_min_seconds: 30, message_delay_max_seconds: 60 },
    });
    expect(
      validateCollegeUpdate({ messageDelayMinSeconds: '45', messageDelayMaxSeconds: '45' }),
    ).toEqual({
      ok: true,
      value: { message_delay_min_seconds: 45, message_delay_max_seconds: 45 },
    });
    expect(
      validateCollegeUpdate({ messageDelayMinSeconds: 90, messageDelayMaxSeconds: 60 }),
    ).toEqual({
      ok: false,
      field: 'messageDelayMaxSeconds',
    });
    expect(
      validateCollegeUpdate({ messageDelayMinSeconds: -1, messageDelayMaxSeconds: 60 }),
    ).toEqual({
      ok: false,
      field: 'messageDelayMinSeconds',
    });
    expect(
      validateCollegeUpdate({ messageDelayMinSeconds: 0, messageDelayMaxSeconds: 3601 }),
    ).toEqual({
      ok: false,
      field: 'messageDelayMaxSeconds',
    });
  });
});

describe('normalizeCollegeStatus', () => {
  it('treats missing or unknown status as active (pre-062 accounts)', () => {
    expect(normalizeCollegeStatus(undefined)).toBe('active');
    expect(normalizeCollegeStatus('weird')).toBe('active');
    expect(normalizeCollegeStatus('pending')).toBe('pending');
  });
});

describe('generateTempPassword', () => {
  it('is 14 characters from an unambiguous alphabet', () => {
    const pw = generateTempPassword();
    expect(pw).toHaveLength(14);
    expect(pw).not.toMatch(/[0O1lI]/);
  });

  it('differs between calls', () => {
    expect(generateTempPassword()).not.toBe(generateTempPassword());
  });
});
