/**
 * Map a WhatsApp message object from a coexistence webhook (echo or
 * history) onto `messages` columns. These payloads use the same shape
 * as inbound Cloud API messages, but we only need a display-level
 * mapping: no flows, no commerce, no media mirroring.
 */

export interface CoexistenceMessage {
  id?: string
  from?: string
  to?: string
  timestamp?: string
  type?: string
  text?: { body?: string }
  image?: CoexistenceMedia
  video?: CoexistenceMedia
  audio?: CoexistenceMedia
  document?: CoexistenceMedia & { filename?: string }
  sticker?: CoexistenceMedia
  location?: {
    latitude?: number
    longitude?: number
    name?: string
    address?: string
  }
  contacts?: Array<{ name?: { formatted_name?: string } }>
  interactive?: Record<string, unknown>
  template?: { name?: string }
  reaction?: { emoji?: string; message_id?: string }
  history_context?: { status?: string }
  [key: string]: unknown
}

interface CoexistenceMedia {
  id?: string
  caption?: string
  mime_type?: string
}

export interface MappedMessageContent {
  contentType:
    | 'text'
    | 'image'
    | 'video'
    | 'audio'
    | 'document'
    | 'location'
    | 'template'
    | 'interactive'
  contentText: string | null
  mediaUrl: string | null
  mediaType: string | null
  templateName: string | null
}

function mediaUrlFor(media: CoexistenceMedia | undefined): string | null {
  return media?.id ? `/api/whatsapp/media/${media.id}` : null
}

export function mapCoexistenceMessage(
  message: CoexistenceMessage,
): MappedMessageContent | null {
  const type = message.type ?? 'text'
  const base: MappedMessageContent = {
    contentType: 'text',
    contentText: null,
    mediaUrl: null,
    mediaType: null,
    templateName: null,
  }

  switch (type) {
    case 'text':
      return { ...base, contentText: message.text?.body ?? '' }
    case 'image':
    case 'video':
    case 'audio':
    case 'document': {
      const media = message[type] as CoexistenceMedia | undefined
      const filename =
        type === 'document' ? message.document?.filename ?? null : null
      return {
        ...base,
        contentType: type,
        contentText: media?.caption ?? filename,
        mediaUrl: mediaUrlFor(media),
        mediaType: media?.mime_type ?? null,
      }
    }
    case 'sticker':
      return {
        ...base,
        contentType: 'image',
        mediaUrl: mediaUrlFor(message.sticker),
        mediaType: message.sticker?.mime_type ?? null,
      }
    case 'media_placeholder':
      // History sends media content later, in a separate webhook with
      // the same message id (only for media from the last 14 days).
      return { ...base, contentText: '[Media]' }
    case 'location': {
      const loc = message.location
      const label = [loc?.name, loc?.address].filter(Boolean).join(' — ')
      const coords =
        loc?.latitude != null && loc?.longitude != null
          ? `${loc.latitude}, ${loc.longitude}`
          : ''
      return {
        ...base,
        contentType: 'location',
        contentText: label || coords || '[Location]',
      }
    }
    case 'contacts': {
      const names = (message.contacts ?? [])
        .map((c) => c.name?.formatted_name)
        .filter(Boolean)
      return {
        ...base,
        contentText: names.length
          ? `[Contact] ${names.join(', ')}`
          : '[Contact]',
      }
    }
    case 'template':
      return {
        ...base,
        contentType: 'template',
        contentText: message.template?.name
          ? `[Template] ${message.template.name}`
          : '[Template]',
        templateName: message.template?.name ?? null,
      }
    case 'interactive':
      return { ...base, contentType: 'interactive', contentText: '[Interactive]' }
    case 'reaction':
    case 'edit':
    case 'revoke':
    case 'unsupported':
    case 'errors':
      return null
    default:
      return { ...base, contentText: `[${type}]` }
  }
}

/** Map history_context.status onto the messages.status CHECK values. */
export function mapHistoryStatus(
  status: string | undefined,
  fromBusiness: boolean,
): 'sent' | 'delivered' | 'read' | 'failed' {
  switch (status) {
    case 'read':
    case 'played':
      return 'read'
    case 'delivered':
      return 'delivered'
    case 'error':
      return 'failed'
    default:
      return fromBusiness ? 'sent' : 'delivered'
  }
}

export function digitsOnly(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '')
}

/** Unix seconds string → ISO timestamp (falls back to now). */
export function isoFromUnix(ts: string | number | undefined): string {
  const n = typeof ts === 'number' ? ts : Number.parseInt(ts ?? '', 10)
  return Number.isFinite(n) && n > 0
    ? new Date(n * 1000).toISOString()
    : new Date().toISOString()
}
