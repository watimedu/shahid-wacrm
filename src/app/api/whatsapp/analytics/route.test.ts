import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  requirePlatformAdmin: vi.fn(),
  getCurrentAccount: vi.fn(),
  loadConfig: vi.fn(),
  readDelivery: vi.fn(),
}))

vi.mock('@/lib/auth/account', async () => {
  const actual = await vi.importActual<typeof import('@/lib/auth/account')>('@/lib/auth/account')
  return {
    ...actual,
    getCurrentAccount: h.getCurrentAccount,
  }
})
vi.mock('@/lib/auth/platform-admin', () => ({
  requirePlatformAdmin: h.requirePlatformAdmin,
}))
vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: () => ({ success: true }),
  rateLimitResponse: vi.fn(),
  RATE_LIMITS: {},
}))
vi.mock('@/lib/whatsapp/analytics-config', () => ({ loadWhatsAppAnalyticsConfig: h.loadConfig }))
vi.mock('@/lib/whatsapp/encryption', () => ({ decrypt: () => 'meta-token' }))
vi.mock('@/lib/whatsapp/meta-analytics', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/whatsapp/meta-analytics')>()),
  readWhatsAppDeliveryAnalytics: h.readDelivery,
}))

import { ForbiddenError } from '@/lib/auth/account'
import { GET } from './route'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-14T12:00:00Z'))
  h.requirePlatformAdmin.mockReset().mockResolvedValue({ userId: 'admin-1', admin: {} })
  h.getCurrentAccount.mockReset().mockResolvedValue({ accountId: 'college-a' })
  h.loadConfig.mockReset().mockResolvedValue({
    waba_id: '1234567890',
    phone_number_id: '9876543210',
    access_token: 'enc',
  })
  h.readDelivery.mockReset().mockResolvedValue({ sent: 100, delivered: 95 })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/whatsapp/analytics', () => {
  it('rejects non-platform-admin users with 403', async () => {
    h.requirePlatformAdmin.mockRejectedValueOnce(new ForbiddenError('Platform admin only'))
    const start = Math.floor(Date.parse('2026-12-10T00:00:00Z') / 1000)
    const res = await GET(new Request(`http://localhost/api/whatsapp/analytics?start=${start}`))
    expect(res.status).toBe(403)
    expect(h.loadConfig).not.toHaveBeenCalled()
    expect(h.readDelivery).not.toHaveBeenCalled()
  })

  it('returns delivery analytics for platform admins', async () => {
    const start = Math.floor(Date.parse('2026-12-10T00:00:00Z') / 1000)
    const res = await GET(new Request(`http://localhost/api/whatsapp/analytics?start=${start}`))
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({
      state: 'ready',
      delivery: { sent: 100, delivered: 95 },
    })
  })
})
