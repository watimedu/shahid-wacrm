import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DELETE, PATCH } from './route';
import { ForbiddenError } from '@/lib/auth/account';
import { requirePlatformAdmin } from '@/lib/auth/platform-admin';

const quotaMocks = vi.hoisted(() => ({
  getWhatsAppDailyUsage: vi.fn(),
  readWhatsAppPortfolioQuota: vi.fn(),
}));

vi.mock('@/lib/auth/platform-admin', () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock('@/lib/whatsapp/broadcast-daily-cap', () => ({
  getWhatsAppDailyUsage: quotaMocks.getWhatsAppDailyUsage,
}));
vi.mock('@/lib/whatsapp/portfolio-quota-sync', () => ({
  readWhatsAppPortfolioQuota: quotaMocks.readWhatsAppPortfolioQuota,
}));

const rpc = vi.fn();
const remove = vi.fn();
const bucket = vi.fn(() => ({ remove }));
const id = '0aba3694-451c-4c21-bbe1-90c5b3810792';

function deleteCollege(confirmation = 'Example College', includeHeader = true) {
  return DELETE(
    new Request(`https://example.org/api/admin/colleges/${id}`, {
      method: 'DELETE',
      headers: includeHeader ? { 'X-Requested-With': 'StudyPak' } : {},
      body: JSON.stringify({ confirmation }),
    }),
    { params: Promise.resolve({ id }) },
  );
}

beforeEach(() => {
  vi.mocked(requirePlatformAdmin).mockReset();
  rpc.mockReset();
  remove.mockReset();
  bucket.mockClear();
  vi.mocked(requirePlatformAdmin).mockResolvedValue({
    userId: 'platform-admin',
    admin: { rpc, storage: { from: bucket } },
  } as unknown as Awaited<ReturnType<typeof requirePlatformAdmin>>);
  remove.mockResolvedValue({ error: null });
  quotaMocks.getWhatsAppDailyUsage.mockReset().mockResolvedValue({
    used: 10, cap: 240, remaining: 230, verified: true, metaCap: 250,
  });
  quotaMocks.readWhatsAppPortfolioQuota.mockReset().mockResolvedValue(null);
});

describe('permanently deleting a suspended college', () => {
  it('requires the platform session, request header, and typed confirmation', async () => {
    expect((await deleteCollege('Example College', false)).status).toBe(403);
    expect((await deleteCollege(' ')).status).toBe(400);
    vi.mocked(requirePlatformAdmin).mockRejectedValue(new ForbiddenError());
    expect((await deleteCollege()).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ['not_suspended', 409],
    ['name_mismatch', 409],
    ['protected', 409],
    ['not_found', 404],
  ])('does not touch Storage when the database reports %s', async (status, expected) => {
    rpc.mockResolvedValue({ data: { status } });
    expect((await deleteCollege()).status).toBe(expected);
    expect(rpc).toHaveBeenCalledWith('delete_suspended_college', {
      p_account_id: id,
      p_actor_id: 'platform-admin',
      p_confirmation: 'Example College',
    });
    expect(remove).not.toHaveBeenCalled();
  });

  it('removes only the files returned by the database before finishing', async () => {
    rpc.mockResolvedValueOnce({
      data: {
        status: 'remove_files',
        objects: [
          { bucket: 'chat-media', path: 'account-target/chat.pdf' },
          { bucket: 'avatars', path: 'member/avatar.png' },
          { bucket: 'chat-media', path: 'account-target/inbound/photo.png' },
        ],
      },
    }).mockResolvedValueOnce({ data: { status: 'deleted' } });

    expect((await deleteCollege()).status).toBe(204);
    expect(bucket).toHaveBeenNthCalledWith(1, 'chat-media');
    expect(bucket).toHaveBeenNthCalledWith(2, 'avatars');
    expect(remove).toHaveBeenNthCalledWith(1, ['account-target/chat.pdf', 'account-target/inbound/photo.png']);
    expect(remove).toHaveBeenNthCalledWith(2, ['member/avatar.png']);
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it('leaves the college ready to retry when Storage rejects a batch', async () => {
    rpc.mockResolvedValue({
      data: { status: 'remove_files', objects: [{ bucket: 'avatars', path: 'member/avatar.png' }] },
    });
    remove.mockResolvedValue({ error: { name: 'StorageError' } });

    expect((await deleteCollege()).status).toBe(502);
    expect(rpc).toHaveBeenCalledTimes(1);
  });
});

describe('PATCH /api/admin/colleges/[id] sending quota and pause controls', () => {
  function makePatchAdmin(updatedRow: Record<string, unknown>, waCfg: Record<string, unknown> | null = null) {
    const updateCalls: Record<string, unknown>[] = [];
    const from = (table: string) => {
      if (table === 'accounts') {
        const chain = {
          update: (payload: Record<string, unknown>) => {
            updateCalls.push(payload);
            return chain;
          },
          eq: () => chain,
          is: () => chain,
          select: () => chain,
          maybeSingle: async () => ({ data: { id, name: 'Zohra', status: 'active', broadcast_rate_pkr: null, ...updatedRow }, error: null }),
        };
        return chain;
      }
      if (table === 'whatsapp_config') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => ({ data: waCfg, error: null }),
        };
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    };
    return { admin: { from, rpc }, updateCalls };
  }

  it('allows setting dailyMessageCap within Meta limit and pausing sending', async () => {
    const { admin, updateCalls } = makePatchAdmin({
      daily_message_cap: 200,
      sending_paused: true,
      sending_pause_reason: 'Number is Red',
    });
    vi.mocked(requirePlatformAdmin).mockResolvedValueOnce({
      userId: 'platform-admin',
      admin,
    } as unknown as Awaited<ReturnType<typeof requirePlatformAdmin>>);

    const res = await PATCH(
      new Request(`https://example.org/api/admin/colleges/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          dailyMessageCap: 200,
          sendingPaused: true,
          sendingPauseReason: 'Number is Red',
        }),
      }),
      { params: Promise.resolve({ id }) },
    );

    expect(res.status).toBe(200);
    expect(updateCalls[0]).toEqual({
      daily_message_cap: 200,
      sending_paused: true,
      sending_pause_reason: 'Number is Red',
    });
    await expect(res.json()).resolves.toMatchObject({
      college: {
        dailyMessageCap: 200,
        sendingPaused: true,
        sendingPauseReason: 'Number is Red',
      },
    });
  });

  it('rejects a dailyMessageCap above Meta policy limit', async () => {
    const { admin, updateCalls } = makePatchAdmin({});
    vi.mocked(requirePlatformAdmin).mockResolvedValueOnce({
      userId: 'platform-admin',
      admin,
    } as unknown as Awaited<ReturnType<typeof requirePlatformAdmin>>);

    const res = await PATCH(
      new Request(`https://example.org/api/admin/colleges/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyMessageCap: 500 }),
      }),
      { params: Promise.resolve({ id }) },
    );

    expect(res.status).toBe(400);
    expect(updateCalls).toHaveLength(0);
  });

  it('allows 500 when live Meta check verifies a higher tier', async () => {
    const { admin, updateCalls } = makePatchAdmin({ daily_message_cap: 500 });
    quotaMocks.getWhatsAppDailyUsage
      .mockResolvedValueOnce({ used: 0, cap: 240, remaining: 240, verified: false, metaCap: null })
      .mockResolvedValueOnce({ used: 0, cap: 1000, remaining: 1000, verified: true, metaCap: 1000 });
    quotaMocks.readWhatsAppPortfolioQuota.mockResolvedValueOnce({
      portfolioId: '999',
      metaCap: 1000,
      wabaName: 'Zohra WABA',
    });
    const adminWithWa = makePatchAdmin(
      { daily_message_cap: 500 },
      { account_id: id, phone_number_id: '100', waba_id: '200', access_token: 'enc', status: 'connected' },
    );
    adminWithWa.admin.rpc.mockResolvedValue({ error: null });
    vi.mocked(requirePlatformAdmin).mockResolvedValueOnce({
      userId: 'platform-admin',
      admin: adminWithWa.admin,
    } as unknown as Awaited<ReturnType<typeof requirePlatformAdmin>>);

    const res = await PATCH(
      new Request(`https://example.org/api/admin/colleges/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dailyMessageCap: 500 }),
      }),
      { params: Promise.resolve({ id }) },
    );

    expect(res.status).toBe(200);
    expect(adminWithWa.updateCalls[0]).toEqual({ daily_message_cap: 500 });
    void admin;
    void updateCalls;
  });
});
