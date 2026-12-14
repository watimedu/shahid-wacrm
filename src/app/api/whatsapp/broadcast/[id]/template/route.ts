import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';

import { isUuid } from '@/lib/api/v1/pagination';
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  isVariableMapping,
  resolveVariables,
  type VariableMapping,
} from '@/lib/broadcast-variables';
import { supabaseServiceRole } from '@/lib/supabase/admin';
import { resolveTemplateRow } from '@/lib/whatsapp/template-body';
import { headerMediaProblem } from '@/lib/whatsapp/template-media-source';
import { extractVariableIndices } from '@/lib/whatsapp/template-validators';
import type { Contact } from '@/types';

export const maxDuration = 60;

const MEDIA_HEADER_TYPES = new Set(['image', 'video', 'document']);
const PAGE_SIZE = 1000;
const CHUNK_SIZE = 200;

function isValidHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

async function loadPendingRecipients(admin: SupabaseClient, broadcastId: string) {
  const rows: { id: string; contact_id: string | null }[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await admin
      .from('broadcast_recipients')
      .select('id, contact_id')
      .eq('broadcast_id', broadcastId)
      .eq('status', 'pending')
      .order('id', { ascending: true })
      .range(from, from + PAGE_SIZE - 1);
    if (error) throw error;
    rows.push(...((data ?? []) as { id: string; contact_id: string | null }[]));
    if (!data || data.length < PAGE_SIZE) break;
  }
  return rows;
}

async function loadContactsMap(admin: SupabaseClient, accountId: string, contactIds: string[]) {
  const map = new Map<string, Pick<Contact, 'id' | 'name' | 'phone' | 'email' | 'company'>>();
  for (let i = 0; i < contactIds.length; i += CHUNK_SIZE) {
    const slice = contactIds.slice(i, i + CHUNK_SIZE);
    const { data, error } = await admin
      .from('contacts')
      .select('id, name, phone, email, company')
      .eq('account_id', accountId)
      .in('id', slice);
    if (error) throw error;
    for (const c of (data ?? []) as Pick<Contact, 'id' | 'name' | 'phone' | 'email' | 'company'>[]) {
      map.set(c.id, c);
    }
  }
  return map;
}

async function loadCustomValuesMap(
  admin: SupabaseClient,
  contactIds: string[],
  fieldIds: string[],
) {
  const index = new Map<string, Map<string, string>>();
  if (fieldIds.length === 0) return index;
  for (let i = 0; i < contactIds.length; i += CHUNK_SIZE) {
    const slice = contactIds.slice(i, i + CHUNK_SIZE);
    const { data, error } = await admin
      .from('contact_custom_values')
      .select('contact_id, custom_field_id, value')
      .in('contact_id', slice)
      .in('custom_field_id', fieldIds);
    if (error) throw error;
    for (const row of (data ?? []) as { contact_id: string; custom_field_id: string; value: string | null }[]) {
      const bucket = index.get(row.contact_id) ?? new Map<string, string>();
      bucket.set(row.custom_field_id, row.value ?? '');
      index.set(row.contact_id, bucket);
    }
  }
  return index;
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const { supabase, accountId } = await requireRole('agent');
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

    const templateName = typeof body?.templateName === 'string' ? body.templateName.trim() : '';
    const templateLanguage =
      typeof body?.templateLanguage === 'string' && body.templateLanguage.trim()
        ? body.templateLanguage.trim()
        : undefined;
    const headerMediaUrl =
      typeof body?.headerMediaUrl === 'string' ? body.headerMediaUrl.trim() : '';
    const pauseFirst = body?.pauseFirst === true;

    if (!templateName) {
      return NextResponse.json({ error: 'Template name is required' }, { status: 400 });
    }

    const rawVariables =
      body?.variables && typeof body.variables === 'object' && !Array.isArray(body.variables)
        ? (body.variables as Record<string, unknown>)
        : {};
    const variables: Record<string, VariableMapping> = {};
    for (const [k, v] of Object.entries(rawVariables)) {
      if (!isVariableMapping(v)) {
        return NextResponse.json({ error: `Invalid variable mapping for ${k}` }, { status: 400 });
      }
      variables[k] = v;
    }

    const { data: broadcast, error: bcError } = await supabase
      .from('broadcasts')
      .select('id, status')
      .eq('id', id)
      .eq('account_id', accountId)
      .maybeSingle();
    if (bcError) throw bcError;
    if (!broadcast) {
      return NextResponse.json({ error: 'Broadcast not found' }, { status: 404 });
    }

    const admin = supabaseServiceRole();
    let currentStatus = broadcast.status as string;

    if (currentStatus === 'sending' && pauseFirst) {
      const { data: pausedState, error: pauseError } = await admin.rpc('control_broadcast_delivery', {
        p_account_id: accountId,
        p_broadcast_id: id,
        p_action: 'pause',
      });
      if (pauseError) throw pauseError;
      if (pausedState !== 'paused') {
        return NextResponse.json(
          { error: 'Could not pause broadcast before changing template' },
          { status: 409 },
        );
      }
      currentStatus = 'paused';
    }

    if (currentStatus !== 'paused' && currentStatus !== 'scheduled') {
      return NextResponse.json(
        { error: 'Pause the broadcast before changing its template' },
        { status: 409 },
      );
    }

    const resolved = await resolveTemplateRow(admin, accountId, templateName, templateLanguage, {
      loadHeaderMedia: false,
    });
    if (resolved.malformed || !resolved.row || resolved.row.status !== 'APPROVED') {
      return NextResponse.json(
        { error: 'Selected template must be approved and synced' },
        { status: 400 },
      );
    }
    const template = resolved.row;

    const requiredIndices = extractVariableIndices(template.body_text);
    const sanitizedVariables: Record<string, VariableMapping> = {};
    for (const idx of requiredIndices) {
      const key = String(idx);
      const mapping = variables[key];
      if (!mapping || !mapping.value.trim()) {
        return NextResponse.json(
          { error: `Missing value for template variable {{${key}}}` },
          { status: 400 },
        );
      }
      sanitizedVariables[key] = mapping;
    }

    const isMediaHeader = Boolean(template.header_type && MEDIA_HEADER_TYPES.has(template.header_type));
    if (isMediaHeader) {
      const problem = headerMediaProblem(headerMediaUrl, template);
      if (problem === 'missing') {
        return NextResponse.json(
          { error: 'Header media URL is required for this template' },
          { status: 400 },
        );
      }
      if (headerMediaUrl && !isValidHttpUrl(headerMediaUrl)) {
        return NextResponse.json(
          { error: 'Header media URL must be a valid http(s) URL' },
          { status: 400 },
        );
      }
    }
    const sendParams = isMediaHeader && headerMediaUrl ? { headerMediaUrl } : null;

    // Recompute template_params for all remaining pending recipients.
    const pendingRecipients = await loadPendingRecipients(admin, id);
    if (pendingRecipients.length > 0) {
      const hasDynamicVar = Object.values(sanitizedVariables).some((v) => v.type !== 'static');
      if (!hasDynamicVar) {
        const sharedParams = resolveVariables(sanitizedVariables, {
          name: '',
          phone: '',
          email: '',
          company: '',
        });
        const { error: bulkErr } = await admin
          .from('broadcast_recipients')
          .update({ template_params: sharedParams })
          .eq('broadcast_id', id)
          .eq('status', 'pending');
        if (bulkErr) throw bulkErr;
      } else {
        const contactIds = [
          ...new Set(
            pendingRecipients
              .map((r) => r.contact_id)
              .filter((cid): cid is string => typeof cid === 'string'),
          ),
        ];
        const customFieldIds = [
          ...new Set(
            Object.values(sanitizedVariables)
              .filter((v) => v.type === 'custom_field')
              .map((v) => v.value),
          ),
        ];
        const [contactsMap, customValuesMap] = await Promise.all([
          loadContactsMap(admin, accountId, contactIds),
          loadCustomValuesMap(admin, contactIds, customFieldIds),
        ]);

        // Group recipient IDs that resolve to the exact same template_params array
        // to minimize the number of UPDATE calls.
        const groups = new Map<string, { params: string[]; ids: string[] }>();
        for (const rec of pendingRecipients) {
          const contact = (rec.contact_id ? contactsMap.get(rec.contact_id) : undefined) ?? {
            name: '',
            phone: '',
            email: '',
            company: '',
          };
          const customVals = rec.contact_id ? customValuesMap.get(rec.contact_id) : undefined;
          const paramsForRec = resolveVariables(sanitizedVariables, contact, customVals);
          const key = JSON.stringify(paramsForRec);
          const bucket = groups.get(key) ?? { params: paramsForRec, ids: [] };
          bucket.ids.push(rec.id);
          groups.set(key, bucket);
        }

        for (const { params: groupParams, ids } of groups.values()) {
          for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
            const slice = ids.slice(i, i + CHUNK_SIZE);
            const { error: upRecErr } = await admin
              .from('broadcast_recipients')
              .update({ template_params: groupParams })
              .eq('broadcast_id', id)
              .eq('status', 'pending')
              .in('id', slice);
            if (upRecErr) throw upRecErr;
          }
        }
      }
    }

    const { data: updatedBroadcast, error: updateErr } = await admin
      .from('broadcasts')
      .update({
        template_name: template.name,
        template_language: resolved.language,
        template_variables: sanitizedVariables,
        send_params: sendParams,
        updated_at: new Date().toISOString(),
      })
      .eq('id', id)
      .eq('account_id', accountId)
      .in('status', ['paused', 'scheduled'])
      .select('id, status, template_name, template_language')
      .maybeSingle();

    if (updateErr) throw updateErr;
    if (!updatedBroadcast) {
      return NextResponse.json(
        { error: 'Broadcast status changed while updating template' },
        { status: 409 },
      );
    }

    return NextResponse.json({
      ok: true,
      status: updatedBroadcast.status,
      templateName: updatedBroadcast.template_name,
      templateLanguage: updatedBroadcast.template_language,
      updatedRecipients: pendingRecipients.length,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}
