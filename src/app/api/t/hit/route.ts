import { z } from "zod";
import { json } from "@/lib/http";
import { clientIp, enforceRate, RateLimited } from "@/lib/links/rate-limit";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { anySiteKey, firstSeenSignature, HIT_BODY_MAX, preAuthAllow, readBodyLimited, recordHit, siteKey, verifyHitSignature } from "@/lib/ads/protect/hits";

export const dynamic = "force-dynamic";

/**
 * `POST /api/t/hit` (M4-2): the SERVER of the business site reports one landing visit. Public, but: the flag `ads.site_hits` (off), a
 * signature `x-gp-signature: t=<unix>,v1=<hmac-sha256(key, "t.body")>` with the site key of the business (`SITE_HIT_KEYS`, 5 min window),
 * and a rate limit per business. The visitor's IP / UA are stored only after the signed LIA (see hits.ts); nothing is set on the device.
 *
 * M4 review — order of the checks, cheapest first, so that an unsigned flood never reaches the database:
 *   1. per-caller in-memory limit (no DB) → 429;   2. `content-length` / streamed body ≤ 8 KB → 413 (the body is never read whole first);
 *   3. JSON + strict schema → 400;   4. signature with the key of the named business, constant time; an unknown / unconfigured business
 *   answers the same 401 as a bad signature (no enumeration of sites) — 503 only when no site key is configured at all;
 *   5. replay: the same signature is accepted once (in-memory, 5-minute window);   6. only then the flag and the DB rate limit.
 * No CORS headers: a browser on another origin cannot read the answer, and without the site key it cannot sign.
 */
const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  url: z.string().min(1).max(2000),
  ts: z.string().datetime().optional(),
  ip: z.string().max(64).optional().nullable(),
  ua: z.string().max(400).optional().nullable(),
  referrer: z.string().max(500).optional().nullable(),
  consent: z.boolean().optional(),
  engagedMs: z.number().int().min(0).max(3_600_000).optional().nullable(),
  country: z.string().regex(/^[A-Za-z]{2}$/u).optional().nullable(),
  region: z.string().max(60).optional().nullable(),
}).strict();

const NO_STORE = { "cache-control": "no-store" };

export async function POST(req: Request) {
  if (!preAuthAllow(clientIp(req))) return json({ error: "Слишком много запросов." }, 429);
  if (!anySiteKey()) return json({ error: "Журнал визитов не настроен." }, 503);
  const len = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(len) && len > HIT_BODY_MAX) return json({ error: "Слишком большой запрос." }, 413);
  const raw = await readBodyLimited(req, HIT_BODY_MAX);
  if (raw == null) return json({ error: "Слишком большой запрос." }, 413);
  let data: z.infer<typeof Body>;
  try { data = Body.parse(JSON.parse(raw)); } catch { return json({ error: "Неверный запрос." }, 400); }
  const key = siteKey(data.business);
  const header = req.headers.get("x-gp-signature");
  if (!key || !verifyHitSignature(key, header, raw)) return json({ error: "Подпись не подошла." }, 401);
  if (!firstSeenSignature(header!)) return json({ error: "Повтор запроса." }, 409);
  if ((await loadFeatureFlags())["ads.site_hits"] !== true) return json({ error: "Журнал визитов выключен." }, 404);
  try { await enforceRate(`pub:hit:${data.business}`, { max: 600, windowMs: 60_000 }); } catch (e) { if (e instanceof RateLimited) return json({ error: e.message }, 429); throw e; }
  const at = data.ts ? new Date(data.ts) : new Date();
  // a timestamp far from now is a replay or a broken clock: the visit is stored at the server time
  const when = Math.abs(at.getTime() - Date.now()) > 10 * 60_000 ? new Date() : at;
  await recordHit({ business: data.business, url: data.url, at: when, ip: data.ip, ua: data.ua, referrer: data.referrer, consent: data.consent, engagedMs: data.engagedMs, geoCountry: data.country, geoRegion: data.region, source: "site" });
  return new Response(JSON.stringify({ ok: true }), { status: 202, headers: { "content-type": "application/json", ...NO_STORE } });
}
