/**
 * `conv.deliver.meta` (M6-4): Meta Conversions API, `POST /{DATASET_ID}/events` (≤ 1 000 events, an invalid event fails the whole batch,
 * `test_event_code` in test mode). Every event is checked again right before sending (consent, sensitivity, age ≤ 7 days): an old event is
 * marked `expired` and never joins the batch, so it cannot fail it. Our own idempotency: the batch gets a `request_key` (Meta does not dedupe
 * two server events reliably); the rows are claimed `sending` first. Outcomes:
 *   200 → sent;  error answer (4xx) → rejected (scrubbed message);  5xx / transient → queued again with backoff (≤ 5 attempts);
 *   no usable answer after the request left (timeout, reset) → `unknown`: NEVER retried automatically (the owner decides).
 * Nothing runs while the flag `conversions.meta` is off, the destination is `off`, or the outbound pause is on.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { ConversionDestination } from "../db/schema/tracking";
import { loadFeatureFlags } from "../auth/flags";
import { readSecret } from "../integrations/credentials";
import { graphBase, metaCall, MetaApiError, MetaNetworkError } from "../integrations/http";
import { redact } from "../integrations/redact";
import { buildMetaEvent, metaEventProblem } from "./serialize";
import { decide, ipUa, loadContext, metaPlan } from "./enqueue";
import { isConversionsPaused } from "./state";

export const META_BATCH = 1000;
export const MAX_ATTEMPTS = 5;

export type DeliverReport = { destinations: number; sent: number; rejected: number; skipped: number; expired: number; blocked: number; unknown: number; retry: number; paused?: boolean };
const empty = (): DeliverReport => ({ destinations: 0, sent: 0, rejected: 0, skipped: 0, expired: 0, blocked: 0, unknown: 0, retry: 0 });

export async function deliverMeta(now = new Date()): Promise<DeliverReport> {
  const rep = empty();
  if ((await loadFeatureFlags())["conversions.meta"] !== true) return rep;
  if (await isConversionsPaused()) return { ...rep, paused: true };
  // M6 review: a test destination without `test_event_code` would send LIVE events: it sends nothing until the code is set
  const dests = (await db().select().from(schema.conversionDestinations).where(eq(schema.conversionDestinations.platform, "meta"))).filter((d) => d.mode !== "off" && d.credentialId && (d.mode === "live" || Boolean(d.testEventCode)));
  for (const d of dests) { rep.destinations++; await deliverOne(d, now, rep); }
  return rep;
}

async function deliverOne(d: ConversionDestination, now: Date, rep: DeliverReport): Promise<void> {
  const D = schema.conversionDeliveries;
  const due = await db().select().from(D).where(and(eq(D.destinationId, d.id), eq(D.status, "queued"), lte(D.nextAttemptAt, now))).orderBy(asc(D.createdAt)).limit(META_BATCH);
  if (!due.length) return;
  const events = await db().select().from(schema.conversionEvents).where(inArray(schema.conversionEvents.id, due.map((x) => x.conversionEventId)));
  const byId = new Map(events.map((e) => [e.id, e]));
  const batch: { deliveryId: string; payload: Record<string, unknown> }[] = [];
  for (const row of due) {
    const ev = byId.get(row.conversionEventId);
    if (!ev) { await mark(row.id, "rejected", "событие удалено (стирание данных клиента)"); rep.rejected++; continue; }
    const ctx = await loadContext(ev);
    const dec = await decide(ev, "meta", ctx, now);
    if (dec.status !== "queued") { await mark(row.id, dec.status, dec.reason); count(rep, dec.status); continue; }
    const plan = ctx.lead ? metaPlan(ev.business, ev.kind, ctx.lead, d.actions) : null;
    if (!plan) { await mark(row.id, "rejected", "этап не отправляется в Meta"); rep.rejected++; continue; }
    const { ip, ua } = ipUa(ctx.touch);
    const click = ctx.touch?.clickIds ?? {};
    const fbc = click.fbc ?? (click.fbclid && ctx.touch ? `fb.1.${ctx.touch.occurredAt.getTime()}.${click.fbclid}` : null);
    const msgChannel = ctx.lead?.leadKind === "wa" ? "whatsapp" : ctx.lead?.leadKind === "ig_dm" ? "instagram" : null;
    const payload = buildMetaEvent({
      eventName: plan.eventName, actionSource: plan.actionSource, eventTime: ev.occurredAt, eventId: ev.eventId,
      eventSourceUrl: plan.actionSource === "website" && ctx.touch?.landingPath ? await siteUrl(ctx.touch.siteId, ctx.touch.landingPath) : null,
      messagingChannel: msgChannel, email: ctx.contact?.email, phone: ctx.contact?.phone, ip, userAgent: ua, fbc, fbp: click.fbp ?? null,
      leadId: click.leadgen_id ?? null, ctwaClid: click.ctwa_clid ?? null, wabaId: msgChannel === "whatsapp" ? d.config.waba_id ?? null : null,
      igSid: click.ig_sid ?? null, igAccountId: msgChannel === "instagram" ? d.config.ig_account_id ?? null : null,
      valueCents: ev.valueCents, currency: ev.currency, withUserData: true,
    });
    const problem = metaEventProblem(payload);
    if (problem) { await mark(row.id, "rejected", problem); rep.rejected++; continue; }
    batch.push({ deliveryId: row.id, payload });
  }
  if (!batch.length) return;
  const ids = batch.map((b) => b.deliveryId);
  const requestKey = createHash("sha256").update(`meta:${d.id}:${[...ids].sort().join(",")}`).digest("hex").slice(0, 40);
  // claim: only rows still queued become `sending` (a second worker gets nothing)
  const claimed = await db().update(D).set({ status: "sending", requestKey, attempts: sqlInc(), updatedAt: now }).where(and(inArray(D.id, ids), eq(D.status, "queued"))).returning({ id: D.id, attempts: D.attempts });
  const claimedSet = new Set(claimed.map((c) => c.id));
  const send = batch.filter((b) => claimedSet.has(b.deliveryId));
  if (!send.length) return;
  let token: string;
  try { token = await readSecret(d.credentialId!); } catch (e) {
    await db().update(D).set({ status: "queued", updatedAt: now, error: "токен недоступен" }).where(inArray(D.id, send.map((s) => s.deliveryId)));
    rep.retry += send.length; console.error("[conv.meta] token", (e as Error).message); return;
  }
  try {
    const params: Record<string, string> = { data: JSON.stringify(send.map((s) => s.payload)) };
    if (d.mode === "test") { if (!d.testEventCode) throw new Error("test mode without test_event_code"); params.test_event_code = d.testEventCode; }
    const r = await metaCall<{ events_received?: number; fbtrace_id?: string; messages?: string[] }>(graphBase("facebook"), "POST", `${d.externalAccountId}/events`, params, token);
    await db().update(D).set({ status: "sent", sentAt: now, requestId: r.fbtrace_id ?? null, response: { events_received: r.events_received ?? null, test: d.mode === "test" }, error: null, updatedAt: now })
      .where(inArray(D.id, send.map((s) => s.deliveryId)));
    rep.sent += send.length;
  } catch (e) {
    const msg = redact(e instanceof Error ? e.message : String(e), [token]).slice(0, 400);
    if (e instanceof MetaNetworkError) {
      await db().update(D).set({ status: "unknown", error: msg, updatedAt: now }).where(inArray(D.id, send.map((s) => s.deliveryId)));
      rep.unknown += send.length;
    } else if (e instanceof MetaApiError && e.transient) {
      for (const c of claimed.filter((x) => claimedSet.has(x.id))) {
        const final = c.attempts >= MAX_ATTEMPTS;
        await db().update(D).set({ status: final ? "rejected" : "queued", error: msg, nextAttemptAt: new Date(now.getTime() + Math.min(6 * 3600, 60 * 2 ** c.attempts) * 1000), updatedAt: now }).where(eq(D.id, c.id));
        if (final) rep.rejected++; else rep.retry++;
      }
    } else {
      await db().update(D).set({ status: "rejected", error: msg, updatedAt: now }).where(inArray(D.id, send.map((s) => s.deliveryId)));
      rep.rejected += send.length;
    }
  }
}

const sqlInc = () => sql`${schema.conversionDeliveries.attempts} + 1`;

async function mark(id: string, status: string, reason: string | null) {
  await db().update(schema.conversionDeliveries).set({ status: status as never, reason, updatedAt: new Date() }).where(eq(schema.conversionDeliveries.id, id));
}
function count(rep: DeliverReport, s: string) {
  if (s === "skipped_consent") rep.skipped++; else if (s === "expired") rep.expired++; else if (s === "blocked_sensitive") rep.blocked++; else rep.rejected++;
}
const siteCache = new Map<string, string>();
async function siteUrl(siteId: string | null, path: string): Promise<string | null> {
  if (!siteId) return null;
  let origin = siteCache.get(siteId);
  if (!origin) {
    const [s] = await db().select({ origins: schema.trackingSites.allowedOrigins }).from(schema.trackingSites).where(eq(schema.trackingSites.id, siteId));
    origin = s?.origins[0] ?? "";
    siteCache.set(siteId, origin);
  }
  return origin ? `${origin}${path.startsWith("/") ? path : `/${path}`}` : null;
}
