import { Sheet, Ticket, Truck, type LucideIcon } from 'lucide-react'

import type { IntegrationId } from './types'

/**
 * Catalog of Settings → Integrations cards.
 *
 * The Integrations page maps this list. To add a future integration:
 * append a definition here and implement its status/connect/disconnect
 * routes. Do not hard-code provider UI in the Settings page.
 */
export interface IntegrationDefinition {
  id: IntegrationId
  /** next-intl key under Settings.integrations.items */
  i18nKey: string
  icon: LucideIcon
  category: 'data'
  kind: 'oauth' | 'manual'
  statusUrl: string
  connectUrl: string
  disconnectUrl: string
  /** Query param used by the OAuth callback (`?sheets=connected`). */
  oauthReturnParam: string | null
}

export const INTEGRATIONS: readonly IntegrationDefinition[] = [
  {
    id: 'google-sheets',
    i18nKey: 'googleSheets',
    icon: Sheet,
    category: 'data',
    kind: 'oauth',
    statusUrl: '/api/google/sheets/config',
    connectUrl: '/api/google/sheets/oauth/connect',
    disconnectUrl: '/api/google/sheets/config',
    oauthReturnParam: 'sheets',
  },
  {
    id: 'postbus',
    i18nKey: 'postbus',
    icon: Truck,
    category: 'data',
    kind: 'manual',
    statusUrl: '/api/postbus/config',
    connectUrl: '/api/postbus/config',
    disconnectUrl: '/api/postbus/config',
    oauthReturnParam: null,
  },
  {
    id: 'engage-os',
    i18nKey: 'engageOs',
    icon: Ticket,
    category: 'data',
    kind: 'manual',
    statusUrl: '/api/engage/config',
    connectUrl: '/api/engage/config',
    disconnectUrl: '/api/engage/config',
    oauthReturnParam: null,
  },
]
