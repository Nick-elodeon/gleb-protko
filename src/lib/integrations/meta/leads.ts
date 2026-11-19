/**
 * Meta Lead Ads → CRM, the two owner actions around the webhook (`crm/webhooks.ts → handleLead`):
 *   subscribePages()  every bound Page connection subscribes the app to its `leadgen` field (POST /{page}/subscribed_apps with the Page token),
 *                     so a new lead reaches /api/webhooks/meta within seconds;
 *   backfillLeads(d)  loads the leads of the last `d` days (Meta keeps 90) through /{page}/leadgen_forms → /{form}/leads and runs each one
 *                     through the same handleLead (contact + deal + attribution). Already linked leads are skipped; old ones get no call task.
 * Tokens are decrypted for one call and never leave this module: every error text is scrubbed.
 */
import { and, eq, inArray, isNotNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import type { Business } from "@/lib/db/schema";
import { tokenOf } from "@/lib/content/publish/connections";
import { handleLead } from "@/lib/crm/webhooks";
import { redact } from "@/lib/integrations/redact";

type PageConn = { pageId: string; name: string | null; business: Business; token: string };
export type PageResult = { page: string; business: Business; ok: boolean; note?: string };
export type BackfillResult = { pages: PageResult[]; forms: number; found: number; added: number; skipped: number; failed: number };

const G = () => `https://graph.facebook.com/${env().META_GRAPH_VERSION}`;
const HISTORIC_HOURS = 48;

async function pages(): Promise<PageConn[]> {
  const rows = await db().select().from(schema.socialConnections)
    .where(and(eq(schema.socialConnections.channel, "facebook"), eq(schema.socialConnections.status, "active")));
  const out: PageConn[] = [];
  for (const r of rows) { try { out.push({ pageId: r.externalId, name: r.username, business: r.business, token: tokenOf(r) }); } catch { /* unreadable token: skipped, the connection card already says so */ } }
  return out;
}

async function call<T>(path: string, token: string, init?: { method?: string; body?: Record<string, string> }): Promise<T> {
  const url = new URL(`${G()}/${path}`);
  const r = await fetch(url, {
    method: init?.method ?? "GET", signal: AbortSignal.timeout(20000),
    headers: { Authorization: `Bearer ${token}`, ...(init?.body ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: init?.body ? new URLSearchParams(init.body).toString() : undefined,
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
  if (!r.ok || (j as { error?: unknown }).error) {
    const msg = (j as { error?: { message?: string } }).error?.message ?? `HTTP ${r.status}`;
    throw new Error(redact(msg, [token]).slice(0, 240));
  }
  return j;
}

const human = (m: string) =>
  /leads_retrieval/i.test(m) ? "у токена нет права leads_retrieval: добавьте его в приложении и выпустите токен заново"
  : /pages_manage_metadata/i.test(m) ? "у токена нет права pages_manage_metadata"
  : m;

/** Subscribe the app to `leadgen` of every bound Page. Idempotent: Meta keeps one subscription per app and Page. */
export async function subscribePages(): Promise<PageResult[]> {
  const out: PageResult[] = [];
  for (const p of await pages()) {
    try {
      await call(`${encodeURIComponent(p.pageId)}/subscribed_apps`, p.token, { method: "POST", body: { subscribed_fields: "leadgen" } });
      out.push({ page: p.name ?? p.pageId, business: p.business, ok: true });
    } catch (e) { out.push({ page: p.name ?? p.pageId, business: p.business, ok: false, note: human((e as Error).message) }); }
  }
  return out;
}

/** Load the leads of the last `days` days (1..90) of every bound Page into the CRM, once each. */
export async function backfillLeads(days = 90): Promise<BackfillResult> {
  const d = Math.min(90, Math.max(1, Math.round(days)));
  const since = Math.floor(Date.now() / 1000) - d * 86400;
  const res: BackfillResult = { pages: [], forms: 0, found: 0, added: 0, skipped: 0, failed: 0 };
  for (const p of await pages()) {
    try {
      const forms: { id: string }[] = [];
      let next: string | null = `${encodeURIComponent(p.pageId)}/leadgen_forms?fields=id&limit=100`;
      while (next) { const j: { data?: { id: string }[]; paging?: { next?: string } } = await call(next, p.token); forms.push(...(j.data ?? [])); next = j.paging?.next ? j.paging.next.replace(`${G()}/`, "") : null; }
      res.forms += forms.length;
      const leads: { id: string; created_time?: string; form: string }[] = [];
      for (const f of forms) {
        const filter = JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: since }]);
        let n: string | null = `${encodeURIComponent(f.id)}/leads?fields=id,created_time&limit=100&filtering=${encodeURIComponent(filter)}`;
        while (n) { const j: { data?: { id: string; created_time?: string }[]; paging?: { next?: string } } = await call(n, p.token); leads.push(...(j.data ?? []).map((l) => ({ ...l, form: f.id }))); n = j.paging?.next ? j.paging.next.replace(`${G()}/`, "") : null; }
      }
      res.found += leads.length;
      const ids = leads.map((l) => l.id);
      const done = new Set(ids.length ? (await db().select({ id: schema.metaLeads.leadgenId }).from(schema.metaLeads)
        .where(and(inArray(schema.metaLeads.leadgenId, ids), isNotNull(schema.metaLeads.contactId)))).map((r) => r.id) : []);
      for (const l of leads) {
        if (done.has(l.id)) { res.skipped++; continue; }
        const age = l.created_time ? (Date.now() - new Date(l.created_time).getTime()) / 3_600_000 : Infinity;
        try { await handleLead({ leadgen_id: l.id, page_id: p.pageId, form_id: l.form }, p.pageId, { historic: age > HISTORIC_HOURS }); res.added++; }
        catch (e) { res.failed++; console.error("[meta-leads] backfill", redact((e as Error).message, [p.token]).slice(0, 160)); }
      }
      res.pages.push({ page: p.name ?? p.pageId, business: p.business, ok: true, note: `форм ${forms.length}, заявок ${leads.length}` });
    } catch (e) { res.pages.push({ page: p.name ?? p.pageId, business: p.business, ok: false, note: human((e as Error).message) }); }
  }
  return res;
}
