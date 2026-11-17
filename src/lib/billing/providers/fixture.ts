/**
 * A FIXTURE provider for tests and local rehearsal: no network, no real provider. The secret is passed by the caller (tests), it is
 * never read from the environment or stored. Signature: hex HMAC-SHA256 of the raw body in the header `x-fixture-signature`.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { PaymentLinkProvider, WebhookEvent } from "../paylink";

export function signFixture(secret: string, rawBody: string): string {
  return createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
}

export function createFixtureProvider(secret: string, key = "fixture"): PaymentLinkProvider {
  let n = 0;
  return {
    key, label: "Тестовый провайдер",
    async createLink(i) {
      n += 1;
      const externalId = `fx_${i.invoiceId.slice(0, 8)}_${n}`;
      return { externalId, url: `https://pay.fixture.invalid/${externalId}` };
    },
    parseWebhook(raw, headers): WebhookEvent | null {
      const sig = headers.get("x-fixture-signature") ?? "";
      const want = signFixture(secret, raw);
      const a = Buffer.from(sig, "utf8"), b = Buffer.from(want, "utf8");
      if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
      try {
        const j = JSON.parse(raw) as { id?: string; type?: string; linkId?: string; amountCents?: number; paidAt?: string; method?: string };
        if (typeof j.id !== "string" || typeof j.linkId !== "string") return null;
        const type = j.type === "payment.succeeded" || j.type === "payment.failed" || j.type === "link.expired" ? j.type : "other";
        return {
          eventId: j.id, type, externalId: j.linkId, amountCents: typeof j.amountCents === "number" ? j.amountCents : undefined,
          paidAt: j.paidAt ? new Date(j.paidAt) : undefined, method: j.method === "card" || j.method === "transfer" ? j.method : undefined,
        };
      } catch { return null; }
    },
  };
}
