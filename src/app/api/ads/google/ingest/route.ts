import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { clientIp, hitRate } from "@/lib/links/rate-limit";
import { preAuthAllow, readBodyLimited } from "@/lib/ads/protect/hits";
import { IngestPayload, MAX_BODY_BYTES, SKEW_SECONDS } from "@/lib/ads/google-script/payload";
import { verifyIngest } from "@/lib/ads/google-script/signature";
import { IngestRefused, ingestPayload } from "@/lib/ads/google-script/ingest";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * `POST /api/ads/google/ingest`: the Google Ads Script of the advertiser's cabinet sends daily stats (no OAuth, no token).
 * Headers: `X-GP-Timestamp` (unix seconds, ±10 min) and `X-GP-Signature: sha256=<hex HMAC-SHA256(GOOGLE_SCRIPT_INGEST_KEY, "<ts>.<raw body>")>`.
 * Order, cheapest first, so that an unsigned flood never reaches Postgres: disabled (404) → in-memory limit per caller (429) → size (413, the body is
 * never read whole before the check) → signature, constant time (401) → replay of the same signature (409, in Postgres: across processes) →
 * DB rate limit (429) → versioned zod schema (400/422) → idempotent write. Unknown fields are ignored. The body and the key are never logged.
 */
const NO_STORE = { "cache-control": "no-store" };
const fail = (status: number, error: string, headers: Record<string, string> = {}) => NextResponse.json({ error }, { status, headers: { ...NO_STORE, ...headers } });

export async function POST(req: Request) {
  const key = env().GOOGLE_SCRIPT_INGEST_KEY?.trim();
  if (!key || key.length < 16) return fail(404, "Not found");
  if (!preAuthAllow(`gscript:${clientIp(req)}`)) return fail(429, "Слишком много запросов.");
  const len = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(len) && len > MAX_BODY_BYTES) return fail(413, "Слишком большой запрос: отправляйте меньше дней за раз.");
  const raw = await readBodyLimited(req, MAX_BODY_BYTES);
  if (raw == null) return fail(413, "Слишком большой запрос: отправляйте меньше дней за раз.");
  const chk = verifyIngest(key, { signature: req.headers.get("x-gp-signature"), timestamp: req.headers.get("x-gp-timestamp"), body: raw });
  if (!chk.ok) return fail(401, chk.reason === "expired" ? `Время запроса отличается больше чем на ${SKEW_SECONDS / 60} минут: проверьте часы скрипта.` : "Подпись не подошла.");
  try {
    const replay = await hitRate(`gscript:sig:${chk.sig}`, { max: 1, windowMs: (SKEW_SECONDS * 2 + 60) * 1000 });
    if (!replay.ok) return fail(409, "Повтор запроса.");
    const rate = await hitRate("gscript:ingest", { max: 300, windowMs: 10 * 60_000 });
    if (!rate.ok) return fail(429, "Слишком много запросов.", { "retry-after": String(rate.retryAfterSec) });
    let data;
    try { data = IngestPayload.parse(JSON.parse(raw)); } catch { return fail(400, "Неверный формат данных (ожидается версия v:1)."); }
    return NextResponse.json({ ok: true, ...(await ingestPayload(data, { bytes: Buffer.byteLength(raw) })) }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof IngestRefused) return fail(e.status, e.message);
    console.error("[google-script] ingest failed", e instanceof Error ? e.name : "error");
    return fail(500, "Не удалось сохранить данные.");
  }
}
