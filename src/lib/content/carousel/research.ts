/**
 * Research of product links (rows 5, 6; SA F02): each link is fetched through `safeFetch`, parsed into
 * `extracted-unverified` evidence, cached 10 minutes, limited per person per hour, and every link ends either as a
 * product card or as an explained error. Page text goes to the model only as `untrusted` (see `composer-context`).
 */
import { and, desc, eq, gt, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { HttpError } from "@/lib/auth";
import { UserError } from "@/lib/crm/errors";
import { fetchWeb, fetchErrorText, HTML_ACCEPT } from "./net";
import { parseProductPageEvidence, extractUrls, type ProductPageEvidence } from "./evidence";

export const RESEARCH_CACHE_MS = 10 * 60_000;
export const RESEARCH_PER_HOUR = 30;
export const MAX_LINKS_PER_REQUEST = 6;

export type LinkResult = {
  url: string; ok: boolean; researchId: string | null; evidence: ProductPageEvidence | null; error: string | null; reused: boolean; review: "pending" | "accepted" | "rejected";
};

async function quotaLeft(userId: string | null): Promise<number> {
  if (!userId) return RESEARCH_PER_HOUR;
  const rows = await db().select({ id: schema.productResearch.id }).from(schema.productResearch)
    .where(and(eq(schema.productResearch.requestedBy, userId), gt(schema.productResearch.fetchedAt, new Date(Date.now() - 3600_000))));
  return Math.max(0, RESEARCH_PER_HOUR - rows.length);
}

/** Research one link; never throws for a bad page (the error is the result), throws only for an invalid address in the form. */
export async function researchLink(url: string, o: { business: Business | null; userId: string | null; fresh?: boolean }): Promise<LinkResult> {
  let norm: string;
  try { const u = new URL(url); if (!/^https?:$/u.test(u.protocol)) throw new Error(); u.hash = ""; norm = u.toString(); }
  catch { return { url, ok: false, researchId: null, evidence: null, error: "Ссылка записана с ошибкой.", reused: false, review: "pending" }; }

  if (!o.fresh) {
    const [hit] = await db().select().from(schema.productResearch)
      .where(and(eq(schema.productResearch.url, norm), eq(schema.productResearch.status, "ok"), gt(schema.productResearch.fetchedAt, new Date(Date.now() - RESEARCH_CACHE_MS))))
      .orderBy(desc(schema.productResearch.fetchedAt)).limit(1);
    if (hit) return { url: norm, ok: true, researchId: hit.id, evidence: hit.evidence as unknown as ProductPageEvidence, error: null, reused: true, review: hit.review as LinkResult["review"] };
  }
  if ((await quotaLeft(o.userId)) <= 0) throw new HttpError(429, `Лимит исследований ссылок — ${RESEARCH_PER_HOUR} в час. Подождите или вставьте данные товара в бриф.`);

  const save = async (status: string, error: string | null, evidence: unknown, finalUrl: string | null) => {
    const [row] = await db().insert(schema.productResearch).values({
      business: o.business, url: norm, finalUrl, evidence: (evidence ?? {}) as Record<string, unknown>, status, error, requestedBy: o.userId,
    }).returning({ id: schema.productResearch.id });
    return row.id;
  };
  try {
    const page = await fetchWeb(norm, { accept: HTML_ACCEPT, maxBytes: 2_000_000 });
    if (!page.ok) {
      const text = `Страница ответила ${page.status}: ${page.status === 404 ? "товар не найден по этой ссылке" : page.status === 403 || page.status === 401 ? "сайт не пускает робота" : "сайт сейчас недоступен"}.`;
      return { url: norm, ok: false, researchId: await save(`http_${page.status}`, text, {}, page.finalUrl), evidence: null, error: text, reused: false, review: "pending" };
    }
    const evidence = parseProductPageEvidence(page.text(), page.finalUrl);
    if (!evidence.title && !evidence.images.length && !evidence.offers.length) {
      const text = "На странице не нашли данных о товаре (название, фото, цену). Вставьте нужное в бриф вручную.";
      return { url: norm, ok: false, researchId: await save("empty", text, {}, page.finalUrl), evidence: null, error: text, reused: false, review: "pending" };
    }
    // Keep the URL the person typed as the source key (the composer cites it); the final URL is stored beside it.
    const ev = { ...evidence, sourceUrl: norm };
    return { url: norm, ok: true, researchId: await save("ok", null, ev, page.finalUrl), evidence: ev, error: null, reused: false, review: "pending" };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    const text = fetchErrorText(e);
    return { url: norm, ok: false, researchId: await save("failed", text, {}, null), evidence: null, error: text, reused: false, review: "pending" };
  }
}

export async function researchLinks(urls: string[], o: { business: Business | null; userId: string | null; fresh?: boolean }): Promise<LinkResult[]> {
  const list = [...new Set(urls)].slice(0, MAX_LINKS_PER_REQUEST);
  const out: LinkResult[] = [];
  for (const u of list) out.push(await researchLink(u, o));
  return out;
}

/** Accept / reject a researched product (the person's review). A rejected source is never given to the composer. */
export async function reviewResearch(id: string, review: "accepted" | "rejected" | "pending") {
  const [row] = await db().update(schema.productResearch).set({ review }).where(eq(schema.productResearch.id, id)).returning({ id: schema.productResearch.id });
  if (!row) throw new UserError("Исследование не найдено: обновите страницу.", 409);
}

/** Evidence of the links of a request: the latest `ok`, not rejected, per url. */
export async function evidenceForRequest(text: string): Promise<ProductPageEvidence[]> {
  const urls = extractUrls(text, MAX_LINKS_PER_REQUEST);
  if (!urls.length) return [];
  const rows = await db().select().from(schema.productResearch)
    .where(and(inArray(schema.productResearch.url, urls), eq(schema.productResearch.status, "ok")))
    .orderBy(desc(schema.productResearch.fetchedAt));
  const seen = new Set<string>(), out: ProductPageEvidence[] = [];
  for (const r of rows) {
    if (seen.has(r.url)) continue;
    seen.add(r.url);
    if (r.review !== "rejected") out.push(r.evidence as unknown as ProductPageEvidence);
  }
  return out;
}
