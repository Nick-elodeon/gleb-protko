import { and, eq, gte, lt, sql } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { stepUpSatisfied } from "@/lib/auth/totp";
import { db, schema } from "@/lib/db";
import { mutate, userActor, withTx } from "@/lib/mutate";
import { route, uuidParam } from "@/lib/http";
import { holdIncident, revealIp } from "@/lib/ads/protect/hits";

/**
 * M4 review: rows strictly of the alert's business and window (the click-id condition is bracketed), CSV formula cells neutralised.
 * «Пакет доказательств» for the Google Click Quality form (`11` §3.3 п.4, п.7): the owner only, with a fresh step-up, audited; the raw IPs
 * of the incident window, gclid, time, path, UA family. `?claim=1` marks an open claim: the hits are kept 180 days.
 */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (s.role !== "owner") throw new HttpError(403, "Пакет доказательств выгружает только владелец.");
  if (!(await stepUpSatisfied(s, { require2fa: true }))) throw new HttpError(403, "Подтвердите кодом в настройках безопасности и повторите.");
  const u = new URL(req.url);
  const id = uuidParam(u.searchParams.get("alert"), "Тревога");
  const [a] = await db().select().from(schema.adsAlerts).where(eq(schema.adsAlerts.id, id));
  if (!a || !a.business) throw new HttpError(404, "Тревога не найдена.");
  const H = schema.siteHits;
  const from = new Date(a.windowFrom.getTime() - 86_400_000), to = new Date(a.windowTo.getTime() + 86_400_000);
  const rows = await db().select().from(H).where(and(eq(H.business, a.business), gte(H.ts, from), lt(H.ts, to), sql`(${H.gclid} is not null or ${H.gbraid} is not null or ${H.wbraid} is not null or ${H.fbclid} is not null)`)).orderBy(H.ts);
  const hashes = [...new Set(rows.map((r) => r.ipHash).filter((x): x is string => !!x))];
  await holdIncident(a.business, a.id, hashes, from, to, u.searchParams.get("claim") === "1");
  await withTx((tx) => mutate(tx, { entityType: "ads_alert", entityId: a.id, actor: userActor(s.userId), changes: { evidenceExport: [null, rows.length] } }));
  // CSV: quoted, and a value a spreadsheet would run as a formula (`=…`, `+…`, `-…`, `@…`, tab, CR — utm_campaign comes from a visitor's URL) gets a leading «'»
  const esc = (v: unknown) => { const t = String(v ?? ""); return `"${(/^[=+\-@\t\r]/u.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
  const lines = [["time_utc", "ip", "path", "gclid", "fbclid", "utm_campaign", "ua_family", "referrer_domain"].join(",")];
  for (const r of rows) lines.push([r.ts.toISOString(), revealIp(r) ?? "", r.path, r.gclid ?? "", r.fbclid ?? "", r.utm?.utm_campaign ?? "", r.uaFamily ?? "", r.referrerDomain ?? ""].map(esc).join(","));
  return new Response(lines.join("\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="evidence-${a.id.slice(0, 8)}.csv"`, "cache-control": "no-store" } });
});
