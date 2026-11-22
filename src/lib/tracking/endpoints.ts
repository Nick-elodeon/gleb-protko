/**
 * Public tracking endpoints (M6-1): `POST /api/t/intent` (clicks on WhatsApp / Telegram / tel: / Altegio, a landing with a source) and
 * `POST /api/t/lead` (a site form). Protection (`13` P1-19): flag + active site + exact origin (CORS), rate limits by ip and by site key,
 * a honeypot field, a minimum fill time, Cloudflare Turnstile when configured. A request never sets a cookie: the tag does that in the
 * browser after consent. Logs never carry personal data (only counts and the site id).
 */
import { createHash } from "node:crypto";
import { and, desc, eq, gte, lte, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { TouchKind, TrackingSite } from "../db/schema/tracking";
import { env } from "../env";
import { hitRate, clientIp, ipHash } from "../links/rate-limit";
import { jsonCall } from "../integrations/http";
import { normalizePhone } from "../crm/service";
import { grantConsent } from "../consent/service";
import { createTask } from "../crm/tasks";
import { newLeadStage, stageColumns } from "../crm/pipelines";
import { withTx, type Actor } from "../mutate";
import { captureFrom, clean, hasSource, type CapturedSource } from "./capture";
import { grantAdMatchingFromForm, mayStoreVisitor, normalizeSnapshot } from "./consent";
import { readBodyLimited } from "./body";
import { newRefCode } from "./refcode";
import { corsHeaders, originAllowedAnywhere, siteForRequest, TrackingRefused } from "./site";
import { recordTouch, validVisitor } from "./touch";
import { DEDUPE_DAYS, resolveLead } from "./resolve";

export const MAX_BODY = 16 * 1024;
export const HONEYPOT = "website";
export const MIN_FILL_MS = 2500;
export const RATES = {
  intentIp: { max: 60, windowMs: 10 * 60_000 }, intentSite: { max: 3000, windowMs: 60 * 60_000 },
  leadIp: { max: 5, windowMs: 10 * 60_000 }, leadSite: { max: 60, windowMs: 60 * 60_000 },
  /** M6 review: one phone / e-mail at most 3 site leads a day (spam with someone else's number cannot flood the CRM). */
  leadWho: { max: 3, windowMs: 24 * 60 * 60_000 },
};
/** Pixel / form event id: a UUID-like token only (it becomes `touchpoints.event_id`, `lead_event_id`, the CAPI `event_id`). */
export const validEventId = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f-]{16,40}$/i.test(v) ? v.toLowerCase() : null);
const ACTOR: Actor = { kind: "integration" };
const INTENT_KINDS: Record<string, TouchKind> = { wa_click: "wa_click", tel_click: "phone_click", phone_click: "phone_click", booking_click: "booking_click", tg_click: "tg_click", page: "web" };

type Json = Record<string, unknown>;
const respond = (status: number, body: Json, origin: string | null, allowed: boolean) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...corsHeaders(origin, allowed) } });

async function readJson(req: Request): Promise<Json | null> {
  const text = await readBodyLimited(req, MAX_BODY);
  if (text === null) return null;
  try { const j = JSON.parse(text); return j && typeof j === "object" && !Array.isArray(j) ? (j as Json) : null; } catch { return null; }
}

export async function preflight(req: Request): Promise<Response> {
  const origin = req.headers.get("origin");
  const ok = await originAllowedAnywhere(origin).catch(() => false);
  return new Response(null, { status: ok ? 204 : 403, headers: corsHeaders(origin, ok) });
}

/** Common front door: body, site, origin, limits. Returns the site or a ready response. */
async function door(req: Request, kind: "intent" | "lead"): Promise<{ site: TrackingSite; body: Json; origin: string } | Response> {
  const origin = req.headers.get("origin");
  const ipKey = ipHash(req);
  const r1 = await hitRate(`t:${kind}:ip:${ipKey}`, kind === "lead" ? RATES.leadIp : RATES.intentIp);
  if (!r1.ok) return new Response(JSON.stringify({ error: "too many requests" }), { status: 429, headers: { "content-type": "application/json", "retry-after": String(Math.max(r1.retryAfterSec, 1)), ...corsHeaders(origin, false) } });
  const body = await readJson(req);
  if (!body) return respond(400, { error: "bad request" }, origin, false);
  let site: TrackingSite;
  try { site = await siteForRequest(body.k, origin); } catch (e) {
    if (e instanceof TrackingRefused) return respond(e.httpStatus, { error: e.message }, origin, false);
    throw e;
  }
  const r2 = await hitRate(`t:${kind}:site:${site.id}`, kind === "lead" ? RATES.leadSite : RATES.intentSite);
  if (!r2.ok) return new Response(JSON.stringify({ error: "too many requests" }), { status: 429, headers: { "content-type": "application/json", "retry-after": String(Math.max(r2.retryAfterSec, 1)), ...corsHeaders(origin, true) } });
  return { site, body, origin: origin! };
}

const sourceOf = (o: unknown, site: TrackingSite, landing?: unknown, referrer?: unknown): CapturedSource =>
  captureFrom((o && typeof o === "object" ? o : {}) as Json, { landing, referrer, ownHost: site.domain });

// ------------------------------------------------------------------ intent

export async function handleIntent(req: Request): Promise<Response> {
  const d = await door(req, "intent");
  if (d instanceof Response) return d;
  const { site, body, origin } = d;
  const kind = INTENT_KINDS[String(body.kind ?? "")];
  if (!kind) return respond(400, { error: "unknown kind" }, origin, true);
  const consent = normalizeSnapshot(body.consent);
  const source = sourceOf(body.q, site, body.path, body.ref);
  if (kind === "web" && !hasSource(source)) return respond(200, { ok: true, stored: false }, origin, true); // a bare visit is not a touch
  const refCode = kind === "wa_click" || kind === "tg_click" ? newRefCode() : null;
  const eventId = validEventId(body.eid) ?? crypto.randomUUID();
  const t = await recordTouch(db(), {
    business: site.business, kind, source, consent, siteId: site.id, visitorId: validVisitor(body.vid),
    ip: clientIp(req), ua: req.headers.get("user-agent"), refCode, eventId,
  });
  return respond(200, { ok: true, event_id: t.eventId, ...(refCode ? { ref: refCode } : {}) }, origin, true);
}

// ------------------------------------------------------------------ lead

const LANGS = new Set(["lv", "ru", "en"]);
async function turnstileOk(token: unknown, ip: string): Promise<boolean> {
  const secret = env().TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (typeof token !== "string" || token.length < 10) return false;
  const form = new URLSearchParams({ secret, response: token, remoteip: ip });
  try {
    const r = await jsonCall<{ success?: boolean }>({ method: "POST", url: "https://challenges.cloudflare.com/turnstile/v0/siteverify", form, secrets: [secret], timeoutMs: 8000 });
    return r.success === true;
  } catch { return false; }
}

export type LeadOutcome = { contactId: string; dealId: string; leadId: string; eventId: string; duplicate: boolean };

export async function handleLead(req: Request): Promise<Response> {
  const d = await door(req, "lead");
  if (d instanceof Response) return d;
  const { site, body, origin } = d;
  // a filled honeypot looks like success to the bot and stores nothing
  if (typeof body[HONEYPOT] === "string" && (body[HONEYPOT] as string).trim() !== "") return respond(200, { ok: true }, origin, true);
  const fill = Number(body.t_ms);
  if (!Number.isFinite(fill) || fill < MIN_FILL_MS) return respond(422, { error: "Пожалуйста, проверьте форму и отправьте ещё раз." }, origin, true);
  if (!(await turnstileOk(body.turnstile, clientIp(req)))) return respond(422, { error: "Подтвердите, что вы не робот, и отправьте ещё раз." }, origin, true);
  if (body.consent_processing !== true) return respond(422, { error: "Нужно согласие на обработку данных." }, origin, true);
  const name = clean(body.name, 120);
  const phone = normalizePhone(clean(body.phone, 40));
  const emailRaw = clean(body.email, 120)?.toLowerCase() ?? null;
  const email = emailRaw && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailRaw) ? emailRaw : null;
  if (!name || name.length < 2) return respond(422, { error: "Укажите имя." }, origin, true);
  if (!phone && !email) return respond(422, { error: "Укажите телефон или e-mail." }, origin, true);
  const langRaw = typeof body.lang === "string" ? body.lang.slice(0, 2).toLowerCase() : "";
  const lang = LANGS.has(langRaw) ? langRaw : "lv";
  // one phone / e-mail: at most `leadWho` leads a day; above it the bot sees success and nothing is stored (like the honeypot)
  const who = createHash("sha256").update(`tlead:${phone ?? ""}|${email ?? ""}`).digest("hex").slice(0, 32);
  const rw = await hitRate(`t:lead:who:${who}`, RATES.leadWho);
  if (!rw.ok) { console.log(`[t/lead] site=${site.id} limited=who`); return respond(200, { ok: true }, origin, true); }
  const out = await acceptLead({
    site, name, phone, email, lang: lang as "lv" | "ru" | "en", note: clean(body.note, 500), adMatching: body.ad_matching === true,
    consent: body.consent, current: body.q, firstTouch: body.ft, lastTouch: body.lt, path: body.path, referrer: body.ref,
    visitorId: validVisitor(body.vid), eventId: validEventId(body.eid), ip: clientIp(req), ua: req.headers.get("user-agent"), ipHash: ipHash(req),
  });
  console.log(`[t/lead] site=${site.id} dup=${out.duplicate}`);
  return respond(200, { ok: true, event_id: out.eventId }, origin, true);
}

export type AcceptLeadInput = {
  site: TrackingSite; name: string; phone: string | null; email: string | null; lang: "lv" | "ru" | "en"; note: string | null; adMatching: boolean;
  consent: unknown; current: unknown; firstTouch: unknown; lastTouch: unknown; path: unknown; referrer: unknown;
  visitorId: string | null; eventId: string | null; ip: string | null; ua: string | null; ipHash: string;
};

/** Contact + consents + touches + deal + task + lead attribution, one transaction. Then the `lead` conversion (held, anti-spam). */
export async function acceptLead(i: AcceptLeadInput, now = new Date()): Promise<LeadOutcome> {
  const business: Business = i.site.business;
  const consent = normalizeSnapshot(i.consent, now);
  const res = await withTx(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tlead:${i.phone ?? i.email}`}))`);
    const c = schema.contacts;
    const [found] = await tx.select().from(c).where(or(i.phone ? eq(c.phone, i.phone) : undefined, i.email ? eq(c.email, i.email) : undefined)).limit(1);
    let contact = found;
    if (!contact) {
      [contact] = await tx.insert(c).values({ name: i.name, phone: i.phone, email: i.email, language: i.lang, businesses: [business], source: "web" }).returning();
      await tx.insert(schema.activities).values({ contactId: contact.id, kind: "contact", text: "Новый контакт: заявка с сайта", business, actor: "system" });
    } else if (!contact.businesses.includes(business)) {
      await tx.update(c).set({ businesses: [...contact.businesses, business] }).where(eq(c.id, contact.id));
    }
    await grantConsent(tx, contact.id, { purpose: "data_processing", channel: "web", source: "form", textVersion: `site_form:${i.site.domain}:v1`, evidence: { ipHash: i.ipHash, siteId: i.site.id }, actor: ACTOR });
    // an unverified public form never overrides the person's explicit withdrawal of `ad_matching` (`grantAdMatchingFromForm`)
    if (i.adMatching) await grantAdMatchingFromForm(tx, contact.id, { ipHash: i.ipHash, siteId: i.site.id, lang: i.lang }, ACTOR);
    // touches: first / last (stored by the tag after consent) and the current page (in memory without consent)
    const seen = new Set<string>();
    const touchIds: string[] = [];
    for (const [raw, at] of [[i.firstTouch, null], [i.lastTouch, null], [i.current, now]] as const) {
      if (!raw || typeof raw !== "object") continue;
      const src = captureFrom(raw as Record<string, unknown>, { landing: (raw as Record<string, unknown>).path ?? i.path, referrer: (raw as Record<string, unknown>).ref ?? i.referrer, ownHost: i.site.domain });
      if (!hasSource(src)) continue;
      const key = JSON.stringify([src.platform, src.utmCampaign, src.campaignId, src.clickIds, src.landingPath]);
      if (seen.has(key)) continue;
      seen.add(key);
      const tsRaw = Number((raw as Record<string, unknown>).ts);
      const occurredAt = at ?? (Number.isFinite(tsRaw) && tsRaw > now.getTime() - 400 * 86_400_000 && tsRaw <= now.getTime() ? new Date(tsRaw) : now);
      const t = await recordTouch(tx, {
        business, kind: "form", source: src, consent, siteId: i.site.id, visitorId: i.visitorId, contactId: contact.id, occurredAt,
        ip: i.ip, ua: i.ua, keepClickIds: i.adMatching, eventId: i.eventId,
      });
      touchIds.push(t.id);
    }
    // M6 review: a repeat inside 30 days (same person, same business) is the same lead — no second deal and no second urgent task,
    // so a script repeating a phone cannot fill the CRM; the repeat is an activity on the existing deal.
    const LA = schema.leadAttribution;
    const [recent] = await tx.select().from(LA).where(and(eq(LA.contactId, contact.id), eq(LA.business, business), eq(LA.spam, false),
      gte(LA.leadAt, new Date(now.getTime() - DEDUPE_DAYS * 86_400_000)), lte(LA.leadAt, now))).orderBy(desc(LA.leadAt)).limit(1);
    if (recent?.dealId) {
      const [d] = await tx.select({ id: schema.deals.id }).from(schema.deals).where(eq(schema.deals.id, recent.dealId));
      if (d) {
        await tx.insert(schema.activities).values({ contactId: contact.id, kind: "deal", ref: `deal:${d.id}`, text: [`Повторная заявка с сайта ${i.site.domain}`, i.note ? `Сообщение: ${i.note}` : ""].filter(Boolean).join("\n"), business, actor: "system" });
        return { contactId: contact.id, dealId: d.id, leadId: recent.id, eventId: recent.leadEventId, duplicate: true, row: recent, touches: touchIds.length };
      }
    }
    const leadStage = await newLeadStage(business, tx);
    const [deal] = await tx.insert(schema.deals).values({
      business, contactId: contact.id, title: `${i.name}: заявка с сайта`, stage: leadStage, ...(await stageColumns(business, leadStage, tx)), source: "web",
    }).returning();
    await tx.insert(schema.activities).values({ contactId: contact.id, kind: "deal", text: `Заявка с сайта ${i.site.domain}`, business, actor: "system" });
    await createTask(tx, {
      title: `Связаться: ${i.name}${i.phone ? `, ${i.phone}` : ""}`.slice(0, 300), business, contactId: contact.id, dealId: deal.id,
      dueAt: new Date(now.getTime() + 15 * 60_000), priority: "high",
      description: [`Заявка с сайта ${i.site.domain}`, i.note ? `Сообщение: ${i.note}` : "", `Связь: ${[i.phone, i.email].filter(Boolean).join(", ")}`].filter(Boolean).join("\n"),
      data: { source: "site_form", siteId: i.site.id },
    }, ACTOR);
    const r = await resolveLead(tx, {
      business, contactId: contact.id, leadKind: "form", sourceRef: `deal:${deal.id}`, leadAt: now, dealId: deal.id,
      visitorIds: i.visitorId && (mayStoreVisitor(consent) || i.adMatching) ? [i.visitorId] : [], leadEventId: i.eventId,
    });
    return { contactId: contact.id, dealId: deal.id, leadId: r.row.id, eventId: r.row.leadEventId, duplicate: !!r.duplicateOf, row: r.row, touches: touchIds.length };
  });
  // the `lead` conversion waits (anti-spam hold); errors here never lose the lead
  if (!res.duplicate) {
    try { const { enqueueConversion } = await import("../conversions/enqueue"); await enqueueConversion({ business, kind: "lead", sourceRef: `lead:${res.leadId}`, contactId: res.contactId, occurredAt: res.row.leadAt, lead: res.row }, now); }
    catch (e) { console.error("[t/lead] enqueue", (e as Error).message); }
  }
  return { contactId: res.contactId, dealId: res.dealId, leadId: res.leadId, eventId: res.eventId, duplicate: res.duplicate };
}
