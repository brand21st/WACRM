import { beforeEach, describe, expect, it, vi } from 'vitest'

const exchangeLoginCode = vi.fn()
const verifyPhoneNumber = vi.fn()
const subscribeWabaToApp = vi.fn()
const getPhoneCoexistenceStatus = vi.fn()
const startCoexistenceSync = vi.fn()

vi.mock('@/lib/meta/graph', () => ({
  exchangeLoginCode: (...a: unknown[]) => exchangeLoginCode(...a),
}))
vi.mock('@/lib/whatsapp/meta-api', () => ({
  verifyPhoneNumber: (...a: unknown[]) => verifyPhoneNumber(...a),
  subscribeWabaToApp: (...a: unknown[]) => subscribeWabaToApp(...a),
  getPhoneCoexistenceStatus: (...a: unknown[]) => getPhoneCoexistenceStatus(...a),
}))
vi.mock('@/lib/whatsapp/coexistence/sync', () => ({
  startCoexistenceSync: (...a: unknown[]) => startCoexistenceSync(...a),
}))
vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: (v: string) => `enc:${v}`,
}))
vi.mock('@/lib/whatsapp/webhook-app-secrets', () => ({
  invalidateWebhookAppSecretsCache: vi.fn(),
}))

import {
  EmbeddedSignupError,
  completeEmbeddedSignup,
  parseEmbeddedSignupBody,
} from './onboard'
import { createFakeDb, hasOp, opArgs } from './test-db'

const INPUT = {
  code: 'code-1',
  wabaId: '102290129340398',
  phoneNumberId: '106540352242922',
  businessId: '2729063490586005',
  coexistence: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  exchangeLoginCode.mockResolvedValue({ accessToken: 'biz-token' })
  verifyPhoneNumber.mockResolvedValue({ id: INPUT.phoneNumberId, display_phone_number: '+1 555' })
  subscribeWabaToApp.mockResolvedValue(undefined)
  getPhoneCoexistenceStatus.mockResolvedValue({ isOnBizApp: true, platformType: 'CLOUD_API' })
  startCoexistenceSync.mockResolvedValue({
    contactsRequested: true,
    historyRequested: true,
    errors: [],
    windowExpired: false,
  })
})

describe('parseEmbeddedSignupBody', () => {
  it('requires numeric asset ids and a code', () => {
    expect(() => parseEmbeddedSignupBody(null)).toThrow(EmbeddedSignupError)
    expect(() =>
      parseEmbeddedSignupBody({ code: 'c', waba_id: 'abc', phone_number_id: '106540352242922' }),
    ).toThrow(/waba_id/)
    expect(
      parseEmbeddedSignupBody({
        code: ' c ',
        waba_id: '102290129340398',
        phone_number_id: '106540352242922',
        coexistence: true,
      }),
    ).toEqual({
      code: 'c',
      wabaId: '102290129340398',
      phoneNumberId: '106540352242922',
      businessId: null,
      coexistence: true,
    })
  })
})

describe('completeEmbeddedSignup', () => {
  it('onboards a WhatsApp Business app number without /register and starts the sync', async () => {
    const admin = createFakeDb(() => ({ data: null }))
    const user = createFakeDb(() => ({ data: null }))

    const result = await completeEmbeddedSignup({
      db: user.db as never,
      admin: admin.db as never,
      accountId: 'acct-1',
      userId: 'user-1',
      input: INPUT,
    })

    expect(exchangeLoginCode).toHaveBeenCalledWith({ code: 'code-1' })
    expect(subscribeWabaToApp).toHaveBeenCalledWith({
      wabaId: INPUT.wabaId,
      accessToken: 'biz-token',
    })
    const insert = user.calls.find((c) => hasOp(c, 'insert'))!
    expect(opArgs(insert, 'insert')?.[0]).toMatchObject({
      account_id: 'acct-1',
      user_id: 'user-1',
      access_token: 'enc:biz-token',
      onboarding_method: 'coexistence',
      is_on_biz_app: true,
      meta_app_secret: null,
    })
    const row = opArgs(insert, 'insert')?.[0] as Record<string, unknown>
    expect(row.registered_at).toBeTruthy()
    expect(row.coexistence_onboarded_at).toBeTruthy()
    expect(startCoexistenceSync).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: 'acct-1', accessToken: 'biz-token' }),
    )
    expect(result).toMatchObject({ onboardingMethod: 'coexistence', registered: true })
  })

  it('leaves a new Cloud API number unregistered so Settings asks for the PIN', async () => {
    const admin = createFakeDb(() => ({ data: null }))
    const user = createFakeDb((_t, ops) =>
      ops[0]?.method === 'select' ? { data: { id: 'cfg-1' } } : {},
    )

    const result = await completeEmbeddedSignup({
      db: user.db as never,
      admin: admin.db as never,
      accountId: 'acct-1',
      userId: 'user-1',
      input: { ...INPUT, coexistence: false },
    })

    const update = user.calls.find((c) => hasOp(c, 'update'))!
    expect(opArgs(update, 'update')?.[0]).toMatchObject({
      onboarding_method: 'embedded_signup',
      registered_at: null,
      coexistence_onboarded_at: null,
    })
    expect(startCoexistenceSync).not.toHaveBeenCalled()
    expect(getPhoneCoexistenceStatus).not.toHaveBeenCalled()
    expect(result.registered).toBe(false)
  })

  it('refuses a number another account already owns', async () => {
    const admin = createFakeDb(() => ({ data: { account_id: 'other' } }))
    const user = createFakeDb(() => ({}))
    await expect(
      completeEmbeddedSignup({
        db: user.db as never,
        admin: admin.db as never,
        accountId: 'acct-1',
        userId: 'user-1',
        input: INPUT,
      }),
    ).rejects.toMatchObject({ status: 409 })
    expect(exchangeLoginCode).not.toHaveBeenCalled()
  })

  it('fails coexistence onboarding when the webhook subscription fails', async () => {
    subscribeWabaToApp.mockRejectedValue(new Error('no permission'))
    const admin = createFakeDb(() => ({ data: null }))
    const user = createFakeDb(() => ({ data: null }))
    await expect(
      completeEmbeddedSignup({
        db: user.db as never,
        admin: admin.db as never,
        accountId: 'acct-1',
        userId: 'user-1',
        input: INPUT,
      }),
    ).rejects.toMatchObject({ status: 502 })
    expect(user.calls.some((c) => hasOp(c, 'insert') || hasOp(c, 'update'))).toBe(false)
  })

  it('explains an expired signup code', async () => {
    exchangeLoginCode.mockRejectedValue(new Error('code expired'))
    const admin = createFakeDb(() => ({ data: null }))
    const user = createFakeDb(() => ({}))
    await expect(
      completeEmbeddedSignup({
        db: user.db as never,
        admin: admin.db as never,
        accountId: 'acct-1',
        userId: 'user-1',
        input: INPUT,
      }),
    ).rejects.toThrow(/5 minutes/)
  })
})
