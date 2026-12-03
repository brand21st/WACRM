import { describe, expect, it } from 'vitest'

import {
  isoFromUnix,
  mapCoexistenceMessage,
  mapHistoryStatus,
} from './message-content'

describe('mapCoexistenceMessage', () => {
  it('maps text', () => {
    expect(
      mapCoexistenceMessage({ type: 'text', text: { body: 'hi' } }),
    ).toMatchObject({ contentType: 'text', contentText: 'hi' })
  })

  it('maps media to the media proxy with caption and mime type', () => {
    expect(
      mapCoexistenceMessage({
        type: 'image',
        image: { id: '123', caption: 'cake', mime_type: 'image/jpeg' },
      }),
    ).toMatchObject({
      contentType: 'image',
      contentText: 'cake',
      mediaUrl: '/api/whatsapp/media/123',
      mediaType: 'image/jpeg',
    })
  })

  it('uses the filename for captionless documents', () => {
    expect(
      mapCoexistenceMessage({
        type: 'document',
        document: { id: '9', filename: 'invoice.pdf' },
      }),
    ).toMatchObject({ contentType: 'document', contentText: 'invoice.pdf' })
  })

  it('keeps a placeholder for history media without content', () => {
    expect(mapCoexistenceMessage({ type: 'media_placeholder' })).toMatchObject({
      contentType: 'text',
      contentText: '[Media]',
    })
  })

  it('stores stickers as images', () => {
    expect(
      mapCoexistenceMessage({ type: 'sticker', sticker: { id: 's1' } }),
    ).toMatchObject({ contentType: 'image', mediaUrl: '/api/whatsapp/media/s1' })
  })

  it('skips reactions, edits and revokes', () => {
    expect(mapCoexistenceMessage({ type: 'reaction' })).toBeNull()
    expect(mapCoexistenceMessage({ type: 'edit' })).toBeNull()
    expect(mapCoexistenceMessage({ type: 'revoke' })).toBeNull()
  })

  it('falls back to a bracketed type label', () => {
    expect(mapCoexistenceMessage({ type: 'poll' })).toMatchObject({
      contentType: 'text',
      contentText: '[poll]',
    })
  })
})

describe('mapHistoryStatus', () => {
  it('maps Meta history statuses onto message statuses', () => {
    expect(mapHistoryStatus('played', true)).toBe('read')
    expect(mapHistoryStatus('read', true)).toBe('read')
    expect(mapHistoryStatus('delivered', true)).toBe('delivered')
    expect(mapHistoryStatus('error', true)).toBe('failed')
    expect(mapHistoryStatus('pending', true)).toBe('sent')
    expect(mapHistoryStatus(undefined, false)).toBe('delivered')
  })
})

describe('isoFromUnix', () => {
  it('converts unix seconds', () => {
    expect(isoFromUnix('1739230955')).toBe('2025-02-10T23:42:35.000Z')
  })
})
