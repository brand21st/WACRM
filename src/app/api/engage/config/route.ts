import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { encrypt } from "@/lib/whatsapp/encryption";
import { isDeliverableUrl } from "@/lib/webhooks/ssrf";

export async function GET() {
  try {
    const ctx = await requireRole("viewer");
    const { data } = await ctx.supabase
      .from("engage_connections")
      .select("webhook_url, updated_at")
      .eq("account_id", ctx.accountId)
      .maybeSingle();
    if (!data) {
      return NextResponse.json({ connected: false, status: "not_connected" });
    }
    return NextResponse.json({
      connected: true,
      status: "connected",
      accountLabel: data.webhook_url as string,
      detailLabel: "Talent registration webhook",
      lastSyncedAt: data.updated_at as string,
    });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    const ctx = await requireRole("admin");
    const body = (await request.json()) as { webhookUrl?: string; webhookSecret?: string };
    const webhookUrl = body.webhookUrl?.trim() ?? "";
    const webhookSecret = body.webhookSecret?.trim() ?? "";
    if (!webhookUrl.startsWith("https://") || !(await isDeliverableUrl(webhookUrl))) {
      return NextResponse.json({ error: "Use a public https webhook URL." }, { status: 400 });
    }
    if (webhookSecret.length < 16) {
      return NextResponse.json({ error: "The shared secret must be at least 16 characters." }, { status: 400 });
    }
    const { error } = await ctx.supabase.from("engage_connections").upsert({
      account_id: ctx.accountId,
      webhook_url: webhookUrl.replace(/\/$/, ""),
      webhook_secret_encrypted: encrypt(webhookSecret),
      updated_at: new Date().toISOString(),
    });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
    return NextResponse.json({ connected: true, status: "connected", accountLabel: webhookUrl });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function DELETE() {
  try {
    const ctx = await requireRole("admin");
    await ctx.supabase.from("engage_connections").delete().eq("account_id", ctx.accountId);
    return NextResponse.json({ connected: false, status: "not_connected" });
  } catch (error) {
    return toErrorResponse(error);
  }
}
