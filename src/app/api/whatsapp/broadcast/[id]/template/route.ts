import { NextResponse } from 'next/server';

import { isUuid } from '@/lib/api/v1/pagination';
import { toErrorResponse } from '@/lib/auth/account';
import { requirePlatformAdmin } from '@/lib/auth/platform-admin';
import { updateBroadcastTemplate } from '@/lib/whatsapp/broadcast-template-update';

export const maxDuration = 60;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { admin } = await requirePlatformAdmin();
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

    return await updateBroadcastTemplate({
      admin,
      accountId: broadcast.account_id as string,
      broadcastId: id,
      currentStatus: broadcast.status as string,
      body,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
