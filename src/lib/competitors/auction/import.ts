/**
 * Weekly Auction Insights import (M5-3, E.1/E.5). The file is parsed (`parse.ts`), stored privately (`auction/…`), its rows are written and
 * the domains are matched to the competitors of THIS business. A week-over-week drop of our impression share ≥ 15 percentage points becomes a
 * «справка» event for the digest (no Telegram). The reminder `auction_insights.reminder` makes a task for the manager every Monday.
 * The same file (sha256) is not imported twice for a business.
 */
import { createHash } from "node:crypto";
import { and, desc, eq, lt, ne } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { AuctionLevel, Business } from "@/lib/db/schema";
import { UserError } from "@/lib/crm/errors";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { putObject } from "@/lib/storage";
import { competitorDomainMap, competitorFor } from "../store";
import { weekKey } from "../events";
import { parseAuctionInsights, AuctionParseError, type ParsedAuction } from "./parse";

export const SHARE_CHANGE_PP = 0.15;
export type ImportInput = { business: Business; data: string | Buffer; accountId?: string; level?: AuctionLevel; objectName?: string; periodFrom?: string; periodTo?: string; actor: Actor; now?: Date };
export type ImportResult = { importId: string; rows: number; locale: string; period: { from: string; to: string }; warnings: string[]; unknownDomains: string[]; eventCreated: boolean };

const isDay = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export async function importAuctionInsights(i: ImportInput): Promise<ImportResult> {
  let parsed: ParsedAuction;
  try { parsed = parseAuctionInsights(i.data); } catch (e) { if (e instanceof AuctionParseError) throw new UserError(e.message, 422); throw e; }
  const from = isDay(i.periodFrom) ? i.periodFrom : parsed.periodFrom, to = isDay(i.periodTo) ? i.periodTo : parsed.periodTo;
  if (!from || !to) throw new UserError("Укажите период отчёта: в файле его не нашли.", 422);
  if (from > to) throw new UserError("Начало периода позже конца.", 422);
  const sha = createHash("sha256").update(parsed.text.replace(/\r\n/g, "\n").trim()).digest("hex");
  const A = schema.auctionInsightsImports, R = schema.auctionInsightsRows;
  const [dup] = await db().select({ id: A.id }).from(A).where(and(eq(A.business, i.business), eq(A.fileSha256, sha)));
  if (dup) throw new UserError("Этот файл уже загружен.", 409);
  const level = i.level ?? parsed.level ?? "campaign", objectName = (i.objectName ?? parsed.objectName ?? "").slice(0, 200);
  const comps = await competitorDomainMap(i.business);
  const unknown: string[] = [];
  const key = `auction/${from.slice(0, 7)}/${sha.slice(0, 32)}.csv`;
  try { await putObject(key, Buffer.from(parsed.text, "utf8"), "text/csv"); } catch { /* the rows are the record */ }

  const importId = await withTx(async (tx) => {
    const [imp] = await tx.insert(A).values({ business: i.business, accountId: i.accountId ?? "", level, objectName, periodFrom: from, periodTo: to, locale: parsed.locale, fileKey: key, fileSha256: sha, rows: parsed.rows.length, warnings: parsed.warnings, uploadedBy: i.actor.kind === "user" ? i.actor.id ?? null : null }).returning({ id: A.id });
    for (const r of parsed.rows) {
      const comp = r.isUs ? null : competitorFor(comps, r.domain);
      if (!r.isUs && !comp) unknown.push(r.domain);
      await tx.insert(R).values({ importId: imp.id, business: i.business, domain: r.isUs ? "you" : r.domain, isUs: r.isUs, competitorId: comp?.id ?? null, impressionShare: r.impressionShare, overlapRate: r.overlapRate, positionAboveRate: r.positionAboveRate, topOfPageRate: r.topOfPageRate, absTopOfPageRate: r.absTopOfPageRate, outrankingShare: r.outrankingShare, belowThreshold: r.belowThreshold });
    }
    await mutate(tx, { entityType: "auction_insights_import", entityId: imp.id, action: "create", actor: i.actor, changes: { rows: [null, parsed.rows.length], period: [null, `${from}…${to}`], locale: [null, parsed.locale] } });
    return imp.id;
  });
  const eventCreated = await shareChangeEvent(i.business, importId, { level, objectName, from, to }, i.now ?? new Date());
  return { importId, rows: parsed.rows.length, locale: parsed.locale, period: { from, to }, warnings: parsed.warnings, unknownDomains: unknown, eventCreated };
}

/** Our impression share against the previous import of the same object: ≥ 15 pp either way is a «справка». */
async function shareChangeEvent(business: Business, importId: string, o: { level: string; objectName: string; from: string; to: string }, now: Date): Promise<boolean> {
  const A = schema.auctionInsightsImports, R = schema.auctionInsightsRows;
  const [prev] = await db().select().from(A).where(and(eq(A.business, business), eq(A.level, o.level as AuctionLevel), eq(A.objectName, o.objectName), lt(A.periodTo, o.from), ne(A.id, importId))).orderBy(desc(A.periodTo)).limit(1);
  if (!prev) return false;
  const us = async (id: string) => (await db().select({ v: R.impressionShare }).from(R).where(and(eq(R.importId, id), eq(R.isUs, true))))[0]?.v ?? null;
  const [now0, before] = [await us(importId), await us(prev.id)];
  if (now0 === null || before === null || Math.abs(now0 - before) < SHARE_CHANGE_PP) return false;
  const p = (x: number) => `${Math.round(x * 100)} %`;
  const [row] = await db().insert(schema.competitorEvents).values({
    business, kind: "auction_share_change", ruleKey: null, keywordCluster: o.objectName, day: o.to,
    payload: { before: Math.round(before * 100), now: Math.round(now0 * 100), importId, prevImportId: prev.id },
    text: `Наша доля показов${o.objectName ? ` в «${o.objectName}»` : ""} ${now0 < before ? "упала" : "выросла"} с ${p(before)} до ${p(now0)} (Auction Insights за ${o.from} — ${o.to}).`,
    dedupeKey: `auction:${importId}`, createdAt: now,
  }).onConflictDoNothing().returning({ id: schema.competitorEvents.id });
  return !!row;
}

/** Last import per business, for the freshness line («Google на 3 ноя (файл)»). */
export async function lastImport(business: Business) {
  const A = schema.auctionInsightsImports;
  const [r] = await db().select().from(A).where(eq(A.business, business)).orderBy(desc(A.periodTo), desc(A.createdAt)).limit(1);
  return r ?? null;
}

/** `auction_insights.reminder` (Monday): a task for the manager, once per business and week, only while the last file is older than 6 days. */
export async function auctionReminder(business: Business, now = new Date(), today = now.toISOString().slice(0, 10)): Promise<boolean> {
  const last = await lastImport(business);
  if (last && last.createdAt.getTime() > now.getTime() - 6 * 86_400_000) return false;
  const { createAutoTask } = await import("@/lib/crm/tasks");
  const t = await createAutoTask({ refKey: `auction-insights:${business}:${weekKey(today)}`, title: "Загрузить Auction Insights: Google Ads → Инсайты → Отчёты → Статистика аукционов → Скачать .csv за прошлую неделю, затем «Конкуренты → Загрузить файл»", dueAt: new Date(now.getTime() + 2 * 86_400_000), business });
  return !!t;
}
