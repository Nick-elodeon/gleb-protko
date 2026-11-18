import { z } from "zod";
import { json } from "@/lib/http";
import { enforceRate, RateLimited } from "@/lib/links/rate-limit";
import { loadFeatureFlags } from "@/lib/auth/flags";
import { recordHit, siteKey, verifyHitSignature } from "@/lib/ads/protect/hits";

export const dynamic = "force-dynamic";

/**
 * `POST /api/t/hit` (M4-2): the SERVER of the business site reports one landing visit. Public, but: the flag `ads.site_hits` (off), a
 * signature `x-gp-signature: t=<unix>,v1=<hmac-sha256(key, "t.body")>` with the site key of the business (`SITE_HIT_KEYS`, 5 min window),
 * and a rate limit per business. The visitor's IP / UA are stored only after the signed LIA (see hits.ts); nothing is set on the device.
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
  country: z.string().max(2).optional().nullable(),
  region: z.string().max(60).optional().nullable(),
});

export async function POST(req: Request) {
  if ((await loadFeatureFlags())["ads.site_hits"] !== true) return json({ error: "Журнал визитов выключен." }, 404);
  const raw = await req.text();
  if (raw.length > 8_000) return json({ error: "Слишком большой запрос." }, 413);
  let data: z.infer<typeof Body>;
  try { data = Body.parse(JSON.parse(raw)); } catch { return json({ error: "Неверный запрос." }, 400); }
  const key = siteKey(data.business);
  if (!key) return json({ error: "Ключ сайта не настроен." }, 503);
  if (!verifyHitSignature(key, req.headers.get("x-gp-signature"), raw)) return json({ error: "Подпись не подошла." }, 401);
  try { await enforceRate(`pub:hit:${data.business}`, { max: 600, windowMs: 60_000 }); } catch (e) { if (e instanceof RateLimited) return json({ error: e.message }, 429); throw e; }
  const at = data.ts ? new Date(data.ts) : new Date();
  // a timestamp far from now is a replay or a broken clock: the visit is stored at the server time
  const when = Math.abs(at.getTime() - Date.now()) > 10 * 60_000 ? new Date() : at;
  await recordHit({ business: data.business, url: data.url, at: when, ip: data.ip, ua: data.ua, referrer: data.referrer, consent: data.consent, engagedMs: data.engagedMs, geoCountry: data.country, geoRegion: data.region, source: "site" });
  return json({ ok: true }, 202);
}
