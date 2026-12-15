import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';
import { requirePlatformAdmin } from '@/lib/auth/platform-admin';
import { verifyPhoneNumber } from '@/lib/whatsapp/meta-api';
import { decrypt } from '@/lib/whatsapp/encryption';

vi.mock('@/lib/auth/platform-admin', () => ({ requirePlatformAdmin: vi.fn() }));
vi.mock('@/lib/whatsapp/meta-api', () => ({ verifyPhoneNumber: vi.fn() }));
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: vi.fn() }));
vi.mock('@/lib/whatsapp/broadcast-daily-cap', () => ({
  getWhatsAppDailyUsage: vi.fn().mockResolvedValue({
    used: 5,
    cap: 250,
    remaining: 245,
    verified: true,
    metaCap: 250,
  }),
}));

function makeAdminMock(options: {
  accounts: Record<string, unknown>[];
  profiles: Record<string, unknown>[];
  whatsappConfigs: Record<string, unknown>[];
  broadcastRowsByAccount?: Record<string, { delivered_count: number }[]>;
}) {
  return {
    from: vi.fn((table: string) => {
      if (table === 'accounts') {
        return {
          select: vi.fn(() => ({
            order: vi.fn().mockResolvedValue({ data: options.accounts, error: null }),
          })),
        };
      }
      if (table === 'profiles') {
        return {
          select: vi.fn().mockResolvedValue({ data: options.profiles, error: null }),
        };
      }
      if (table === 'whatsapp_config') {
        return {
          select: vi.fn().mockResolvedValue({ data: options.whatsappConfigs, error: null }),
        };
      }
      if (table === 'whatsapp_broadcast_account_limits') {
        return {
          select: vi.fn().mockResolvedValue({ data: [], error: null }),
        };
      }
      return {
        select: vi.fn((_cols?: string, opts?: { count?: string; head?: boolean }) => ({
          eq: vi.fn((_col: string, accountId: string) => {
            if (opts?.head) return Promise.resolve({ count: 3, error: null });
            const rows = options.broadcastRowsByAccount?.[accountId] ?? [];
            return Promise.resolve({ data: rows, error: null });
          }),
        })),
      };
    }),
  };
}

describe('GET /api/admin/colleges', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(decrypt).mockImplementation((value) => `plain:${value}`);
  });

  it('includes connected WhatsApp displayPhoneNumber and falls back to null on lookup errors', async () => {
    vi.mocked(requirePlatformAdmin).mockResolvedValue({
      userId: 'admin-1',
      admin: makeAdminMock({
        accounts: [
          {
            id: 'acc-1',
            name: 'Zohra Institute',
            status: 'active',
            owner_user_id: 'user-1',
            created_at: '2026-01-01T00:00:00Z',
            broadcast_rate_pkr: 4,
          },
          {
            id: 'acc-2',
            name: 'NIPARS College',
            status: 'active',
            owner_user_id: 'user-2',
            created_at: '2026-01-02T00:00:00Z',
            broadcast_rate_pkr: 5,
          },
        ],
        profiles: [
          { user_id: 'user-1', email: 'zohra@example.com', full_name: 'Zohra Owner', account_id: 'acc-1', account_role: 'admin' },
          { user_id: 'user-2', email: 'nipars@example.com', full_name: 'NIPARS Owner', account_id: 'acc-2', account_role: 'admin' },
        ],
        whatsappConfigs: [
          { account_id: 'acc-1', phone_number_id: '1000999888777', access_token: 'enc-1', status: 'connected' },
          { account_id: 'acc-2', phone_number_id: '2000111222333', access_token: 'enc-2', status: 'connected' },
        ],
        broadcastRowsByAccount: {
          'acc-1': [{ delivered_count: 10 }, { delivered_count: 5 }],
          'acc-2': [{ delivered_count: 2 }],
        },
      }),
    } as unknown as Awaited<ReturnType<typeof requirePlatformAdmin>>);

    vi.mocked(verifyPhoneNumber)
      .mockResolvedValueOnce({
        id: '1000999888777',
        display_phone_number: '+92 300 1234567',
      })
      .mockRejectedValueOnce(new Error('Meta timeout'));

    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      colleges: {
        id: string;
        totalDelivered: number;
        totalConsumed: number;
        whatsapp: { connected: boolean; phoneNumberIdTail: string; displayPhoneNumber: string | null } | null;
      }[];
    };

    expect(body.colleges).toHaveLength(2);
    expect(body.colleges[0].totalDelivered).toBe(15);
    expect(body.colleges[0].totalConsumed).toBe(67.5);
    expect(body.colleges[0].whatsapp).toEqual({
      connected: true,
      phoneNumberIdTail: '8777',
      displayPhoneNumber: '+92 300 1234567',
    });
    expect(body.colleges[1].totalDelivered).toBe(2);
    expect(body.colleges[1].totalConsumed).toBe(9);
    expect(body.colleges[1].whatsapp).toEqual({
      connected: true,
      phoneNumberIdTail: '2333',
      displayPhoneNumber: null,
    });
  });
});
