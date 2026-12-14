import { beforeEach, describe, expect, it, vi } from 'vitest';

const BROADCAST_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  updateBroadcastTemplate: vi.fn(),
  broadcastRow: { data: null as Record<string, unknown> | null, error: null as unknown },
}));

function makeAdminMock() {
  return {
    from: (table: string) => {
      if (table === 'broadcasts') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          maybeSingle: async () => h.broadcastRow,
        };
        return chain;
      }
      if (table === 'message_templates') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: async () => ({
            data: [{ id: 'tpl-1', name: 'approved_tpl', status: 'APPROVED' }],
            error: null,
          }),
        };
        return chain;
      }
      if (table === 'custom_fields') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: async () => ({ data: [{ id: 'cf-1', field_name: 'Program' }], error: null }),
        };
        return chain;
      }
      if (table === 'contacts') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: { id: 'c-1', name: 'Ali' }, error: null }),
        };
        return chain;
      }
      if (table === 'contact_custom_values') {
        const chain = {
          select: () => chain,
          eq: async () => ({
            data: [{ custom_field_id: 'cf-1', value: 'Pharm-D' }],
            error: null,
          }),
        };
        return chain;
      }
      if (table === 'broadcast_recipients') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          then: (resolve: (v: unknown) => void) => resolve({ count: 12, error: null }),
        };
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };
}

vi.mock('@/lib/auth/platform-admin', () => ({
  requirePlatformAdmin: h.requirePlatformAdmin,
}));

vi.mock('@/lib/whatsapp/broadcast-template-update', () => ({
  updateBroadcastTemplate: h.updateBroadcastTemplate,
}));

import { ForbiddenError } from '@/lib/auth/account';
import { GET, POST } from './route';

beforeEach(() => {
  h.requirePlatformAdmin.mockReset().mockResolvedValue({
    userId: 'admin-1',
    admin: makeAdminMock(),
  });
  h.updateBroadcastTemplate.mockReset().mockResolvedValue(
    new Response(JSON.stringify({ ok: true, status: 'paused' }), { status: 200 }),
  );
  h.broadcastRow = {
    data: { id: BROADCAST_ID, account_id: ACCOUNT_ID, status: 'scheduled' },
    error: null,
  };
});

describe('/api/admin/broadcasts/[id]/template', () => {
  it('loads target college templates and custom fields for platform admins', async () => {
    const res = await GET(new Request(`http://x/api/admin/broadcasts/${BROADCAST_ID}/template`), {
      params: Promise.resolve({ id: BROADCAST_ID }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      templates: [{ id: 'tpl-1', name: 'approved_tpl' }],
      customFields: [{ id: 'cf-1', field_name: 'Program' }],
      sampleContact: { id: 'c-1', name: 'Ali' },
      sampleCustomValues: { 'cf-1': 'Pharm-D' },
      pendingCount: 12,
    });
  });

  it('requires CSRF header and platform admin on POST', async () => {
    const missingCsrf = await POST(
      new Request(`http://x/api/admin/broadcasts/${BROADCAST_ID}/template`, {
        method: 'POST',
        body: JSON.stringify({ templateName: 'x' }),
      }),
      { params: Promise.resolve({ id: BROADCAST_ID }) },
    );
    expect(missingCsrf.status).toBe(403);

    h.requirePlatformAdmin.mockRejectedValueOnce(new ForbiddenError('Platform admin only'));
    const nonAdmin = await POST(
      new Request(`http://x/api/admin/broadcasts/${BROADCAST_ID}/template`, {
        method: 'POST',
        headers: { 'X-Requested-With': 'StudyPak' },
        body: JSON.stringify({ templateName: 'x' }),
      }),
      { params: Promise.resolve({ id: BROADCAST_ID }) },
    );
    expect(nonAdmin.status).toBe(403);
  });

  it('updates any college broadcast when called by platform admin with CSRF header', async () => {
    const res = await POST(
      new Request(`http://x/api/admin/broadcasts/${BROADCAST_ID}/template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'StudyPak' },
        body: JSON.stringify({ templateName: 'new_tpl', pauseFirst: true }),
      }),
      { params: Promise.resolve({ id: BROADCAST_ID }) },
    );
    expect(res.status).toBe(200);
    expect(h.updateBroadcastTemplate).toHaveBeenCalledWith(
      expect.objectContaining({
        accountId: ACCOUNT_ID,
        broadcastId: BROADCAST_ID,
        currentStatus: 'scheduled',
      }),
    );
  });
});
