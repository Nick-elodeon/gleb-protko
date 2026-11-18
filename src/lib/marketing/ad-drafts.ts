/**
 * Ad copy drafts «для объявления» (M6-8): from a studio post, the copy of an ad (headline, text, call to action) and the landing link with
 * the UTM template of `08` §2.1. Never sent to a cabinet: the person copies it into Ads Manager / Google Ads by hand. On every save:
 *   - the linter of texts (`11` §5.4: health promises for Polar, language, prices) and of the campaign name (states, non-neutral offer);
 *   - the paid-ads gate of the materials (`photo_paid_ads` of every visible person, M0-13): a draft with a blocked material is «не готов».
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { AdCreativeDraft } from "../db/schema/tracking";
import { HttpError, type Session } from "../auth";
import { can, assertCan } from "../auth/can";
import { loadFeatureFlags } from "../auth/flags";
import { mutate, userActor, withTx } from "../mutate";
import { lintName, lintText, summarize } from "./creative/lint";
import { checkMaterials, postMaterialIds } from "../pool/consent";
import { namingOk } from "../tracking/capture";

export type DraftInput = { postId: string; platform: "meta" | "google"; headline?: string; primaryText?: string; cta?: string; landingBase: string; campaignName: string; contentSlug?: string };

/** Landing URL + UTM + our gp_* ids by the platform's macros (`08` §2.1). Only https; the query of the base is dropped (no personal data). */
export function landingWithUtm(base: string, platform: "meta" | "google", campaign: string, content: string): string {
  let u: URL;
  try { u = new URL(base); } catch { throw new HttpError(422, "Адрес страницы указан неверно."); }
  if (u.protocol !== "https:") throw new HttpError(422, "Страница должна открываться по https://.");
  const q = platform === "meta"
    ? `utm_source=meta&utm_medium=paid_social&utm_campaign=${encodeURIComponent(campaign)}&utm_content=${encodeURIComponent(content)}&gp_c={{campaign.id}}&gp_as={{adset.id}}&gp_ad={{ad.id}}`
    : `utm_source=google&utm_medium=cpc&utm_campaign=${encodeURIComponent(campaign)}&utm_content=${encodeURIComponent(content)}&utm_term={keyword}&gp_c={campaignid}&gp_as={adgroupid}&gp_ad={creative}`;
  return `${u.origin}${u.pathname}?${q}`;
}

async function assertOn(s: Session, business: Business) {
  if ((await loadFeatureFlags())["content.ad_drafts"] !== true) throw new HttpError(404, "Черновики объявлений выключены.");
  assertCan(s, "content.write", { business, type: "post" }, "Черновики объявлений делает команда этого бизнеса.");
}

export async function saveAdDraft(s: Session, i: DraftInput, draftId?: string): Promise<AdCreativeDraft> {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, i.postId));
  if (!post) throw new HttpError(404, "Пост не найден.");
  await assertOn(s, post.business);
  const campaign = i.campaignName.trim().toLowerCase();
  const slug = (i.contentSlug ?? `post_${post.id.slice(0, 8)}`).toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 40);
  const primaryText = (i.primaryText ?? post.caption).slice(0, 2000);
  const headline = (i.headline ?? "").slice(0, 120);
  const findings = [
    ...lintText({ business: post.business, text: [headline, primaryText].filter(Boolean).join("\n") }),
    ...lintName("campaign", campaign.replace(/_/g, " ")),
  ];
  const materials = await postMaterialIds(post.id);
  const gate = await checkMaterials(materials, "paid_ads");
  const blockedMaterials = gate.filter((g) => !g.outcome.ok).map((g) => ({ id: g.id, text: g.outcome.ok ? "" : g.outcome.text }));
  const sum = summarize(findings);
  const lint = { ...sum, findings: findings.slice(0, 20).map((f) => ({ code: f.code, level: f.level, message: f.message })), naming: namingOk(campaign), blockedMaterials, checkedAt: new Date().toISOString() };
  const ready = sum.block === 0 && blockedMaterials.length === 0 && namingOk(campaign) === true;
  const values = {
    business: post.business, postId: post.id, platform: i.platform, language: post.language, headline, primaryText, cta: (i.cta ?? "").slice(0, 40),
    landingUrl: landingWithUtm(i.landingBase, i.platform, campaign, slug), campaignName: campaign, materialIds: materials, lint,
    status: (ready ? "ready" : "draft") as "ready" | "draft", updatedAt: new Date(),
  };
  return withTx(async (tx) => {
    const [row] = draftId
      ? await tx.update(schema.adCreativeDrafts).set(values).where(and(eq(schema.adCreativeDrafts.id, draftId), eq(schema.adCreativeDrafts.business, post.business))).returning()
      : await tx.insert(schema.adCreativeDrafts).values({ ...values, createdBy: s.userId }).returning();
    if (!row) throw new HttpError(404, "Черновик не найден.");
    await mutate(tx, { entityType: "ad_creative_draft", entityId: row.id, action: draftId ? "update" : "create", actor: userActor(s.userId), changes: { status: [null, row.status], post: [null, row.postId] } });
    return row;
  });
}

export async function listAdDrafts(s: Session, businesses: Business[], limit = 20): Promise<AdCreativeDraft[]> {
  const mine = businesses.filter((b) => can(s, "content.write", { business: b, type: "post" }));
  if (!mine.length) return [];
  return db().select().from(schema.adCreativeDrafts).where(and(inArray(schema.adCreativeDrafts.business, mine), inArray(schema.adCreativeDrafts.status, ["draft", "ready"]))).orderBy(desc(schema.adCreativeDrafts.updatedAt)).limit(limit);
}

export async function archiveAdDraft(s: Session, id: string): Promise<void> {
  const [d] = await db().select().from(schema.adCreativeDrafts).where(eq(schema.adCreativeDrafts.id, id));
  if (!d) throw new HttpError(404, "Черновик не найден.");
  await assertOn(s, d.business);
  await db().update(schema.adCreativeDrafts).set({ status: "archived", updatedAt: new Date() }).where(eq(schema.adCreativeDrafts.id, id));
}
