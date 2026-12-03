"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Check, Copy, Moon, Sun } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { useTheme } from "@/hooks/use-theme";
import { MODES } from "@/lib/themes";
import { cn } from "@/lib/utils";

type Source = "database" | "env" | "none";

type SettingsPayload = {
  razorpay_key_id: string;
  has_razorpay_secret: boolean;
  has_razorpay_webhook_secret: boolean;
  configured: boolean;
  source: Source;
  mode: "test" | "live" | null;
  active_key_id: string;
  unsynced_paid_count: number;
};

type GooglePayload = {
  google_client_id: string;
  has_google_client_secret: boolean;
  configured: boolean;
  source: Source;
  redirect_uri: string;
};

type MetaPayload = {
  facebook_app_id: string;
  facebook_login_config_id: string;
  whatsapp_signup_config_id?: string;
  has_facebook_app_secret: boolean;
  configured: boolean;
  source: Source;
};

export default function SuperAdminSettingsPage() {
  const t = useTranslations("SuperAdmin.settings");
  const appearanceT = useTranslations("SuperAdmin.appearance");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [payload, setPayload] = useState<SettingsPayload | null>(null);
  const [keyId, setKeyId] = useState("");
  const [secret, setSecret] = useState("");
  const [secretEdited, setSecretEdited] = useState(false);
  const [clearSecret, setClearSecret] = useState(false);
  const [webhookSecret, setWebhookSecret] = useState("");
  const [webhookEdited, setWebhookEdited] = useState(false);
  const [clearWebhook, setClearWebhook] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(true);
  const [googleSaving, setGoogleSaving] = useState(false);
  const [googlePayload, setGooglePayload] = useState<GooglePayload | null>(null);
  const [googleClientId, setGoogleClientId] = useState("");
  const [googleSecret, setGoogleSecret] = useState("");
  const [googleSecretEdited, setGoogleSecretEdited] = useState(false);
  const [clearGoogleSecret, setClearGoogleSecret] = useState(false);
  const [metaLoading, setMetaLoading] = useState(true);
  const [metaSaving, setMetaSaving] = useState(false);
  const [metaPayload, setMetaPayload] = useState<MetaPayload | null>(null);
  const [metaAppId, setMetaAppId] = useState("");
  const [metaConfigId, setMetaConfigId] = useState("");
  const [waSignupConfigId, setWaSignupConfigId] = useState("");
  const [metaSecret, setMetaSecret] = useState("");
  const [metaSecretEdited, setMetaSecretEdited] = useState(false);
  const [clearMetaSecret, setClearMetaSecret] = useState(false);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const webhookUrl = origin ? `${origin}/api/billing/razorpay/webhook` : "";
  const googleRedirect =
    googlePayload?.redirect_uri ||
    (origin ? `${origin}/api/google/sheets/oauth/callback` : "");

  const apply = useCallback((d: SettingsPayload) => {
    setPayload(d);
    setKeyId(d.razorpay_key_id ?? "");
    setSecret("");
    setSecretEdited(false);
    setClearSecret(false);
    setWebhookSecret("");
    setWebhookEdited(false);
    setClearWebhook(false);
  }, []);

  const load = useCallback(async () => {
    const res = await fetch("/api/super-admin/settings");
    const d = (await res.json().catch(() => ({}))) as SettingsPayload & {
      error?: string;
    };
    if (!res.ok) {
      toast.error(d.error ?? t("loadFailed"));
      return false;
    }
    apply(d);
    return true;
  }, [apply, t]);

  const applyGoogle = useCallback((d: GooglePayload) => {
    setGooglePayload(d);
    setGoogleClientId(d.google_client_id ?? "");
    setGoogleSecret("");
    setGoogleSecretEdited(false);
    setClearGoogleSecret(false);
  }, []);

  const loadGoogle = useCallback(async () => {
    const res = await fetch("/api/super-admin/google");
    const d = (await res.json().catch(() => ({}))) as GooglePayload & {
      error?: string;
    };
    if (!res.ok) {
      toast.error(d.error ?? t("googleLoadFailed"));
      return false;
    }
    applyGoogle(d);
    return true;
  }, [applyGoogle, t]);

  useEffect(() => {
    void load().finally(() => setLoading(false));
  }, [load]);

  useEffect(() => {
    void loadGoogle().finally(() => setGoogleLoading(false));
  }, [loadGoogle]);

  const applyMeta = useCallback((d: MetaPayload) => {
    setMetaPayload(d);
    setMetaAppId(d.facebook_app_id ?? "");
    setMetaConfigId(d.facebook_login_config_id ?? "");
    setWaSignupConfigId(d.whatsapp_signup_config_id ?? "");
    setMetaSecret("");
    setMetaSecretEdited(false);
    setClearMetaSecret(false);
  }, []);

  const loadMeta = useCallback(async () => {
    const res = await fetch("/api/super-admin/meta");
    const d = (await res.json().catch(() => ({}))) as MetaPayload & {
      error?: string;
    };
    if (!res.ok) {
      toast.error(d.error ?? t("metaLoadFailed"));
      return false;
    }
    applyMeta(d);
    return true;
  }, [applyMeta, t]);

  useEffect(() => {
    void loadMeta().finally(() => setMetaLoading(false));
  }, [loadMeta]);

  async function save() {
    setSaving(true);
    try {
      const res = await fetch("/api/super-admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          razorpay_key_id: keyId,
          razorpay_key_secret: clearSecret ? null : secretEdited ? secret : undefined,
          razorpay_webhook_secret: clearWebhook
            ? null
            : webhookEdited
              ? webhookSecret
              : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as SettingsPayload & {
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error ?? t("saveFailed"));
        return;
      }
      toast.success(t("saved"));
      apply(data);
    } finally {
      setSaving(false);
    }
  }

  async function syncPlans() {
    setSyncing(true);
    try {
      const res = await fetch("/api/super-admin/settings", { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        synced?: number;
        failed?: number;
        unsynced_paid_count?: number;
      };
      if (!res.ok) {
        toast.error(data.error ?? t("syncFailed"));
        return;
      }
      if ((data.failed ?? 0) > 0) {
        toast.error(t("syncPartial", { synced: data.synced ?? 0, failed: data.failed ?? 0 }));
      } else {
        toast.success(t("syncDone", { count: data.synced ?? 0 }));
      }
      await load();
    } finally {
      setSyncing(false);
    }
  }

  async function copyWebhook() {
    if (!webhookUrl) return;
    await navigator.clipboard.writeText(webhookUrl);
    toast.success(t("copied"));
  }

  async function saveGoogle() {
    setGoogleSaving(true);
    try {
      const res = await fetch("/api/super-admin/google", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          google_client_id: googleClientId,
          google_client_secret: clearGoogleSecret
            ? null
            : googleSecretEdited
              ? googleSecret
              : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as GooglePayload & {
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error ?? t("googleSaveFailed"));
        return;
      }
      toast.success(t("googleSaved"));
      applyGoogle(data);
    } finally {
      setGoogleSaving(false);
    }
  }

  async function copyGoogleRedirect() {
    if (!googleRedirect) return;
    await navigator.clipboard.writeText(googleRedirect);
    toast.success(t("googleCopied"));
  }

  async function saveMeta() {
    setMetaSaving(true);
    try {
      const res = await fetch("/api/super-admin/meta", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          facebook_app_id: metaAppId,
          facebook_login_config_id: metaConfigId,
          whatsapp_signup_config_id: waSignupConfigId,
          facebook_app_secret: clearMetaSecret
            ? null
            : metaSecretEdited
              ? metaSecret
              : undefined,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as MetaPayload & {
        error?: string;
      };
      if (!res.ok) {
        toast.error(data.error ?? t("metaSaveFailed"));
        return;
      }
      toast.success(t("metaSaved"));
      applyMeta(data);
    } finally {
      setMetaSaving(false);
    }
  }

  const source = payload?.source ?? "none";
  const mode = payload?.mode ?? null;

  return (
    <div className="max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">{t("title")}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{appearanceT("title")}</CardTitle>
          <CardDescription>{appearanceT("subtitle")}</CardDescription>
        </CardHeader>
        <CardContent>
          <AppearanceModePicker />
        </CardContent>
      </Card>

      {loading ? (
        <p className="text-muted-foreground">{t("loading")}</p>
      ) : (
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="text-base">{t("gatewayTitle")}</CardTitle>
              <CardDescription>{t("gatewayDesc")}</CardDescription>
            </div>
            <StatusBadge
              configured={Boolean(payload?.configured)}
              source={source}
              mode={mode}
              configuredLabel={t("statusConfigured")}
              envLabel={t("statusEnv")}
              missingLabel={t("statusMissing")}
              testLabel={t("modeTest")}
              liveLabel={t("modeLive")}
            />
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-xs text-muted-foreground">{t("notShopifyHint")}</p>
          {source === "env" ? (
            <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
              {t("envFallback", { key: payload?.active_key_id || "—" })}
            </p>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="rzp-key-id">{t("keyId")}</Label>
            <Input
              id="rzp-key-id"
              value={keyId}
              onChange={(e) => setKeyId(e.target.value)}
              placeholder="rzp_live_… or rzp_test_…"
              autoComplete="off"
            />
          </div>

          <SecretField
            id="rzp-secret"
            label={t("keySecret")}
            saved={Boolean(payload?.has_razorpay_secret)}
            pendingClear={clearSecret}
            value={secret}
            savedLabel={t("savedStatus")}
            notSetLabel={t("notSet")}
            willClearLabel={t("willClear")}
            keepPlaceholder={t("keepPlaceholder")}
            pastePlaceholder={t("pastePlaceholder")}
            clearLabel={t("clear")}
            onChange={(v) => {
              setSecret(v);
              setSecretEdited(true);
              setClearSecret(false);
            }}
            onClear={() => {
              setSecret("");
              setSecretEdited(false);
              setClearSecret(true);
            }}
          />

          <SecretField
            id="rzp-webhook"
            label={t("webhookSecret")}
            saved={Boolean(payload?.has_razorpay_webhook_secret)}
            pendingClear={clearWebhook}
            value={webhookSecret}
            savedLabel={t("savedStatus")}
            notSetLabel={t("notSet")}
            willClearLabel={t("willClear")}
            keepPlaceholder={t("keepPlaceholder")}
            pastePlaceholder={t("pastePlaceholder")}
            clearLabel={t("clear")}
            onChange={(v) => {
              setWebhookSecret(v);
              setWebhookEdited(true);
              setClearWebhook(false);
            }}
            onClear={() => {
              setWebhookSecret("");
              setWebhookEdited(false);
              setClearWebhook(true);
            }}
          />

          <div className="space-y-2">
            <Label>{t("webhookUrl")}</Label>
            <div className="flex gap-2">
              <Input readOnly value={webhookUrl} />
              <Button type="button" variant="outline" onClick={() => void copyWebhook()}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("webhookHint")}</p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void save()} disabled={saving}>
              {saving ? t("saving") : t("save")}
            </Button>
            {payload?.configured && (payload.unsynced_paid_count ?? 0) > 0 ? (
              <Button
                type="button"
                variant="outline"
                disabled={syncing}
                onClick={() => void syncPlans()}
              >
                {syncing
                  ? t("syncing")
                  : t("syncPlans", { count: payload.unsynced_paid_count })}
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
      )}

      {googleLoading ? (
        <p className="text-muted-foreground">{t("loading")}</p>
      ) : (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">{t("googleTitle")}</CardTitle>
                <CardDescription>{t("googleDesc")}</CardDescription>
              </div>
              <StatusBadge
                configured={Boolean(googlePayload?.configured)}
                source={googlePayload?.source ?? "none"}
                mode={null}
                configuredLabel={t("statusConfigured")}
                envLabel={t("statusEnv")}
                missingLabel={t("statusMissing")}
                testLabel={t("modeTest")}
                liveLabel={t("modeLive")}
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">{t("googleHint")}</p>
            {googlePayload?.source === "env" ? (
              <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {t("googleEnvFallback")}
              </p>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="google-client-id">{t("googleClientId")}</Label>
              <Input
                id="google-client-id"
                value={googleClientId}
                onChange={(e) => setGoogleClientId(e.target.value)}
                placeholder="….apps.googleusercontent.com"
                autoComplete="off"
              />
            </div>

            <SecretField
              id="google-client-secret"
              label={t("googleClientSecret")}
              saved={Boolean(googlePayload?.has_google_client_secret)}
              pendingClear={clearGoogleSecret}
              value={googleSecret}
              savedLabel={t("savedStatus")}
              notSetLabel={t("notSet")}
              willClearLabel={t("willClear")}
              keepPlaceholder={t("keepPlaceholder")}
              pastePlaceholder={t("pastePlaceholder")}
              clearLabel={t("clear")}
              onChange={(v) => {
                setGoogleSecret(v);
                setGoogleSecretEdited(true);
                setClearGoogleSecret(false);
              }}
              onClear={() => {
                setGoogleSecret("");
                setGoogleSecretEdited(false);
                setClearGoogleSecret(true);
              }}
            />

            <div className="space-y-2">
              <Label>{t("googleRedirectUri")}</Label>
              <div className="flex gap-2">
                <Input readOnly value={googleRedirect} />
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void copyGoogleRedirect()}
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{t("googleRedirectHint")}</p>
            </div>

            <Button onClick={() => void saveGoogle()} disabled={googleSaving}>
              {googleSaving ? t("saving") : t("save")}
            </Button>
          </CardContent>
        </Card>
      )}

      {metaLoading ? (
        <p className="text-muted-foreground">{t("loading")}</p>
      ) : (
        <Card>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <CardTitle className="text-base">{t("metaTitle")}</CardTitle>
                <CardDescription>{t("metaDesc")}</CardDescription>
              </div>
              <StatusBadge
                configured={Boolean(metaPayload?.configured)}
                source={metaPayload?.source ?? "none"}
                mode={null}
                configuredLabel={t("statusConfigured")}
                envLabel={t("statusEnv")}
                missingLabel={t("statusMissing")}
                testLabel={t("modeTest")}
                liveLabel={t("modeLive")}
              />
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-xs text-muted-foreground">{t("metaHint")}</p>
            {metaPayload?.source === "env" ? (
              <p className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                {t("metaEnvFallback")}
              </p>
            ) : null}

            <div className="space-y-2">
              <Label htmlFor="meta-app-id">{t("metaAppId")}</Label>
              <Input
                id="meta-app-id"
                value={metaAppId}
                onChange={(e) => setMetaAppId(e.target.value)}
                placeholder="2367862230404408"
                autoComplete="off"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="meta-config-id">{t("metaConfigId")}</Label>
              <Input
                id="meta-config-id"
                value={metaConfigId}
                onChange={(e) => setMetaConfigId(e.target.value)}
                placeholder=""
                autoComplete="off"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="meta-wa-signup-config-id">
                {t("metaWhatsAppSignupConfigId")}
              </Label>
              <Input
                id="meta-wa-signup-config-id"
                value={waSignupConfigId}
                onChange={(e) => setWaSignupConfigId(e.target.value)}
                placeholder=""
                autoComplete="off"
              />
              <p className="text-xs text-muted-foreground">
                {t("metaWhatsAppSignupConfigHint")}
              </p>
            </div>

            <SecretField
              id="meta-app-secret"
              label={t("metaAppSecret")}
              saved={Boolean(metaPayload?.has_facebook_app_secret)}
              pendingClear={clearMetaSecret}
              value={metaSecret}
              savedLabel={t("savedStatus")}
              notSetLabel={t("notSet")}
              willClearLabel={t("willClear")}
              keepPlaceholder={t("keepPlaceholder")}
              pastePlaceholder={t("pastePlaceholder")}
              clearLabel={t("clear")}
              onChange={(v) => {
                setMetaSecret(v);
                setMetaSecretEdited(true);
                setClearMetaSecret(false);
              }}
              onClear={() => {
                setMetaSecret("");
                setMetaSecretEdited(false);
                setClearMetaSecret(true);
              }}
            />

            <Button onClick={() => void saveMeta()} disabled={metaSaving}>
              {metaSaving ? t("saving") : t("save")}
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function AppearanceModePicker() {
  const { mode, setMode } = useTheme();
  const t = useTranslations("SuperAdmin.appearance");

  return (
    <div
      role="radiogroup"
      aria-label={t("mode")}
      className="grid max-w-md grid-cols-2 gap-3"
    >
      {MODES.map((m) => {
        const isLight = m === "light";
        const Icon = isLight ? Sun : Moon;
        const isActive = m === mode;
        return (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={isActive}
            aria-label={t("useMode", { mode: t(m) })}
            onClick={() => setMode(m)}
            className={cn(
              "flex items-center gap-3 rounded-lg border bg-card p-4 text-left transition-colors",
              isActive
                ? "border-primary/60 ring-2 ring-primary/40"
                : "border-border hover:bg-muted/40",
            )}
          >
            <span
              aria-hidden
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground"
            >
              <Icon className="h-4 w-4" />
            </span>
            <span className="flex-1 text-sm font-semibold text-foreground">
              {t(m)}
            </span>
            {isActive ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
                <Check className="h-3 w-3" />
                {t("active")}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

function StatusBadge({
  configured,
  source,
  mode,
  configuredLabel,
  envLabel,
  missingLabel,
  testLabel,
  liveLabel,
}: {
  configured: boolean;
  source: Source;
  mode: "test" | "live" | null;
  configuredLabel: string;
  envLabel: string;
  missingLabel: string;
  testLabel: string;
  liveLabel: string;
}) {
  if (!configured) return <Badge variant="secondary">{missingLabel}</Badge>;
  const label = source === "env" ? envLabel : configuredLabel;
  return (
    <div className="flex flex-wrap gap-1">
      <Badge>{label}</Badge>
      {mode ? <Badge variant="outline">{mode === "test" ? testLabel : liveLabel}</Badge> : null}
    </div>
  );
}

function SecretField({
  id,
  label,
  value,
  saved,
  pendingClear,
  savedLabel,
  notSetLabel,
  willClearLabel,
  keepPlaceholder,
  pastePlaceholder,
  clearLabel,
  onChange,
  onClear,
}: {
  id: string;
  label: string;
  value: string;
  saved: boolean;
  pendingClear: boolean;
  savedLabel: string;
  notSetLabel: string;
  willClearLabel: string;
  keepPlaceholder: string;
  pastePlaceholder: string;
  clearLabel: string;
  onChange: (v: string) => void;
  onClear: () => void;
}) {
  const status = pendingClear ? willClearLabel : saved ? savedLabel : notSetLabel;
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>
          {label}{" "}
          <span className="font-normal text-muted-foreground">({status})</span>
        </Label>
        {saved && !pendingClear ? (
          <Button type="button" variant="ghost" size="sm" onClick={onClear}>
            {clearLabel}
          </Button>
        ) : null}
      </div>
      <Input
        id={id}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={saved && !pendingClear ? keepPlaceholder : pastePlaceholder}
        autoComplete="off"
        disabled={pendingClear}
      />
    </div>
  );
}
