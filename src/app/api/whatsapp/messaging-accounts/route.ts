import { NextResponse } from 'next/server'

import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { decrypt } from '@/lib/whatsapp/encryption'
import { MetaApiError } from '@/lib/whatsapp/meta-api'
import {
  MESSAGING_ACCOUNT_ID_RE,
  syncMessagingAccountSelection,
  upsertMessagingAccountLink,
} from '@/lib/whatsapp/messaging-accounts'
import { redactSecrets } from '@/lib/whatsapp/registration-flow'

/**
 * /api/whatsapp/messaging-accounts
 *
 * Messaging accounts (formerly WABAs) this tenant's number can send
 * through. Under Meta's account model one number can be reached via
 * several Messaging accounts; when more than one is linked, the default
 * is put on every send as `messaging_account_id`, and with no default
 * Vachat refuses to send rather than guess which account to bill.
 *
 *   GET                                  → list + derived selection
 *   POST   { messaging_account_id, make_default? }  (admin)
 *   PATCH  { messaging_account_id }      → make it the default (admin)
 *   DELETE ?messaging_account_id=…       → unlink (admin)
 */

const GRAPH = 'https://graph.facebook.com/v21.0'

async function loadConfig(
  supabase: Awaited<ReturnType<typeof requireRole>>['supabase'],
  accountId: string,
) {
  const { data, error } = await supabase
    .from('whatsapp_config')
    .select('*')
    .eq('account_id', accountId)
    .maybeSingle()
  if (error) throw new Error('Failed to load WhatsApp configuration')
  return data as
    | {
        id: string
        phone_number_id: string
        access_token: string
        waba_id: string | null
        send_messaging_account_id?: string | null
        messaging_account_ambiguous?: boolean | null
      }
    | null
}

async function listLinks(
  supabase: Awaited<ReturnType<typeof requireRole>>['supabase'],
  configId: string,
) {
  const { data, error } = await supabase
    .from('whatsapp_messaging_accounts')
    .select(
      'messaging_account_id, label, is_default, source, subscribed_apps_at, last_subscription_error, created_at',
    )
    .eq('whatsapp_config_id', configId)
    .order('created_at', { ascending: true })
  if (error) throw new Error('Failed to load Messaging accounts')
  return data ?? []
}

export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('viewer')
    const config = await loadConfig(supabase, accountId)
    if (!config) return NextResponse.json({ accounts: [], selection: null })
    const accounts = await listLinks(supabase, config.id)
    return NextResponse.json({
      accounts,
      selection: {
        default_messaging_account_id: config.waba_id,
        send_messaging_account_id: config.send_messaging_account_id ?? null,
        ambiguous: config.messaging_account_ambiguous === true,
      },
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** Confirm the saved token can see this Messaging account; returns its name. */
async function probeMessagingAccount(
  id: string,
  accessToken: string,
): Promise<string | null> {
  const res = await fetch(`${GRAPH}/${id}?fields=id,name`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  const data = (await res.json().catch(() => ({}))) as {
    name?: string
    error?: { message?: string; code?: number }
  }
  if (!res.ok) {
    throw new MetaApiError(redactSecrets(data.error?.message ?? `Meta API error: ${res.status}`), {
      code: data.error?.code,
      httpStatus: res.status,
    })
  }
  return data.name ?? null
}

async function readId(request: Request): Promise<{ id: string; makeDefault: boolean } | null> {
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const id = typeof body?.messaging_account_id === 'string' ? body.messaging_account_id.trim() : ''
  if (!MESSAGING_ACCOUNT_ID_RE.test(id)) return null
  return { id, makeDefault: body?.make_default === true }
}

export async function POST(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const input = await readId(request)
    if (!input) {
      return NextResponse.json({ error: 'messaging_account_id must be a numeric ID.' }, { status: 400 })
    }
    const config = await loadConfig(supabase, accountId)
    if (!config) {
      return NextResponse.json({ error: 'Connect a WhatsApp number first.' }, { status: 400 })
    }
    let label: string | null = null
    try {
      label = await probeMessagingAccount(input.id, decrypt(config.access_token))
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return NextResponse.json(
        {
          error: `The saved access token cannot access Messaging account ${input.id}: ${msg}`,
          code: 'messaging_account_inaccessible',
        },
        { status: 400 },
      )
    }
    await upsertMessagingAccountLink(supabase, {
      accountId,
      whatsappConfigId: config.id,
      messagingAccountId: input.id,
      source: 'manual',
      makeDefault: input.makeDefault,
    })
    if (label) {
      await supabase
        .from('whatsapp_messaging_accounts')
        .update({ label })
        .eq('whatsapp_config_id', config.id)
        .eq('messaging_account_id', input.id)
    }
    const selection = await syncMessagingAccountSelection(supabase, {
      whatsappConfigId: config.id,
      phoneNumberId: config.phone_number_id,
    })
    return NextResponse.json({ success: true, selection })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function PATCH(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const input = await readId(request)
    if (!input) {
      return NextResponse.json({ error: 'messaging_account_id must be a numeric ID.' }, { status: 400 })
    }
    const config = await loadConfig(supabase, accountId)
    if (!config) return NextResponse.json({ error: 'No WhatsApp configuration.' }, { status: 404 })
    const links = await listLinks(supabase, config.id)
    if (!links.some((l) => l.messaging_account_id === input.id)) {
      return NextResponse.json({ error: 'That Messaging account is not linked.' }, { status: 404 })
    }
    await upsertMessagingAccountLink(supabase, {
      accountId,
      whatsappConfigId: config.id,
      messagingAccountId: input.id,
      source: 'manual',
      makeDefault: true,
    })
    const selection = await syncMessagingAccountSelection(supabase, {
      whatsappConfigId: config.id,
      phoneNumberId: config.phone_number_id,
    })
    return NextResponse.json({ success: true, selection })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(request: Request) {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const id = new URL(request.url).searchParams.get('messaging_account_id')?.trim() ?? ''
    if (!MESSAGING_ACCOUNT_ID_RE.test(id)) {
      return NextResponse.json({ error: 'messaging_account_id must be a numeric ID.' }, { status: 400 })
    }
    const config = await loadConfig(supabase, accountId)
    if (!config) return NextResponse.json({ error: 'No WhatsApp configuration.' }, { status: 404 })
    const links = await listLinks(supabase, config.id)
    if (links.length <= 1) {
      return NextResponse.json(
        { error: 'A connected number needs at least one Messaging account.' },
        { status: 400 },
      )
    }
    const { error } = await supabase
      .from('whatsapp_messaging_accounts')
      .delete()
      .eq('whatsapp_config_id', config.id)
      .eq('messaging_account_id', id)
    if (error) throw new Error('Failed to unlink Messaging account')
    // Removing the default leaves the number ambiguous (if 2+ remain)
    // until an admin picks a new one — deliberately not auto-promoted.
    const selection = await syncMessagingAccountSelection(supabase, {
      whatsappConfigId: config.id,
      phoneNumberId: config.phone_number_id,
    })
    return NextResponse.json({ success: true, selection })
  } catch (err) {
    return toErrorResponse(err)
  }
}
