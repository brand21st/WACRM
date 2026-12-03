'use client';

import Script from 'next/script';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Smartphone,
} from 'lucide-react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

type LaunchConfig = {
  appId: string;
  configId: string;
  graphVersion: string;
  enabled: boolean;
};

type SessionInfo = {
  event: string;
  wabaId?: string;
  phoneNumberId?: string;
  businessId?: string;
};

type CoexistenceStatus = {
  coexistence: boolean;
  is_on_biz_app?: boolean | null;
  sync_window_open?: boolean;
  contacts_sync_requested_at?: string | null;
  history_sync_requested_at?: string | null;
  history_sync_status?:
    | 'requested'
    | 'in_progress'
    | 'complete'
    | 'declined'
    | 'failed'
    | null;
  history_sync_progress?: number | null;
  history_sync_error?: string | null;
  partner_removed_at?: string | null;
  disconnection_reason?: string | null;
};

type FacebookSdk = {
  init: (opts: Record<string, unknown>) => void;
  login: (
    cb: (res: { authResponse?: { code?: string } | null }) => void,
    opts: Record<string, unknown>,
  ) => void;
};

function getFacebookSdk(): FacebookSdk | undefined {
  return (window as unknown as { FB?: FacebookSdk }).FB;
}

const SESSION_WAIT_MS = 4000;

/**
 * WhatsApp Embedded Signup, including WhatsApp Business app
 * coexistence: a merchant keeps using the phone app on the same number
 * while Vachat sends and receives through Cloud API.
 */
export function WhatsAppEmbeddedSignup({
  canEdit,
  onConnected,
}: {
  canEdit: boolean;
  onConnected: () => void | Promise<void>;
}) {
  const t = useTranslations('Settings.whatsappSignup');
  const [launch, setLaunch] = useState<LaunchConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<CoexistenceStatus | null>(null);
  const [retrying, setRetrying] = useState(false);
  const sessionRef = useRef<SessionInfo | null>(null);

  const loadStatus = useCallback(async () => {
    const res = await fetch('/api/whatsapp/coexistence').catch(() => null);
    if (res?.ok) setStatus(await res.json());
  }, []);

  useEffect(() => {
    void (async () => {
      const res = await fetch('/api/whatsapp/embedded-signup').catch(() => null);
      if (res?.ok) setLaunch(await res.json());
    })();
    void loadStatus();
  }, [loadStatus]);

  // Poll while the history import is running.
  const syncing =
    status?.history_sync_status === 'requested' ||
    status?.history_sync_status === 'in_progress';
  useEffect(() => {
    if (!syncing) return;
    const id = window.setInterval(() => void loadStatus(), 10_000);
    return () => window.clearInterval(id);
  }, [syncing, loadStatus]);

  // Session logging: Embedded Signup posts asset ids and the finish
  // type (FINISH vs FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING) here.
  useEffect(() => {
    function onMessage(event: MessageEvent) {
      if (typeof event.origin !== 'string') return;
      let host = '';
      try {
        host = new URL(event.origin).hostname;
      } catch {
        return;
      }
      if (host !== 'facebook.com' && !host.endsWith('.facebook.com')) return;
      let data: {
        type?: string;
        event?: string;
        data?: Record<string, unknown>;
      };
      try {
        data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
      } catch {
        return;
      }
      if (data?.type !== 'WA_EMBEDDED_SIGNUP') return;
      const payload = data.data ?? {};
      if (data.event === 'CANCEL') {
        sessionRef.current = { event: 'CANCEL' };
        return;
      }
      if (data.event === 'ERROR') {
        const message =
          typeof payload.error_message === 'string'
            ? payload.error_message
            : t('flowError');
        toast.error(message);
        return;
      }
      sessionRef.current = {
        event: data.event ?? '',
        wabaId: typeof payload.waba_id === 'string' ? payload.waba_id : undefined,
        phoneNumberId:
          typeof payload.phone_number_id === 'string'
            ? payload.phone_number_id
            : undefined,
        businessId:
          typeof payload.business_id === 'string' ? payload.business_id : undefined,
      };
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [t]);

  async function waitForSession(): Promise<SessionInfo | null> {
    const started = Date.now();
    while (Date.now() - started < SESSION_WAIT_MS) {
      const s = sessionRef.current;
      if (s && s.event !== 'CANCEL' && s.wabaId && s.phoneNumberId) return s;
      await new Promise((r) => window.setTimeout(r, 200));
    }
    return null;
  }

  async function finishSignup(code: string) {
    const session = await waitForSession();
    if (!session) {
      toast.error(t('missingSession'));
      setBusy(false);
      return;
    }
    const coexistence =
      session.event === 'FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING';
    try {
      const res = await fetch('/api/whatsapp/embedded-signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code,
          waba_id: session.wabaId,
          phone_number_id: session.phoneNumberId,
          business_id: session.businessId,
          coexistence,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        sync?: { errors?: string[] } | null;
      };
      if (!res.ok) {
        toast.error(data.error || t('connectFailed'));
        return;
      }
      if (coexistence) {
        toast.success(t('coexistenceConnected'));
        if (data.sync?.errors?.length) {
          toast.warning(data.sync.errors.join(' · '));
        }
      } else {
        toast.success(t('connected'));
      }
      await onConnected();
      await loadStatus();
    } catch {
      toast.error(t('connectFailed'));
    } finally {
      setBusy(false);
    }
  }

  function launchSignup(attempt = 0) {
    const FB = getFacebookSdk();
    if (!FB) {
      if (attempt < 15) {
        window.setTimeout(() => launchSignup(attempt + 1), 200);
        return;
      }
      toast.error(t('sdkNotReady'));
      return;
    }
    sessionRef.current = null;
    setBusy(true);
    FB.login(
      (response) => {
        const code = response.authResponse?.code;
        if (!code) {
          setBusy(false);
          if (sessionRef.current?.event !== 'CANCEL') {
            toast.error(t('cancelled'));
          }
          return;
        }
        void finishSignup(code);
      },
      {
        config_id: launch?.configId,
        response_type: 'code',
        override_default_response_type: true,
        extras: {
          setup: {},
          featureType: 'whatsapp_business_app_onboarding',
          sessionInfoVersion: '3',
        },
      },
    );
  }

  async function retrySync() {
    setRetrying(true);
    try {
      const res = await fetch('/api/whatsapp/coexistence', { method: 'POST' });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        errors?: string[];
      };
      if (!res.ok) toast.error(data.error || t('retryFailed'));
      else if (data.errors?.length) toast.warning(data.errors.join(' · '));
      else toast.success(t('retryStarted'));
      await loadStatus();
    } finally {
      setRetrying(false);
    }
  }

  // Shown even before Embedded Signup is configured, so admins learn
  // coexistence exists and what it needs.
  const showConnectCard = Boolean(launch);
  const showStatus = Boolean(status?.coexistence);
  if (!showConnectCard && !showStatus) return null;

  const progress = Math.max(0, Math.min(100, status?.history_sync_progress ?? 0));
  const missingRequest =
    status?.coexistence &&
    (!status.contacts_sync_requested_at || !status.history_sync_requested_at);

  return (
    <div className="space-y-6">
      {launch?.enabled && (
        <Script
          src="https://connect.facebook.net/en_US/sdk.js"
          strategy="afterInteractive"
          crossOrigin="anonymous"
          onLoad={() => {
            getFacebookSdk()?.init({
              appId: launch.appId,
              autoLogAppEvents: true,
              xfbml: false,
              version: launch.graphVersion,
            });
          }}
        />
      )}

      {showStatus && status && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 text-foreground">
              <Smartphone className="size-4" />
              {t('statusTitle')}
              <Badge variant="secondary">{t('coexistenceBadge')}</Badge>
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('statusDesc')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            {status.partner_removed_at ? (
              <Alert className="border-amber-300 bg-amber-50 dark:border-amber-600/40 dark:bg-amber-950/30">
                <AlertTriangle className="size-4 text-amber-600 dark:text-amber-400" />
                <AlertTitle>{t('disconnectedTitle')}</AlertTitle>
                <AlertDescription className="text-muted-foreground">
                  {t('disconnectedDesc', {
                    reason: status.disconnection_reason ?? '—',
                  })}
                </AlertDescription>
              </Alert>
            ) : null}

            <div className="flex items-center gap-2">
              {status.contacts_sync_requested_at ? (
                <CheckCircle2 className="size-4 text-primary" />
              ) : (
                <AlertTriangle className="size-4 text-amber-500" />
              )}
              <span>
                {status.contacts_sync_requested_at
                  ? t('contactsSynced')
                  : t('contactsNotRequested')}
              </span>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-2">
                {status.history_sync_status === 'complete' ? (
                  <CheckCircle2 className="size-4 text-primary" />
                ) : syncing ? (
                  <Loader2 className="size-4 animate-spin text-muted-foreground" />
                ) : (
                  <AlertTriangle className="size-4 text-amber-500" />
                )}
                <span>
                  {t(`history.${status.history_sync_status ?? 'notRequested'}`, {
                    progress,
                  })}
                </span>
              </div>
              {syncing && (
                <>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary transition-all"
                      style={{ width: `${progress}%` }}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">{t('keepAppOpen')}</p>
                </>
              )}
              {status.history_sync_error && (
                <p className="text-xs text-red-600 dark:text-red-500">{status.history_sync_error}</p>
              )}
            </div>

            {canEdit && missingRequest && status.sync_window_open && (
              <Button
                variant="outline"
                disabled={retrying}
                className="h-11 w-full sm:h-8 sm:w-auto"
                onClick={() => void retrySync()}
              >
                {retrying ? (
                  <Loader2 className="size-4 animate-spin" />
                ) : (
                  <RefreshCw className="size-4" />
                )}
                {t('retrySync')}
              </Button>
            )}
            {missingRequest && status.sync_window_open === false && (
              <p className="text-xs text-muted-foreground">{t('windowClosed')}</p>
            )}
          </CardContent>
        </Card>
      )}

      {showConnectCard && (
        <Card>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 text-foreground">
              {t('title')}
              <Badge variant="secondary">{t('coexistenceBadge')}</Badge>
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              {t('description')}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <ul className="list-disc space-y-1.5 pl-5 text-xs leading-relaxed text-muted-foreground sm:text-sm">
              <li>{t('noteVersion')}</li>
              <li>{t('noteSync')}</li>
              <li>{t('noteLimits')}</li>
              <li>{t('noteThroughput')}</li>
            </ul>
            {!launch?.enabled ? (
              <p className="rounded-md border border-dashed border-border bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">{t('notConfigured')}</p>
            ) : canEdit ? (
              <Button
                className="h-11 w-full bg-[#1877F2] text-white hover:bg-[#166FE5]"
                disabled={busy}
                onClick={() => launchSignup()}
              >
                {busy ? <Loader2 className="size-4 animate-spin" /> : null}
                {busy ? t('connecting') : t('connectButton')}
              </Button>
            ) : (
              <p className="text-xs text-muted-foreground">{t('adminOnly')}</p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
