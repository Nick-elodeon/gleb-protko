/**
 * State of the Google connection for «SEO → Подключение Google» (checklist of GOOGLE-CLOUD-SETUP adapted to GP). `readSetup` makes NO network
 * call (render of the page); `checkAccess` (owner's button) asks Google once: Search Console sites + the Keyword Planner constants (2 operations).
 * Nothing here returns or logs the key: only the public service-account e-mail and yes/no states.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { env } from "@/lib/env";
import { GoogleSaError, SA_ERROR_TEXT, serviceAccountState, type SaErrorCode } from "./google-sa";
import { GSC_ERROR_TEXT, GscError, listGscSites } from "./gsc-client";
import { bingConfigured } from "./bing";
import { defaultResolver, googleAccess, usageToday, type GoogleAccess } from "./demand";
import { verifyConstants } from "@/lib/kw/planner";
import { explain, GoogleAdsError } from "@/lib/integrations/google/errors";

export type SetupState = {
  sa: { configured: boolean; ok: boolean; email: string | null; projectId: string | null; error: SaErrorCode | null };
  adsCustomer: boolean; developerToken: boolean; plannerAccess: GoogleAccess; bing: boolean;
  caps: { google: number; bing: number; usedGoogle: number; usedBing: number };
  sites: { business: Business; property: string; status: string; errorCode: string | null; lastSyncAt: string | null; lastDataDate: string | null; backfillDone: boolean }[];
};

export async function readSetup(businesses: Business[], now = new Date()): Promise<SetupState> {
  const e = env();
  const [sa, access, usedGoogle, usedBing] = await Promise.all([serviceAccountState(), googleAccess(), usageToday("google", now), usageToday("bing", now)]);
  const sites = businesses.length ? await db().select().from(schema.gscSites).where(inArray(schema.gscSites.business, businesses)).orderBy(schema.gscSites.business) : [];
  return {
    sa, adsCustomer: Boolean(e.GOOGLE_ADS_CUSTOMER_ID?.replace(/\D/g, "")), developerToken: Boolean(e.GOOGLE_ADS_DEVELOPER_TOKEN?.trim()), plannerAccess: access, bing: bingConfigured(),
    caps: { google: e.KEYWORD_GOOGLE_DAILY_OPS, bing: e.KEYWORD_BING_DAILY_OPS, usedGoogle, usedBing },
    sites: sites.map((s) => ({ business: s.business, property: s.property, status: s.status, errorCode: s.errorCode, lastSyncAt: s.lastSyncAt?.toISOString() ?? null, lastDataDate: s.lastDataDate, backfillDone: s.backfillDone })),
  };
}

export type CheckResult = { searchConsole: { ok: boolean; sites: number; message: string }; planner: { ok: boolean; via: GoogleAccess; message: string } };

/** The owner's «Проверить доступ»: one Search Console call and the 2-operation constants check of Keyword Planner. */
export async function checkAccess(): Promise<CheckResult> {
  let searchConsole: CheckResult["searchConsole"];
  try { const s = await listGscSites(); searchConsole = { ok: true, sites: s.length, message: s.length ? `Сервисный аккаунт видит сайтов: ${s.length}.` : "Ключ работает, но ни одного сайта не видно: добавьте адрес сервисного аккаунта в Search Console." }; }
  catch (e) { searchConsole = { ok: false, sites: 0, message: e instanceof GscError ? GSC_ERROR_TEXT[e.code] : "Search Console не ответил." }; }
  let planner: CheckResult["planner"];
  try {
    const c = await defaultResolver();
    if (!c) planner = { ok: false, via: "none", message: "Keyword Planner не подключён: нет кабинета Google Ads в панели и не указан аккаунт Google Ads для сервисного аккаунта." };
    else { const v = await verifyConstants(c.ctx); planner = v.ok ? { ok: true, via: c.via, message: c.via === "panel" ? "Работает через кабинет Google Ads, подключённый в панели." : "Работает через сервисный аккаунт." } : { ok: false, via: c.via, message: v.reason }; }
  } catch (e) { planner = { ok: false, via: await googleAccess(), message: e instanceof GoogleSaError ? SA_ERROR_TEXT[e.code] : e instanceof GoogleAdsError ? explain(e.code, e.status, e.message) : e instanceof Error ? e.message.slice(0, 300) : "Google Ads не ответил." }; }
  return { searchConsole, planner };
}

/** Sites of one business, for the screens (never another brand's). */
export async function siteOf(business: Business) {
  const [s] = await db().select().from(schema.gscSites).where(and(eq(schema.gscSites.business, business), inArray(schema.gscSites.status, ["active", "error"]))).orderBy(schema.gscSites.createdAt).limit(1);
  return s ?? null;
}
