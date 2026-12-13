import { describe, expect, it } from "vitest";
import {
  canonicalTalentRegistration,
  engageSignature,
  executeHttpFetch,
  interpolateFlow,
} from "./http-fetch";

describe("flow http_fetch", () => {
  it("interpolates vars and the trusted contact phone, never a typed number", () => {
    const text = interpolateFlow(
      '{"name":"{{vars.name}}","phone":"{{contact.phone}}","codes":"{{vars.challenge_codes}}"}',
      { name: "Asha", challenge_codes: "DANCE,SING" },
      "918891245100",
    );
    expect(text).toContain("Asha");
    expect(text).toContain("918891245100");
    expect(text).not.toMatch(/ask.*phone/i);
  });

  it("signs the canonical registration body and retries a 500 once", async () => {
    const body = canonicalTalentRegistration({
      providerEventId: "run_1:msg_1",
      campaignCode: "BF2027",
      participantName: "Asha",
      whatsappNumber: "918891245100",
      challengeCodes: ["DANCE"],
      consentAt: "2026-12-18T10:00:00.000Z",
    });
    let calls = 0;
    const fetchImpl = (async (_url: string, init?: RequestInit) => {
      calls += 1;
      const header = new Headers(init?.headers).get("engage-signature") ?? "";
      const t = Number(/t=(\d+)/.exec(header)?.[1]);
      expect(header).toBe(engageSignature("topsecret-value-1", String(init?.body), t));
      if (calls === 1) return new Response("no", { status: 500 });
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;
    const result = await executeHttpFetch({
      url: "https://engage.example/api/v1/integrations/vachat/registrations",
      method: "POST",
      body,
      secret: "topsecret-value-1",
      fetchImpl,
    });
    expect(calls).toBe(2);
    expect(result.ok).toBe(true);
  });
});
