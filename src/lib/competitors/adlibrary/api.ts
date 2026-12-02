/**
 * Meta Ad Library (M5-4, E.1, `04` §2). Two ways in, both honest about what they are:
 *   1. API `ads_archive` for the Facebook pages of the competitors (needs the owner's identity verification and a token: `connectAdLibrary`);
 *      countries `["LV"]`, commercial ads of the EU only (no spend, reach as one number), ≈ 200 calls an hour [П]. We keep what we read, because
 *      Meta drops ads a year after their last delivery. Read-only GET through `metaCallFull`; a rate-limit error stops the run, nothing is retried.
 *   2. Manual mode (`manual.ts`): links into the library UI and a form «добавить наблюдение». No scraping of the UI, no personal login.
 * Third-party texts are stored as `text_untrusted` and never rendered as markup. A competitor of kind `person` keeps only the link.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { activeCredential, readSecret, revokeCredential, saveCredential, toView, type CredentialView } from "@/lib/integrations/credentials";
import { graphBase, MetaApiError, MetaNetworkError, metaCallFull } from "@/lib/integrations/http";
import { ConnectError } from "@/lib/integrations/meta/connect";
import { safeMessage } from "@/lib/integrations/redact";
import type { Actor } from "@/lib/mutate";
import { ymd } from "@/lib/time";
import { weekKey } from "../events";

export const AD_LIBRARY_FIELDS = "id,ad_creation_time,ad_delivery_start_time,ad_delivery_stop_time,ad_creative_bodies,ad_creative_link_titles,ad_creative_link_captions,ad_creative_link_descriptions,ad_snapshot_url,languages,publisher_platforms,page_id,page_name,eu_total_reach";
/** Rate-limit / app-limit codes of the Graph API: stop the run, do not retry. */
const LIMIT_CODES = new Set([4, 17, 32, 613, 80000, 80004]);
const MAX_PAGES_PER_RUN = 8, PAGE_SIZE = 50;

type ApiAd = { id?: string; ad_creation_time?: string; ad_creative_link_captions?: string[]; ad_creative_link_descriptions?: string[]; publisher_platforms?: string[]; ad_delivery_start_time?: string; ad_delivery_stop_time?: string; ad_creative_bodies?: string[]; ad_creative_link_titles?: string[]; ad_snapshot_url?: string; languages?: string[]; page_id?: string; page_name?: string; eu_total_reach?: number };
type ApiPage = { data?: ApiAd[]; paging?: { cursors?: { after?: string }; next?: string } };

const clean = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").replace(/\s{3,}/g, "  ").trim().slice(0, n);
const dayOf = (s: string | undefined): string | null => (s && /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null);

/** The owner enters the token of a verified Ad Library user in the panel (step-up first). Stored only through `integrations/credentials`. */
export async function connectAdLibrary(i: { token: string; actor: Actor }): Promise<{ credential: CredentialView }> {
  const token = i.token.trim();
  if (token.length < 20) throw new ConnectError("Вставьте токен целиком.");
  try { await metaCallFull(graphBase("facebook"), "GET", "ads_archive", { search_terms: "ice bath", ad_reached_countries: JSON.stringify(["LV"]), ad_active_status: "ALL", fields: "id", limit: 1 }, token); }
  catch (e) {
    if (e instanceof MetaApiError && (e.code === 190 || e.status === 401)) throw new ConnectError("Meta не принимает этот токен.");
    if (e instanceof MetaApiError) throw new ConnectError(`Библиотека рекламы ответила ошибкой: ${safeMessage(e, [token])}. Проверьте, что подтверждена личность и принят доступ к Ad Library API.`, e.transient ? 502 : 400);
    throw new ConnectError(`Не удалось связаться с Meta: ${safeMessage(e, [token])}`, 502);
  }
  const old = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials).where(and(eq(schema.integrationCredentials.provider, "meta_ad_library"), sql`${schema.integrationCredentials.status} <> 'revoked'`));
  const credential = await saveCredential({ provider: "meta_ad_library", authMode: "system_user_token", label: "Meta Ad Library", secret: token, status: "active", scopes: ["ads_archive"], meta: { countries: ["LV"] }, actor: i.actor });
  await db().update(schema.integrationCredentials).set({ health: "ok", healthCheckedAt: new Date() }).where(eq(schema.integrationCredentials.id, credential.id));
  for (const o of old) if (o.id !== credential.id) await revokeCredential(o.id, i.actor);
  return { credential: { ...credential, health: "ok" } };
}
export async function disconnectAdLibrary(actor: Actor): Promise<number> {
  const rows = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials).where(and(eq(schema.integrationCredentials.provider, "meta_ad_library"), sql`${schema.integrationCredentials.status} <> 'revoked'`));
  for (const r of rows) await revokeCredential(r.id, actor);
  return rows.length;
}
export const currentAdLibrary = async () => { const c = await activeCredential("meta_ad_library"); return c ? toView(c) : null; };

export type AdLibraryRun = { business: Business; competitors: number; fetched: number; created: number; updated: number; stopped: null | "no_credential" | "no_pages" | "rate_limit" | "auth" | "error"; error?: string };

/** `adlibrary.weekly` (Monday): the ads of the competitors' pages for one business. Idempotent: an ad is one row (`external_id`), its `last_seen` moves forward. */
export async function syncAdLibrary(business: Business, o: { now?: Date; maxPages?: number } = {}): Promise<AdLibraryRun> {
  const now = o.now ?? new Date(), today = ymd(now);
  const res: AdLibraryRun = { business, competitors: 0, fetched: 0, created: 0, updated: 0, stopped: null };
  const cred = await activeCredential("meta_ad_library");
  if (!cred) return { ...res, stopped: "no_credential" };
  const P = schema.competitorPages, C = schema.competitors;
  const pages = await db().select({ pageId: P.externalId, competitorId: P.competitorId, kind: C.kind }).from(P).innerJoin(C, eq(C.id, P.competitorId))
    .where(and(eq(P.business, business), eq(P.platform, "meta"), eq(C.status, "active"), sql`${P.externalId} <> ''`));
  if (!pages.length) return { ...res, stopped: "no_pages" };
  const byPage = new Map(pages.map((p) => [p.pageId, p]));
  res.competitors = new Set(pages.map((p) => p.competitorId)).size;
  let token: string;
  try { token = await readSecret(cred.id); } catch { return { ...res, stopped: "auth" }; }
  const I = schema.adLibraryItems;
  const had = new Set((await db().select({ c: I.competitorId }).from(I).where(eq(I.business, business))).map((r) => r.c));
  const newBy = new Map<string, number>();
  let after: string | undefined;
  for (let n = 0; n < (o.maxPages ?? MAX_PAGES_PER_RUN); n++) {
    let page: ApiPage;
    try {
      page = (await metaCallFull<ApiPage>(graphBase("facebook"), "GET", "ads_archive", { search_page_ids: [...byPage.keys()].join(","), ad_reached_countries: JSON.stringify(["LV"]), ad_active_status: "ALL", ad_type: "ALL", fields: AD_LIBRARY_FIELDS, limit: PAGE_SIZE, after }, token)).data;
    } catch (e) {
      if (e instanceof MetaApiError && (e.code === 190 || e.status === 401)) { await db().update(schema.integrationCredentials).set({ status: "broken", health: "broken", updatedAt: now }).where(eq(schema.integrationCredentials.id, cred.id)); res.stopped = "auth"; }
      else if (e instanceof MetaApiError && (LIMIT_CODES.has(e.code ?? -1) || e.status === 429)) res.stopped = "rate_limit";
      else { res.stopped = "error"; res.error = safeMessage(e, [token]); }
      if (e instanceof MetaNetworkError) res.stopped = "error";
      break;
    }
    for (const ad of page.data ?? []) {
      const pg = byPage.get(String(ad.page_id ?? ""));
      if (!ad.id || !pg) continue;
      res.fetched++;
      const person = pg.kind === "person";
      const v = { business, platform: "meta" as const, competitorId: pg.competitorId, externalId: String(ad.id), source: "api" as const, firstSeen: today, lastSeen: today, deliveryStart: dayOf(ad.ad_delivery_start_time), deliveryStop: dayOf(ad.ad_delivery_stop_time),
        textUntrusted: person ? "" : clean(ad.ad_creative_bodies?.[0], 2000), title: person ? "" : clean(ad.ad_creative_link_titles?.[0], 300), snapshotUrl: clean(ad.ad_snapshot_url, 600).replace(/access_token=[^&]+/g, "access_token=x"), pageName: person ? "" : clean(ad.page_name, 120),
        languages: (ad.languages ?? []).map(String).slice(0, 5), reachedCountries: ["LV"], euReach: typeof ad.eu_total_reach === "number" ? Math.round(ad.eu_total_reach) : null,
        // радар (из Social Assist): площадки, день создания, подписи ссылки — у частного лица не храним ничего, кроме ссылки
        details: person ? {} : { platforms: (ad.publisher_platforms ?? []).map((x) => clean(x, 24).toLowerCase()).slice(0, 8), createdOn: dayOf(ad.ad_creation_time), captions: (ad.ad_creative_link_captions ?? []).map((x) => clean(x, 200)).slice(0, 4), descriptions: (ad.ad_creative_link_descriptions ?? []).map((x) => clean(x, 300)).slice(0, 4) } };
      const [row] = await db().insert(I).values(v).onConflictDoUpdate({ target: [I.business, I.platform, I.externalId], set: { lastSeen: today, deliveryStop: v.deliveryStop, euReach: v.euReach, snapshotUrl: v.snapshotUrl, details: v.details } }).returning({ created: sql<boolean>`(xmax = 0)` });
      if (row?.created) { res.created++; if (had.has(pg.competitorId)) newBy.set(pg.competitorId, (newBy.get(pg.competitorId) ?? 0) + 1); } else res.updated++;
    }
    after = page.paging?.cursors?.after;
    if (!page.paging?.next || !after) break;
  }
  // a competitor that already had ads in our archive and now has new ones: a «new ads» finding (the first run is a silent baseline)
  for (const [competitorId, n] of newBy) {
    const [c] = await db().select({ name: C.name }).from(C).where(eq(C.id, competitorId));
    await db().insert(schema.competitorEvents).values({ business, kind: "new_ads", ruleKey: null, competitorId, keywordCluster: "", payload: { count: n }, text: `«${c?.name ?? "Конкурент"}» запустил в Meta новых объявлений: ${n}.`, day: today, dedupeKey: `new_ads:${competitorId}:${weekKey(today)}` }).onConflictDoNothing();
  }
  if (res.stopped === "auth") { try { const { sendConnectionFailure } = await import("@/lib/marketing/notify/send"); await sendConnectionFailure({ business: null, platform: "Meta Ad Library", problem: "token_broken", now }); } catch { /* the status shows it */ } }
  return res;
}

