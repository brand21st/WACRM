import { createHmac } from "node:crypto";

export interface TalentRegistrationInput {
  providerEventId: string;
  campaignCode: string;
  participantName: string;
  whatsappNumber: string;
  challengeCodes: string[];
  consentAt: string;
}

/** Same canonical string Engage OS verifies. */
export function canonicalTalentRegistration(input: TalentRegistrationInput): string {
  return JSON.stringify({
    provider_event_id: input.providerEventId,
    campaign_code: input.campaignCode,
    participant_name: input.participantName,
    whatsapp_number: input.whatsappNumber,
    challenge_codes: input.challengeCodes,
    consent: true,
    consent_at: input.consentAt,
    source: "whatsapp_flow",
  });
}

export function engageSignature(secret: string, body: string, unixSeconds: number): string {
  const v1 = createHmac("sha256", secret).update(`${unixSeconds}.${body}`, "utf8").digest("hex");
  return `t=${unixSeconds},v1=${v1}`;
}

export function interpolateFlow(template: string, vars: Record<string, unknown>, phone: string): string {
  return template
    .replace(/\{\{contact\.phone\}\}/g, phone)
    .replace(/\{\{vars\.([a-zA-Z0-9_]+)\}\}/g, (_, key: string) => {
      const value = vars[key];
      return value === undefined || value === null ? "" : String(value);
    });
}

export interface HttpFetchResult {
  ok: boolean;
  status: number;
  json: unknown;
}

export async function executeHttpFetch(args: {
  url: string;
  method: "GET" | "POST";
  body?: string;
  secret?: string;
  fetchImpl?: typeof fetch;
}): Promise<HttpFetchResult> {
  const fetchImpl = args.fetchImpl ?? fetch;
  const unix = Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (args.secret && args.body) headers["engage-signature"] = engageSignature(args.secret, args.body, unix);
  const run = () =>
    fetchImpl(args.url, {
      method: args.method,
      headers,
      body: args.method === "POST" ? args.body : undefined,
      signal: AbortSignal.timeout(12_000),
    });
  let res = await run();
  if (res.status >= 500) res = await run();
  const json = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, json };
}
