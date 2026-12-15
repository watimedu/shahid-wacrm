import { describe, expect, it } from 'vitest';
import { getOutboundQualityHold } from './outbound-quality';

describe('outbound WhatsApp quality policy', () => {
  it('does not hold sends for degraded or unverifiable sender quality', async () => {
    await expect(getOutboundQualityHold('100', 'token-a', null, true)).resolves.toBeNull();
    await expect(getOutboundQualityHold('200', 'token-b', { category: 'Marketing' })).resolves.toBeNull();
  });

  it('allows degraded templates but still blocks templates Meta marks unavailable', async () => {
    await expect(getOutboundQualityHold('500', 'token-e', { category: 'Utility', quality_score: 'YELLOW' })).resolves.toBeNull();
    await expect(getOutboundQualityHold('500', 'token-e', { category: 'Marketing', quality_score: 'RED' }, true)).resolves.toBeNull();
    await expect(getOutboundQualityHold('500', 'token-e', { category: 'Utility', status: 'PAUSED' })).resolves.toBe('template_unavailable');
  });
});
