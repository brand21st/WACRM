"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  ExternalLink,
  Loader2,
  MapPin,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Trash2,
  Truck,
  Upload,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { OrderCardView } from "@/lib/orders/order-view";
import type { OrderAddress } from "@/lib/orders/address";

const ADDRESS_INPUTS: Array<keyof OrderAddress> = [
  "receiver_name",
  "mobile",
  "house",
  "street",
  "landmark",
  "city",
  "district",
  "state",
  "pincode",
];

const STAGE_TONE: Record<string, string> = {
  delivered: "bg-primary/15 text-primary",
  shipment_booked: "bg-primary/15 text-primary",
  shipped: "bg-primary/15 text-primary",
  in_transit: "bg-primary/15 text-primary",
  out_for_delivery: "bg-primary/15 text-primary",
  booking_failed: "bg-red-500/15 text-red-400",
  ndr: "bg-red-500/15 text-red-400",
  rto: "bg-red-500/15 text-red-400",
  cancelled: "bg-muted text-muted-foreground",
};

function money(paise: number, currency: string): string {
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(paise / 100);
  } catch {
    return `${currency} ${(paise / 100).toFixed(2)}`;
  }
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { ok: res.ok && data.ok !== false, data };
}

export function OrderPanel({ conversationId }: { conversationId: string | null }) {
  const t = useTranslations("Inbox.orders");
  const [orders, setOrders] = useState<OrderCardView[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<OrderCardView | null>(null);
  const [booking, setBooking] = useState<OrderCardView | null>(null);

  const load = useCallback(async () => {
    if (!conversationId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/commerce/orders?conversationId=${encodeURIComponent(conversationId)}`);
      if (res.ok) {
        const data = (await res.json()) as { orders: OrderCardView[] };
        setOrders(data.orders ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [conversationId]);

  useEffect(() => {
    void load();
  }, [load]);

  const reason = useCallback(
    (data: Record<string, unknown>) => {
      const blockers = Array.isArray(data.blockers) ? (data.blockers as string[]) : [];
      const code = blockers[0] ?? (typeof data.reason === "string" ? data.reason : "");
      const key = `errors.${code}`;
      return code && t.has(key) ? t(key) : t("errors.generic");
    },
    [t],
  );

  const run = useCallback(
    async (key: string, url: string, body: unknown, success: string) => {
      setBusy(key);
      try {
        const { ok, data } = await postJson(url, body);
        if (ok) toast.success(success);
        else toast.error(reason(data));
      } catch {
        toast.error(t("errors.generic"));
      } finally {
        setBusy(null);
        void load();
      }
    },
    [load, reason, t],
  );

  if (!conversationId) return null;

  const action = (o: OrderCardView, name: string) =>
    run(`${o.id}:${name}`, `/api/commerce/orders/${o.id}/actions`, { action: name }, t(`done.${name}`));
  const postbus = (o: OrderCardView, name: "sync" | "refresh", key: string = name) =>
    run(`${o.id}:${key}`, `/api/commerce/orders/${o.id}/postbus`, { action: name }, t(`done.${key}`));

  return (
    <div>
      <div className="flex items-center gap-2 px-1 text-xs font-medium uppercase tracking-wider text-muted-foreground">
        <Package className="h-3 w-3" />
        <span className="flex-1">{t("title")}</span>
        {loading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] normal-case tracking-normal text-primary hover:bg-muted"
        >
          <Plus className="h-3 w-3" />
          {t("createOrder")}
        </button>
      </div>

      <div className="mt-2 space-y-2">
        {orders.length === 0 ? (
          <p className="px-1 text-xs text-muted-foreground">{t("empty")}</p>
        ) : (
          orders.map((o) => (
            <div key={o.id} className="rounded-lg bg-muted px-3 py-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-medium text-foreground">{o.reference}</span>
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-[10px]",
                    STAGE_TONE[o.stage] ?? "bg-background text-foreground",
                  )}
                >
                  {t(`stages.${o.stage}`)}
                </span>
              </div>

              <ul className="mt-1.5 space-y-0.5 text-muted-foreground">
                {o.items.map((item, i) => (
                  <li key={i} className="flex justify-between gap-2">
                    <span className="truncate">
                      {item.title} × {item.quantity}
                    </span>
                    <span className="tabular-nums">{money(item.unitPricePaise * item.quantity, o.currency)}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-1 flex justify-between font-medium text-foreground">
                <span>{t("total")}</span>
                <span className="tabular-nums">{money(o.totalPaise, o.currency)}</span>
              </div>

              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px]">
                <dt className="text-muted-foreground">{t("payment")}</dt>
                <dd className="text-right text-foreground">
                  {o.paymentMode ? t(`paymentModes.${o.paymentMode}`) : "—"} ·{" "}
                  {o.paymentStatus ? t(`paymentStatuses.${o.paymentStatus}`) : "—"}
                </dd>
                <dt className="text-muted-foreground">{t("postbus")}</dt>
                <dd className="text-right text-foreground">
                  {t(`sync.${o.syncStatus ?? "not_synced"}`)}
                  {o.postbusOrderNumber ? ` · ${o.postbusOrderNumber}` : ""}
                </dd>
                {o.awb ? (
                  <>
                    <dt className="text-muted-foreground">{t("awb")}</dt>
                    <dd className="text-right font-mono text-foreground">{o.awb}</dd>
                  </>
                ) : null}
              </dl>

              <div className="mt-2 rounded-md bg-background/60 px-2 py-1.5">
                <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                  <MapPin className="h-3 w-3" />
                  <span className="flex-1">{t("address")}</span>
                  <span className="normal-case tracking-normal">
                    {t(`addressStatuses.${o.addressStatus ?? "missing"}`)}
                    {o.addressVersion ? ` · v${o.addressVersion}` : ""}
                  </span>
                </div>
                {o.address ? (
                  <p className="mt-1 whitespace-pre-line text-[11px] text-foreground">
                    {[
                      o.address.receiver_name,
                      [o.address.house, o.address.street].filter(Boolean).join(", "),
                      [o.address.city, o.address.state, o.address.pincode].filter(Boolean).join(", "),
                      o.address.mobile,
                    ]
                      .filter(Boolean)
                      .join("\n")}
                  </p>
                ) : (
                  <p className="mt-1 text-[11px] text-muted-foreground">{t("noAddress")}</p>
                )}
              </div>

              {o.holdReason ? (
                <p className="mt-1.5 text-[11px] text-amber-500">
                  {t.has(`holds.${o.holdReason}`) ? t(`holds.${o.holdReason}`) : o.holdReason}
                </p>
              ) : null}

              <div className="mt-2 flex flex-wrap gap-1">
                {o.can.requestAddress ? (
                  <ActionButton busy={busy === `${o.id}:request_address`} icon={Send} onClick={() => action(o, "request_address")}>
                    {t("actions.requestAddress")}
                  </ActionButton>
                ) : null}
                {o.can.editAddress ? (
                  <ActionButton busy={false} icon={Pencil} onClick={() => setEditing(o)}>
                    {t("actions.editAddress")}
                  </ActionButton>
                ) : null}
                {o.can.requestConfirmation ? (
                  <ActionButton busy={busy === `${o.id}:request_confirmation`} icon={Send} onClick={() => action(o, "request_confirmation")}>
                    {t("actions.requestConfirmation")}
                  </ActionButton>
                ) : null}
                {o.can.resendConfirmation ? (
                  <ActionButton busy={busy === `${o.id}:resend_confirmation`} icon={RefreshCw} onClick={() => action(o, "resend_confirmation")}>
                    {t("actions.resendConfirmation")}
                  </ActionButton>
                ) : null}
                {o.can.sync ? (
                  <ActionButton busy={busy === `${o.id}:sync`} icon={Upload} onClick={() => postbus(o, "sync")}>
                    {t("actions.sync")}
                  </ActionButton>
                ) : null}
                {o.can.retrySync ? (
                  <ActionButton busy={busy === `${o.id}:retrySync`} icon={RefreshCw} onClick={() => postbus(o, "sync", "retrySync")}>
                    {t("actions.retrySync")}
                  </ActionButton>
                ) : null}
                {o.can.book ? (
                  <ActionButton busy={false} icon={Truck} onClick={() => setBooking(o)}>
                    {t("actions.book")}
                  </ActionButton>
                ) : null}
                {o.can.viewTracking ? (
                  <ActionButton
                    busy={busy === `${o.id}:refresh`}
                    icon={ExternalLink}
                    onClick={() => {
                      if (o.trackingUrl) window.open(o.trackingUrl, "_blank", "noopener,noreferrer");
                      void postbus(o, "refresh");
                    }}
                  >
                    {t("actions.viewTracking")}
                  </ActionButton>
                ) : null}
              </div>
              {!o.can.sync && !o.can.retrySync && o.syncBlockers.length && o.syncStatus === "not_synced" ? (
                <p className="mt-1.5 text-[10px] text-muted-foreground">
                  {t("syncWaiting", {
                    reason: t.has(`errors.${o.syncBlockers[0]}`) ? t(`errors.${o.syncBlockers[0]}`) : o.syncBlockers[0],
                  })}
                </p>
              ) : null}
            </div>
          ))
        )}
      </div>

      <CreateOrderDialog
        open={creating}
        onOpenChange={setCreating}
        onSubmit={async (body) => {
          const { ok, data } = await postJson("/api/commerce/orders", { conversationId, ...body });
          if (ok) {
            const unresolved = Array.isArray(data.unresolved) ? data.unresolved.length : 0;
            toast.success(unresolved ? t("createdPartial", { count: unresolved }) : t("created"));
            setCreating(false);
            void load();
          } else {
            toast.error(reason(data));
          }
        }}
      />
      <EditAddressDialog
        order={editing}
        onOpenChange={(open) => !open && setEditing(null)}
        onSubmit={async (address) => {
          if (!editing) return;
          const { ok, data } = await postJson(`/api/commerce/orders/${editing.id}/actions`, {
            action: "edit_address",
            address,
          });
          if (ok) {
            const outcome = typeof data.outcome === "string" ? data.outcome : "valid";
            toast.success(t(`addressSaved.${outcome}`));
            setEditing(null);
            void load();
          } else {
            toast.error(reason(data));
          }
        }}
      />
      <BookDialog
        order={booking}
        onOpenChange={(open) => !open && setBooking(null)}
        onSubmit={async (pkg) => {
          if (!booking) return;
          const { ok, data } = await postJson(`/api/commerce/orders/${booking.id}/postbus`, {
            action: "book",
            package: pkg,
          });
          if (ok) {
            toast.success(t("done.book"));
            setBooking(null);
          } else {
            toast.error(reason(data));
          }
          void load();
        }}
      />
    </div>
  );
}

function ActionButton({
  busy,
  icon: Icon,
  onClick,
  children,
}: {
  busy: boolean;
  icon: typeof Send;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-6 gap-1 px-1.5 text-[10px]"
      disabled={busy}
      onClick={onClick}
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Icon className="h-3 w-3" />}
      {children}
    </Button>
  );
}

interface ItemRow {
  product: string;
  variant: string;
  quantity: string;
}

function CreateOrderDialog({
  open,
  onOpenChange,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (body: { items: Array<{ product: string; variant: string | null; quantity: number }>; paymentMode: string }) => Promise<void>;
}) {
  const t = useTranslations("Inbox.orders");
  const [rows, setRows] = useState<ItemRow[]>([{ product: "", variant: "", quantity: "1" }]);
  const [paymentMode, setPaymentMode] = useState("cod");
  const [saving, setSaving] = useState(false);

  const valid = rows.some((r) => r.product.trim() && Number(r.quantity) >= 1);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-popover sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("createOrder")}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">{t("createHint")}</p>
        <div className="space-y-2">
          {rows.map((row, i) => (
            <div key={i} className="grid grid-cols-[1fr_6rem_3.5rem_auto] items-end gap-1.5">
              <div className="space-y-1">
                {i === 0 ? <Label className="text-xs">{t("product")}</Label> : null}
                <Input
                  value={row.product}
                  placeholder={t("productPlaceholder")}
                  onChange={(e) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, product: e.target.value } : r)))}
                />
              </div>
              <div className="space-y-1">
                {i === 0 ? <Label className="text-xs">{t("variant")}</Label> : null}
                <Input
                  value={row.variant}
                  onChange={(e) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, variant: e.target.value } : r)))}
                />
              </div>
              <div className="space-y-1">
                {i === 0 ? <Label className="text-xs">{t("quantity")}</Label> : null}
                <Input
                  type="number"
                  min={1}
                  max={99}
                  value={row.quantity}
                  onChange={(e) => setRows((prev) => prev.map((r, j) => (j === i ? { ...r, quantity: e.target.value } : r)))}
                />
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("removeItem")}
                disabled={rows.length === 1}
                onClick={() => setRows((prev) => prev.filter((_, j) => j !== i))}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={rows.length >= 20}
            onClick={() => setRows((prev) => [...prev, { product: "", variant: "", quantity: "1" }])}
          >
            <Plus className="h-3 w-3" /> {t("addItem")}
          </Button>
        </div>
        <div className="space-y-1">
          <Label htmlFor="order-payment-mode" className="text-xs">
            {t("payment")}
          </Label>
          <select
            id="order-payment-mode"
            className="h-9 w-full rounded-md border bg-background px-2 text-sm"
            value={paymentMode}
            onChange={(e) => setPaymentMode(e.target.value)}
          >
            {(["cod", "prepaid", "partial"] as const).map((m) => (
              <option key={m} value={m}>
                {t(`paymentModes.${m}`)}
              </option>
            ))}
          </select>
        </div>
        <DialogFooter>
          <Button
            type="button"
            disabled={!valid || saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSubmit({
                  paymentMode,
                  items: rows
                    .filter((r) => r.product.trim())
                    .map((r) => ({ product: r.product.trim(), variant: r.variant.trim() || null, quantity: Number(r.quantity) || 1 })),
                });
                setRows([{ product: "", variant: "", quantity: "1" }]);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {t("createOrder")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditAddressDialog({
  order,
  onOpenChange,
  onSubmit,
}: {
  order: OrderCardView | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (address: Partial<OrderAddress>) => Promise<void>;
}) {
  const t = useTranslations("Inbox.orders");
  const [draft, setDraft] = useState<Partial<OrderAddress>>({});
  const [saving, setSaving] = useState(false);
  const [forId, setForId] = useState<string | null>(null);
  // Re-seed the form when a different order opens (render-time sync, no effect).
  if (order && order.id !== forId) {
    setForId(order.id);
    setDraft({ ...(order.address ?? {}) });
  }

  return (
    <Dialog open={Boolean(order)} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto bg-popover sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {t("actions.editAddress")} · {order?.reference}
          </DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">{t("editHint")}</p>
        <div className="grid grid-cols-2 gap-2">
          {ADDRESS_INPUTS.map((field) => (
            <div key={field} className={cn("space-y-1", field === "house" || field === "street" ? "col-span-2" : "")}>
              <Label htmlFor={`addr-${field}`} className="text-xs">
                {t(`fields.${field}`)}
              </Label>
              <Input
                id={`addr-${field}`}
                value={draft[field] ?? ""}
                maxLength={120}
                onChange={(e) => setDraft((prev) => ({ ...prev, [field]: e.target.value }))}
              />
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSubmit(draft);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {t("saveAddress")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BookDialog({
  order,
  onOpenChange,
  onSubmit,
}: {
  order: OrderCardView | null;
  onOpenChange: (open: boolean) => void;
  onSubmit: (pkg: Record<string, number>) => Promise<void>;
}) {
  const t = useTranslations("Inbox.orders");
  const [pkg, setPkg] = useState({ weight_grams: "", length_cm: "", width_cm: "", height_cm: "" });
  const [saving, setSaving] = useState(false);

  return (
    <Dialog open={Boolean(order)} onOpenChange={onOpenChange}>
      <DialogContent className="bg-popover sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>
            {t("actions.book")} · {order?.reference}
          </DialogTitle>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">{t("bookHint")}</p>
        <div className="grid grid-cols-2 gap-2">
          {(Object.keys(pkg) as Array<keyof typeof pkg>).map((k) => (
            <div key={k} className="space-y-1">
              <Label htmlFor={`pkg-${k}`} className="text-xs">
                {t(`package.${k}`)}
              </Label>
              <Input
                id={`pkg-${k}`}
                type="number"
                min={1}
                value={pkg[k]}
                onChange={(e) => setPkg((prev) => ({ ...prev, [k]: e.target.value }))}
              />
            </div>
          ))}
        </div>
        <DialogFooter>
          <Button
            type="button"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                const body: Record<string, number> = {};
                for (const [k, v] of Object.entries(pkg)) if (Number(v) > 0) body[k] = Number(v);
                await onSubmit(body);
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Truck className="h-4 w-4" />}
            {t("confirmBook")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
