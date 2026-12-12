import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  sendInteractiveProduct,
  sendMediaMessage,
  sendReactionMessage,
  sendTemplateMessage,
  sendTextMessage,
  sendTypingIndicator,
} from './meta-api'
import {
  __setSendRoutingLookup,
  applySendRouting,
  MessagingAccountAmbiguousError,
  routingFromConfig,
  type SendRouting,
} from './send-routing'
import { computeMessagingAccountSelection } from './messaging-accounts'

function ok(id = 'wamid.OK'): Response {
  return new Response(JSON.stringify({ messages: [{ id }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

describe('computeMessagingAccountSelection', () => {
  it('one Messaging account → Meta selects it, no parameter needed', () => {
    expect(
      computeMessagingAccountSelection([{ messaging_account_id: '111111', is_default: false }]),
    ).toEqual({ defaultId: '111111', sendMessagingAccountId: null, ambiguous: false })
  })

  it('several with a default → default goes on every send', () => {
    expect(
      computeMessagingAccountSelection([
        { messaging_account_id: '111111', is_default: false },
        { messaging_account_id: '222222', is_default: true },
      ]),
    ).toEqual({ defaultId: '222222', sendMessagingAccountId: '222222', ambiguous: false })
  })

  it('several without a default → ambiguous; never guesses', () => {
    expect(
      computeMessagingAccountSelection([
        { messaging_account_id: '111111', is_default: false },
        { messaging_account_id: '222222', is_default: false },
      ]),
    ).toEqual({ defaultId: null, sendMessagingAccountId: null, ambiguous: true })
  })

  it('no links (legacy row) → behave exactly as before', () => {
    expect(computeMessagingAccountSelection([])).toEqual({
      defaultId: null,
      sendMessagingAccountId: null,
      ambiguous: false,
    })
  })
})

describe('outbound sends pick the Messaging account per phone number', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  // Number A: one Messaging account. Number B: shared by two Messaging
  // accounts, admin chose 222222. Number C: two accounts, none chosen.
  const routes: Record<string, SendRouting> = {
    PN_A: { messagingAccountId: null, ambiguous: false },
    PN_B: { messagingAccountId: '222222', ambiguous: false },
    PN_C: { messagingAccountId: null, ambiguous: true },
  }

  beforeEach(() => {
    fetchMock = vi.fn().mockImplementation(async () => ok())
    vi.stubGlobal('fetch', fetchMock)
    __setSendRoutingLookup(async (pn) => routes[pn] ?? null)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    __setSendRoutingLookup(null)
  })

  const sentBody = (i = 0) => JSON.parse(fetchMock.mock.calls[i][1].body as string)
  const sentUrl = (i = 0) => String(fetchMock.mock.calls[i][0])

  it('single-account number: payload unchanged (no messaging_account_id)', async () => {
    await sendTextMessage({ phoneNumberId: 'PN_A', accessToken: 'tok', to: '15550001', text: 'hi' })
    expect(sentUrl()).toContain('/PN_A/messages')
    expect(sentBody()).not.toHaveProperty('messaging_account_id')
    expect(sentBody()).not.toHaveProperty('paid_messaging_account_id')
  })

  it('multi-account number: every send type carries the chosen messaging_account_id', async () => {
    await sendTextMessage({ phoneNumberId: 'PN_B', accessToken: 'tok', to: '15550001', text: 'hi' })
    await sendMediaMessage({ phoneNumberId: 'PN_B', accessToken: 'tok', to: '15550001', kind: 'image', link: 'https://x/y.jpg' })
    await sendTemplateMessage({ phoneNumberId: 'PN_B', accessToken: 'tok', to: '15550001', templateName: 'hello', language: 'en_US' })
    await sendReactionMessage({ phoneNumberId: 'PN_B', accessToken: 'tok', to: '15550001', targetMessageId: 'wamid.X', emoji: '👍' })
    await sendInteractiveProduct({
      phoneNumberId: 'PN_B',
      accessToken: 'tok',
      to: '15550001',
      catalogId: 'cat',
      productRetailerId: 'sku',
      bodyText: 'Look',
    })
    expect(fetchMock).toHaveBeenCalledTimes(5)
    for (let i = 0; i < 5; i++) {
      expect(sentUrl(i)).toContain('/PN_B/messages')
      expect(sentBody(i).messaging_account_id).toBe('222222')
    }
  })

  it('ambiguous number: refuses before calling Meta', async () => {
    await expect(
      sendTextMessage({ phoneNumberId: 'PN_C', accessToken: 'tok', to: '15550001', text: 'hi' }),
    ).rejects.toBeInstanceOf(MessagingAccountAmbiguousError)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('explicit per-call account wins over the saved selection', async () => {
    await sendTextMessage({
      phoneNumberId: 'PN_C',
      accessToken: 'tok',
      to: '15550001',
      text: 'hi',
      messagingAccountId: '333333',
    })
    expect(sentBody().messaging_account_id).toBe('333333')
  })

  it('two numbers sharing one token never borrow each other’s account', async () => {
    await sendTextMessage({ phoneNumberId: 'PN_A', accessToken: 'shared', to: '1', text: 'a' })
    await sendTextMessage({ phoneNumberId: 'PN_B', accessToken: 'shared', to: '1', text: 'b' })
    expect(sentBody(0)).not.toHaveProperty('messaging_account_id')
    expect(sentBody(1).messaging_account_id).toBe('222222')
  })

  it('read receipts / typing indicators are not billable and are not blocked', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }))
    await sendTypingIndicator({ phoneNumberId: 'PN_C', accessToken: 'tok', messageId: 'wamid.IN' })
    expect(sentBody()).not.toHaveProperty('messaging_account_id')
  })
})

describe('applySendRouting', () => {
  afterEach(() => __setSendRoutingLookup(null))

  it('migrates the deprecated paid_messaging_account_id alias to messaging_account_id', async () => {
    __setSendRoutingLookup(async () => ({ messagingAccountId: null, ambiguous: false }))
    const body = await applySendRouting('PN', { to: '1', paid_messaging_account_id: '444444' })
    expect(body).toEqual({ to: '1', messaging_account_id: '444444' })
  })

  it('a failed lookup with no prior knowledge falls back to pre-change behaviour', async () => {
    __setSendRoutingLookup(async () => {
      throw new Error('db down')
    })
    const body = await applySendRouting('PN_NEW', { to: '1' })
    expect(body).toEqual({ to: '1' })
  })

  it('routingFromConfig: explicit id clears ambiguity', () => {
    expect(routingFromConfig({ send_messaging_account_id: '5', messaging_account_ambiguous: true })).toEqual({
      messagingAccountId: '5',
      ambiguous: false,
    })
    expect(routingFromConfig({ messaging_account_ambiguous: true })).toEqual({
      messagingAccountId: null,
      ambiguous: true,
    })
  })
})
