import type { MessageTemplate } from '@/types';

const unavailableTemplateStatuses = new Set(['PAUSED', 'DISABLED', 'REJECTED', 'PENDING_DELETION']);

export type QualityHold = 'phone_quality' | 'phone_unverified' | 'template_quality' | 'template_unavailable';

export const QUALITY_HOLD_MESSAGES: Record<QualityHold, string> = {
  phone_quality: 'Outreach is on hold until Meta rates the sending number Green.',
  phone_unverified: 'Outreach is on hold while the sending number’s Green rating cannot be verified with Meta.',
  template_quality: 'This template is on hold until its Meta quality rating improves.',
  template_unavailable: 'This template is unavailable for sending in Meta.',
};

/** Unsynced templates cannot be identified as utility or authentication. */
export function requiresOutreachConsent(template: Pick<MessageTemplate, 'category'> | null): boolean {
  return template?.category !== 'Utility' && template?.category !== 'Authentication';
}

/**
 * Only stop a send when Meta says the template itself is unavailable.
 *
 * Sender and template quality ratings remain visible for monitoring, but a
 * Yellow/Red/Unknown rating no longer pauses inbox messages, broadcasts,
 * automations, or flows. Meta still owns the final delivery decision.
 */
export async function getOutboundQualityHold(
  _phoneNumberId: string,
  _accessToken: string,
  template: Pick<MessageTemplate, 'category' | 'quality_score' | 'status'> | null,
  _bulk?: boolean,
): Promise<QualityHold | null> {
  void _bulk;
  if (template?.status && unavailableTemplateStatuses.has(template.status)) return 'template_unavailable';
  return null;
}
