import { NextResponse } from "next/server";
import { handlePaymentWebhook } from "@/lib/billing/paylink";
import { hitRate, ipHash } from "@/lib/links";

export const dynamic = "force-dynamic";
const MAX_BODY = 64 * 1024;

/**
 * Payment provider webhook. No session (the signature is the credential, checked by the provider adapter over the raw body).
 * No provider connected → 404. Bad signature → 401. Repeat of an event id → 200 `duplicate`. The body is capped at 64 KB.
 */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const rate = await hitRate(`hook:pay:${ipHash(req)}`, { max: 300, windowMs: 10 * 60_000 });
  if (!rate.ok) return NextResponse.json({ ok: false, error: "Слишком много запросов." }, { status: 429, headers: { "Retry-After": String(rate.retryAfterSec) } });
  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ ok: false, error: "Слишком большое тело запроса." }, { status: 413 });
  const r = await handlePaymentWebhook(provider.slice(0, 40), raw, req.headers);
  return NextResponse.json(r.body, { status: r.status });
}
