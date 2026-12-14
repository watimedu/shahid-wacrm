import { NextResponse } from 'next/server';

import { isUuid } from '@/lib/api/v1/pagination';
import { ForbiddenError, toErrorResponse } from '@/lib/auth/account';
import { requirePlatformAdmin } from '@/lib/auth/platform-admin';
import { updateBroadcastTemplate } from '@/lib/whatsapp/broadcast-template-update';

export const maxDuration = 60;

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { admin } = await requirePlatformAdmin();
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid broadcast ID' }, { status: 400 });
    }

    const { data: broadcast, error: bcError } = await admin
      .from('broadcasts')
      .select('id, account_id, status')
      .eq('id', id)
      .maybeSingle();
    if (bcError) throw bcError;
    if (!broadcast) {
      return NextResponse.json({ error: 'Broadcast not found' }, { status: 404 });
    }

    const accountId = broadcast.account_id as string;
    const [templatesRes, fieldsRes, sampleContactRes, pendingCountRes] = await Promise.all([
      admin
        .from('message_templates')
        .select('*')
        .eq('account_id', accountId)
        .eq('status', 'APPROVED')
        .order('created_at', { ascending: false }),
      admin
        .from('custom_fields')
        .select('*')
        .eq('account_id', accountId)
        .order('field_name'),
      admin
        .from('contacts')
        .select('*')
        .eq('account_id', accountId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      admin
        .from('broadcast_recipients')
        .select('id', { count: 'exact', head: true })
        .eq('broadcast_id', id)
        .eq('status', 'pending'),
    ]);

    if (templatesRes.error) throw templatesRes.error;
    if (fieldsRes.error) throw fieldsRes.error;
    if (sampleContactRes.error) throw sampleContactRes.error;
    if (pendingCountRes.error) throw pendingCountRes.error;

    const sampleContact = sampleContactRes.data ?? null;
    let sampleCustomValues: Record<string, string> = {};
    if (sampleContact) {
      const { data: customVals, error: customValsError } = await admin
        .from('contact_custom_values')
        .select('custom_field_id, value')
        .eq('contact_id', sampleContact.id);
      if (customValsError) throw customValsError;
      sampleCustomValues = Object.fromEntries(
        (customVals ?? []).map((row) => [row.custom_field_id as string, (row.value as string) ?? '']),
      );
    }

    return NextResponse.json(
      {
        templates: templatesRes.data ?? [],
        customFields: fieldsRes.data ?? [],
        sampleContact,
        sampleCustomValues,
        pendingCount: pendingCountRes.count ?? 0,
      },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    if (request.headers.get('x-requested-with') !== 'StudyPak') {
      throw new ForbiddenError();
    }
    const { admin, userId } = await requirePlatformAdmin();
    const { id } = await params;
    if (!isUuid(id)) {
      return NextResponse.json({ error: 'Invalid broadcast ID' }, { status: 400 });
    }

    const body = (await request.json().catch(() => null)) as {
      templateName?: unknown;
      templateLanguage?: unknown;
      variables?: unknown;
      headerMediaUrl?: unknown;
      pauseFirst?: unknown;
    } | null;

    const { data: broadcast, error: bcError } = await admin
      .from('broadcasts')
      .select('id, account_id, status')
      .eq('id', id)
      .maybeSingle();
    if (bcError) throw bcError;
    if (!broadcast) {
      return NextResponse.json({ error: 'Broadcast not found' }, { status: 404 });
    }

    const response = await updateBroadcastTemplate({
      admin,
      accountId: broadcast.account_id as string,
      broadcastId: id,
      currentStatus: broadcast.status as string,
      body,
    });
    if (response.ok) {
      console.info('[admin/broadcasts] template updated', {
        userId,
        broadcastId: id,
        templateName: body?.templateName,
      });
    }
    return response;
  } catch (error) {
    return toErrorResponse(error);
  }
}
