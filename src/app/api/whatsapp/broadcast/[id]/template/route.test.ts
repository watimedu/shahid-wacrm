import { beforeEach, describe, expect, it, vi } from 'vitest';

const BROADCAST_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';

const h = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  resolveTemplateRow: vi.fn(),
  broadcastRow: { data: null as Record<string, unknown> | null, error: null as unknown },
  rpcResult: { data: 'paused' as unknown, error: null as unknown },
  pendingRecipients: [] as { id: string; contact_id: string | null }[],
  contacts: [] as Record<string, unknown>[],
  customValues: [] as Record<string, unknown>[],
  updatedBroadcast: { data: null as Record<string, unknown> | null, error: null as unknown },
  recipientUpdates: [] as { template_params: unknown; ids?: string[] }[],
  broadcastUpdates: [] as Record<string, unknown>[],
}));

function makeAdminMock() {
  return {
    rpc: vi.fn().mockImplementation(async () => h.rpcResult),
    from: (table: string) => {
      if (table === 'broadcast_recipients') {
        let mode: 'select' | 'update' = 'select';
        let updatePayload: Record<string, unknown> = {};
        let inIds: string[] | undefined;
        const chain = {
          select: () => {
            mode = 'select';
            return chain;
          },
          update: (payload: Record<string, unknown>) => {
            mode = 'update';
            updatePayload = payload;
            return chain;
          },
          eq: () => chain,
          in: (_col: string, vals: string[]) => {
            inIds = vals;
            return chain;
          },
          order: () => chain,
          range: async () => ({ data: h.pendingRecipients, error: null }),
          then: (resolve: (v: unknown) => void) => {
            if (mode === 'update') {
              h.recipientUpdates.push({
                template_params: updatePayload.template_params,
                ids: inIds,
              });
            }
            resolve({ error: null });
          },
        };
        return chain;
      }
      if (table === 'contacts') {
        const chain = {
          select: () => chain,
          eq: () => chain,
          in: async () => ({ data: h.contacts, error: null }),
        };
        return chain;
      }
      if (table === 'contact_custom_values') {
        const chain = {
          select: () => chain,
          in: () => chain,
          then: (resolve: (v: unknown) => void) => resolve({ data: h.customValues, error: null }),
        };
        return chain;
      }
      if (table === 'broadcasts') {
        let isSelect = false;
        let updatePayload: Record<string, unknown> = {};
        const chain = {
          select: () => {
            if (Object.keys(updatePayload).length === 0) isSelect = true;
            return chain;
          },
          update: (payload: Record<string, unknown>) => {
            isSelect = false;
            updatePayload = payload;
            h.broadcastUpdates.push(payload);
            return chain;
          },
          eq: () => chain,
          in: () => chain,
          maybeSingle: async () => {
            if (isSelect) return h.broadcastRow;
            return h.updatedBroadcast.data
              ? h.updatedBroadcast
              : {
                  data: {
                    id: BROADCAST_ID,
                    status: 'paused',
                    template_name: updatePayload.template_name,
                    template_language: updatePayload.template_language,
                  },
                  error: null,
                };
          },
        };
        return chain;
      }
      throw new Error(`Unexpected table ${table}`);
    },
  };
}

vi.mock('@/lib/auth/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/account')>();
  return {
    ...actual,
  };
});

vi.mock('@/lib/auth/platform-admin', () => ({
  requirePlatformAdmin: h.requirePlatformAdmin,
}));

vi.mock('@/lib/whatsapp/template-body', () => ({
  resolveTemplateRow: h.resolveTemplateRow,
}));

import { ForbiddenError } from '@/lib/auth/account';
import { POST } from './route';

function makeRequest(body: unknown) {
  return new Request(`http://x/api/whatsapp/broadcast/${BROADCAST_ID}/template`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  h.requirePlatformAdmin.mockReset().mockResolvedValue({
    userId: 'admin-user-1',
    admin: makeAdminMock(),
  });
  h.resolveTemplateRow.mockReset().mockResolvedValue({
    malformed: false,
    language: 'en_US',
    row: {
      id: 'tpl-2',
      name: 'new_template',
      language: 'en_US',
      status: 'APPROVED',
      body_text: 'Hello {{1}}, welcome!',
      header_type: null,
    },
  });
  h.broadcastRow = {
    data: { id: BROADCAST_ID, account_id: ACCOUNT_ID, status: 'scheduled' },
    error: null,
  };
  h.rpcResult = { data: 'paused', error: null };
  h.pendingRecipients = [
    { id: 'rec-1', contact_id: 'c-1' },
    { id: 'rec-2', contact_id: 'c-2' },
  ];
  h.contacts = [
    { id: 'c-1', name: 'Ali', phone: '+923001111111', email: null, company: null },
    { id: 'c-2', name: 'Sara', phone: '+923002222222', email: null, company: null },
  ];
  h.customValues = [];
  h.updatedBroadcast = { data: null, error: null };
  h.recipientUpdates = [];
  h.broadcastUpdates = [];
});

describe('POST /api/whatsapp/broadcast/[id]/template', () => {
  it('rejects non-platform-admin users with 403', async () => {
    h.requirePlatformAdmin.mockRejectedValueOnce(new ForbiddenError('Platform admin only'));
    const res = await POST(
      makeRequest({
        templateName: 'new_template',
        variables: { '1': { type: 'static', value: 'Student' } },
      }),
      { params: Promise.resolve({ id: BROADCAST_ID }) },
    );

    expect(res.status).toBe(403);
  });

  it('updates template and recomputes pending recipient params for a scheduled broadcast', async () => {
    const res = await POST(
      makeRequest({
        templateName: 'new_template',
        templateLanguage: 'en_US',
        variables: { '1': { type: 'field', value: 'name' } },
      }),
      { params: Promise.resolve({ id: BROADCAST_ID }) },
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      templateName: 'new_template',
      templateLanguage: 'en_US',
      updatedRecipients: 2,
    });
    expect(h.recipientUpdates).toEqual([
      { template_params: ['Ali'], ids: ['rec-1'] },
      { template_params: ['Sara'], ids: ['rec-2'] },
    ]);
    expect(h.broadcastUpdates[0]).toMatchObject({
      template_name: 'new_template',
      template_language: 'en_US',
      send_params: null,
    });
  });

  it('pauses a sending broadcast first when pauseFirst=true', async () => {
    h.broadcastRow = {
      data: { id: BROADCAST_ID, account_id: ACCOUNT_ID, status: 'sending' },
      error: null,
    };

    const res = await POST(
      makeRequest({
        templateName: 'new_template',
        templateLanguage: 'en_US',
        variables: { '1': { type: 'static', value: 'Student' } },
        pauseFirst: true,
      }),
      { params: Promise.resolve({ id: BROADCAST_ID }) },
    );

    expect(res.status).toBe(200);
    expect(h.recipientUpdates).toEqual([{ template_params: ['Student'] }]);
  });

  it('rejects changing template on a sending broadcast without pauseFirst', async () => {
    h.broadcastRow = {
      data: { id: BROADCAST_ID, account_id: ACCOUNT_ID, status: 'sending' },
      error: null,
    };

    const res = await POST(
      makeRequest({
        templateName: 'new_template',
        variables: { '1': { type: 'static', value: 'Student' } },
      }),
      { params: Promise.resolve({ id: BROADCAST_ID }) },
    );

    expect(res.status).toBe(409);
  });

  it('rejects unmapped template variables', async () => {
    const res = await POST(
      makeRequest({
        templateName: 'new_template',
        variables: {},
      }),
      { params: Promise.resolve({ id: BROADCAST_ID }) },
    );

    expect(res.status).toBe(400);
  });
});
