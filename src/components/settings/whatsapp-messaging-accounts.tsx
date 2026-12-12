'use client';

import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Loader2, Star } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface LinkedAccount {
  messaging_account_id: string;
  label: string | null;
  is_default: boolean;
  subscribed_apps_at: string | null;
}

interface Selection {
  default_messaging_account_id: string | null;
  send_messaging_account_id: string | null;
  ambiguous: boolean;
}

/**
 * Messaging accounts (formerly WhatsApp Business Accounts) the connected
 * number can send through. Templates, billing and webhook subscriptions
 * belong to a Messaging account; one number can be reachable through
 * several. With more than one linked, the default is sent on every
 * message so Meta bills the right account — and with none chosen,
 * sending pauses instead of guessing.
 */
export function WhatsAppMessagingAccounts({
  canEdit,
  onChanged,
}: {
  canEdit: boolean;
  onChanged?: () => void;
}) {
  const t = useTranslations('Settings.whatsappMessagingAccounts');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [accounts, setAccounts] = useState<LinkedAccount[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [newId, setNewId] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/whatsapp/messaging-accounts');
      const data = await res.json();
      if (res.ok) {
        setAccounts(data.accounts ?? []);
        setSelection(data.selection ?? null);
      }
    } catch {
      // Non-fatal: the card simply shows nothing.
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function mutate(method: 'POST' | 'PATCH' | 'DELETE', id: string, makeDefault = false) {
    setBusy(true);
    try {
      const res = await fetch(
        method === 'DELETE'
          ? `/api/whatsapp/messaging-accounts?messaging_account_id=${encodeURIComponent(id)}`
          : '/api/whatsapp/messaging-accounts',
        {
          method,
          headers: { 'Content-Type': 'application/json' },
          body:
            method === 'DELETE'
              ? undefined
              : JSON.stringify({ messaging_account_id: id, make_default: makeDefault }),
        },
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        toast.error(data.error || t('saveFailed'));
        return;
      }
      toast.success(t('saved'));
      setNewId('');
      await load();
      onChanged?.();
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return null;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-foreground">{t('title')}</CardTitle>
        <CardDescription className="text-muted-foreground">{t('description')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {selection?.ambiguous && (
          <div className="flex items-start gap-2 rounded border border-amber-700/50 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
            <span>{t('ambiguous')}</span>
          </div>
        )}
        <ul className="space-y-2">
          {accounts.map((a) => (
            <li
              key={a.messaging_account_id}
              className="flex flex-wrap items-center justify-between gap-2 rounded border border-border px-3 py-2 text-sm"
            >
              <div className="min-w-0">
                <p className="font-mono text-foreground">{a.messaging_account_id}</p>
                <p className="text-xs text-muted-foreground">
                  {a.label ? `${a.label} · ` : ''}
                  {a.is_default ? t('defaultBadge') : t('notDefault')}
                </p>
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  {!a.is_default && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => mutate('PATCH', a.messaging_account_id, true)}
                    >
                      <Star className="size-3.5" />
                      {t('makeDefault')}
                    </Button>
                  )}
                  {accounts.length > 1 && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => mutate('DELETE', a.messaging_account_id)}
                    >
                      {t('remove')}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
          {accounts.length === 0 && (
            <li className="text-xs text-muted-foreground">{t('none')}</li>
          )}
        </ul>
        {accounts.length > 1 && !selection?.ambiguous && (
          <p className="text-xs text-muted-foreground">{t('multiHint')}</p>
        )}
        {canEdit && (
          <div className="flex gap-2">
            <Input
              inputMode="numeric"
              placeholder={t('addPlaceholder')}
              value={newId}
              onChange={(e) => setNewId(e.target.value.replace(/\D/g, ''))}
              className="bg-muted border-border text-foreground font-mono"
            />
            <Button
              variant="outline"
              disabled={busy || newId.length < 5}
              onClick={() => mutate('POST', newId)}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {t('add')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
