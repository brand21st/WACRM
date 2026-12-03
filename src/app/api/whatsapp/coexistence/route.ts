import { NextResponse } from 'next/server'

import { supabaseAdmin } from '@/lib/ai/admin-client'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import {
  coexistenceSyncWindowOpen,
  startCoexistenceSync,
} from '@/lib/whatsapp/coexistence/sync'

const STATUS_COLUMNS =
  'onboarding_method, is_on_biz_app, coexistence_onboarded_at, contacts_sync_requested_at, history_sync_requested_at, history_sync_status, history_sync_progress, history_sync_error, history_synced_at, partner_removed_at, disconnection_reason'

function shape(row: Record<string, unknown> | null) {
  if (!row || row.onboarding_method !== 'coexistence') {
    return { coexistence: false }
  }
  const onboardedAt = (row.coexistence_onboarded_at as string | null) ?? null
  return {
    coexistence: true,
    is_on_biz_app: row.is_on_biz_app ?? null,
    onboarded_at: onboardedAt,
    sync_window_open: coexistenceSyncWindowOpen(onboardedAt),
    contacts_sync_requested_at: row.contacts_sync_requested_at ?? null,
    history_sync_requested_at: row.history_sync_requested_at ?? null,
    history_sync_status: row.history_sync_status ?? null,
    history_sync_progress: row.history_sync_progress ?? null,
    history_sync_error: row.history_sync_error ?? null,
    history_synced_at: row.history_synced_at ?? null,
    partner_removed_at: row.partner_removed_at ?? null,
    disconnection_reason: row.disconnection_reason ?? null,
  }
}

/** GET /api/whatsapp/coexistence — sync progress for Settings. */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const { data, error } = await supabase
      .from('whatsapp_config')
      .select(STATUS_COLUMNS)
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) throw error
    return NextResponse.json(shape(data as Record<string, unknown> | null))
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/whatsapp/coexistence — retry whichever sync request did not
 * go through at onboarding. Meta accepts each request once, within 24h.
 */
export async function POST() {
  try {
    const { accountId } = await requireRole('admin')
    const admin = supabaseAdmin()
    const { data: row, error } = await admin
      .from('whatsapp_config')
      .select(
        `phone_number_id, access_token, ${STATUS_COLUMNS}`,
      )
      .eq('account_id', accountId)
      .maybeSingle()
    if (error) throw error
    if (!row || row.onboarding_method !== 'coexistence') {
      return NextResponse.json(
        { error: 'This number was not connected from the WhatsApp Business app.' },
        { status: 400 },
      )
    }

    let accessToken: string
    try {
      accessToken = decrypt(row.access_token as string)
    } catch {
      return NextResponse.json(
        { error: 'Stored access token cannot be decrypted. Reconnect WhatsApp.' },
        { status: 400 },
      )
    }

    const outcome = await startCoexistenceSync({
      db: admin,
      accountId,
      phoneNumberId: row.phone_number_id as string,
      accessToken,
      row: {
        coexistence_onboarded_at: row.coexistence_onboarded_at as string | null,
        contacts_sync_requested_at: row.contacts_sync_requested_at as string | null,
        history_sync_requested_at: row.history_sync_requested_at as string | null,
      },
    })

    if (outcome.windowExpired) {
      return NextResponse.json(
        {
          error:
            'The 24-hour sync window has passed. Disconnect in the WhatsApp Business app (Settings → Account → Business Platform) and connect again to re-sync.',
        },
        { status: 409 },
      )
    }

    return NextResponse.json({
      contacts_requested: outcome.contactsRequested,
      history_requested: outcome.historyRequested,
      errors: outcome.errors,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
