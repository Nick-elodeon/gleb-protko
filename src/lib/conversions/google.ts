/**
 * `conv.deliver.google` (M6-5): Google Data Manager API `POST https://datamanager.googleapis.com/v1/events:ingest` (≤ 2 000 events,
 * scope `datamanager`, the advertiser's own service account). Replaces `UploadClickConversions` (closed to new integrations).
 *   - `transactionId` = our stable `event_id` (a repeat with the same id is a correction; a lead uses `lead_event_id`, the same id as the
 *     Google tag `transaction_id`);
 *   - one click id per event in the order gclid → wbraid → gbraid; click ≤ 90 days; hashed e-mail / phone (ECL) only with consent and
 *     only ≤ 63 days after the click (older: the event goes without user data); corrections ≤ 55 days;
 *   - `consent.adUserData / adPersonalization` per event; test mode = `validateOnly: true`;
 *   - «клик ещё не обработан» → again in 6 hours (≤ 3 times); other 4xx → rejected; 5xx / 429 → backoff; no answer → `unknown`
 *     (never automatically retried).
 * Conversion actions (UPLOAD_CLICKS) are created by the owner by hand; Google lead form assets are not used (`leadId` is not attributed).
 */
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { ConversionDestination } from "../db/schema/tracking";
import { loadFeatureFlags } from "../auth/flags";
import { readSecret } from "../integrations/credentials";
import { IntegrationHttpError, jsonCall } from "../integrations/http";
import { redact } from "../integrations/redact";
import { accessToken, DATAMANAGER_SCOPE, parseGoogleSecret } from "../integrations/google/auth";
import { buildGoogleEvent } from "./serialize";
import { decide, GOOGLE_ECL_DAYS, googleActionId, loadContext } from "./enqueue";
import { sendConsent } from "../tracking/consent";
import { isConversionsPaused } from "./state";
import type { DeliverReport } from "./meta";

export const INGEST_URL = "https://datamanager.googleapis.com/v1/events:ingest";
export const GOOGLE_BATCH = 2000;
export const NOT_PROCESSED_RETRY_H = 6;
export const NOT_PROCESSED_MAX = 3;
const NOT_PROCESSED = /(not\s+(yet\s+)?processed|too\s+recent|click.*not.*found|CLICK_NOT_FOUND|EXPIRED_EVENT_TOO_RECENT|UNPARSEABLE_GCLID_TOO_RECENT)/i;

export async function deliverGoogle(now = new Date()): Promise<DeliverReport> {
  const rep: DeliverReport = { destinations: 0, sent: 0, rejected: 0, skipped: 0, expired: 0, blocked: 0, unknown: 0, retry: 0 };
  if ((await loadFeatureFlags())["conversions.google"] !== true) return rep;
  if (await isConversionsPaused()) return { ...rep, paused: true };
  const dests = (await db().select().from(schema.conversionDestinations).where(eq(schema.conversionDestinations.platform, "google"))).filter((d) => d.mode !== "off" && d.credentialId);
  for (const d of dests) { rep.destinations++; await deliverOne(d, now, rep); }
  return rep;
}

async function deliverOne(d: ConversionDestination, now: Date, rep: DeliverReport) {
  const D = schema.conversionDeliveries;
  const due = await db().select().from(D).where(and(eq(D.destinationId, d.id), eq(D.status, "queued"), lte(D.nextAttemptAt, now))).orderBy(asc(D.createdAt)).limit(GOOGLE_BATCH);
  if (!due.length) return;
  const events = await db().select().from(schema.conversionEvents).where(inArray(schema.conversionEvents.id, due.map((x) => x.conversionEventId)));
  const byId = new Map(events.map((e) => [e.id, e]));
  const firstSent = new Map<string, Date | null>();
  const corrections = due.filter((x) => x.seq > 0).map((x) => x.conversionEventId);
  if (corrections.length) {
    for (const r of await db().select().from(D).where(and(inArray(D.conversionEventId, corrections), eq(D.seq, 0), eq(D.destinationId, d.id)))) firstSent.set(r.conversionEventId, r.sentAt);
  }
  const batch: { id: string; event: Record<string, unknown> }[] = [];
  const destinations = new Map<string, Record<string, unknown>>();
  for (const row of due) {
    const ev = byId.get(row.conversionEventId);
    if (!ev) { await mark(row.id, "rejected", "событие удалено (стирание данных клиента)"); rep.rejected++; continue; }
    const ctx = await loadContext(ev);
    const dec = await decide(ev, "google", ctx, now, { seq: row.seq, firstSentAt: firstSent.get(ev.id) ?? null });
    if (dec.status !== "queued") { await mark(row.id, dec.status, dec.reason); if (dec.status === "skipped_consent") rep.skipped++; else if (dec.status === "expired") rep.expired++; else if (dec.status === "blocked_sensitive") rep.blocked++; else rep.rejected++; continue; }
    const action = googleActionId(ev.kind, d.actions);
    if (!action) { await mark(row.id, "rejected", "для этапа нет конверсионного действия"); rep.rejected++; continue; }
    if (!destinations.has(ev.kind)) {
      destinations.set(ev.kind, {
        reference: ev.kind, productDestinationId: action,
        operatingAccount: { accountType: "GOOGLE_ADS", accountId: d.externalAccountId },
        ...(d.loginAccountId ? { loginAccount: { accountType: "GOOGLE_ADS", accountId: d.loginAccountId } } : {}),
      });
    }
    const c = await sendConsent(ev.contactId, ctx.consent);
    const click = ctx.clickTouch!;
    const ecl = ev.occurredAt.getTime() - click.occurredAt.getTime() <= GOOGLE_ECL_DAYS * 86_400_000;
    batch.push({
      id: row.id,
      event: buildGoogleEvent({
        transactionId: ev.eventId, eventTime: ev.occurredAt, gclid: click.clickIds.gclid, wbraid: click.clickIds.wbraid, gbraid: click.clickIds.gbraid,
        email: ctx.contact?.email, phone: ctx.contact?.phone, withUserData: ecl && Boolean(click.clickIds.gclid),
        valueCents: row.seq > 0 ? row.valueCents : ev.valueCents, currency: ev.currency, destinationRef: ev.kind,
        adUserData: c.adUserData, adPersonalization: c.adPersonalization,
      }),
    });
  }
  if (!batch.length) return;
  const ids = batch.map((b) => b.id);
  const requestKey = createHash("sha256").update(`google:${d.id}:${[...ids].sort().join(",")}`).digest("hex").slice(0, 40);
  const claimed = await db().update(D).set({ status: "sending", requestKey, attempts: sql`${D.attempts} + 1`, updatedAt: now }).where(and(inArray(D.id, ids), eq(D.status, "queued"))).returning({ id: D.id, attempts: D.attempts });
  const set = new Set(claimed.map((c) => c.id));
  const send = batch.filter((b) => set.has(b.id));
  if (!send.length) return;
  let token = "";
  try {
    const secret = parseGoogleSecret(await readSecret(d.credentialId!));
    token = await accessToken(secret, { scope: DATAMANAGER_SCOPE, now: now.getTime() });
  } catch (e) {
    await db().update(D).set({ status: "queued", error: "ключ Google недоступен", updatedAt: now }).where(inArray(D.id, send.map((s) => s.id)));
    rep.retry += send.length; console.error("[conv.google] token", redact((e as Error).message)); return;
  }
  const body = { destinations: [...destinations.values()], events: send.map((s) => s.event), validateOnly: d.mode === "test", encoding: "HEX" };
  try {
    const r = await jsonCall<{ requestId?: string; fieldWarnings?: unknown[] }>({ method: "POST", url: INGEST_URL, headers: { authorization: `Bearer ${token}` }, body, secrets: [token], timeoutMs: 60_000 });
    await db().update(D).set({ status: "sent", sentAt: now, requestId: r.requestId ?? null, response: { warnings: (r.fieldWarnings ?? []).length, validate_only: d.mode === "test" }, error: null, updatedAt: now })
      .where(inArray(D.id, send.map((s) => s.id)));
    rep.sent += send.length;
  } catch (e) {
    const msg = redact(e instanceof Error ? e.message : String(e), [token]).slice(0, 400);
    if (e instanceof IntegrationHttpError && e.status === 0) {
      await db().update(D).set({ status: "unknown", error: msg, updatedAt: now }).where(inArray(D.id, send.map((s) => s.id)));
      rep.unknown += send.length;
      return;
    }
    const http = e as IntegrationHttpError;
    const notProcessed = NOT_PROCESSED.test(msg) || NOT_PROCESSED.test(JSON.stringify(http.body ?? ""));
    for (const c of claimed) {
      if (!set.has(c.id)) continue;
      if (notProcessed && c.attempts <= NOT_PROCESSED_MAX) {
        await db().update(D).set({ status: "queued", error: msg, nextAttemptAt: new Date(now.getTime() + NOT_PROCESSED_RETRY_H * 3_600_000), updatedAt: now }).where(eq(D.id, c.id)); rep.retry++;
      } else if (http.transient && c.attempts < 5) {
        await db().update(D).set({ status: "queued", error: msg, nextAttemptAt: new Date(now.getTime() + Math.min(6 * 3600, 120 * 2 ** c.attempts) * 1000), updatedAt: now }).where(eq(D.id, c.id)); rep.retry++;
      } else {
        await db().update(D).set({ status: "rejected", error: msg, updatedAt: now }).where(eq(D.id, c.id)); rep.rejected++;
      }
    }
  }
}

async function mark(id: string, status: string, reason: string | null) {
  await db().update(schema.conversionDeliveries).set({ status: status as never, reason, updatedAt: new Date() }).where(eq(schema.conversionDeliveries.id, id));
}
