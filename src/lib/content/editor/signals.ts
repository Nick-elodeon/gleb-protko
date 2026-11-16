/**
 * Design learning (package C, rows 36–41; SOCIAL-ASSIST-PORT F14). Raw material: a person's 👍/👎 with reasons on a slide, an
 * approval (plus), a request for changes (minus), what was changed in the layer editor (weak, free signals). After ≥3 similar
 * signals of ONE brand the code writes a lesson CANDIDATE and asks the owner («Решения», `content.lesson`); only an approved lesson
 * enters the next carousel briefs (composer: `activeLessons`, same business only; sharing between the two brands is off unless
 * `content.shared_lessons` and `brand.share_design` on both). No model is involved anywhere here.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Approval, Business } from "@/lib/db/schema";
import { requestApproval } from "@/lib/approvals";
import { deliverMany } from "@/lib/notify";
import { withTx, mutate, type Actor } from "@/lib/mutate";
import { UserError } from "@/lib/crm/errors";
import type { SlideLayout } from "@/lib/content-core/carousel-layout";
import { brandRowId } from "@/lib/content/carousel/brand";

export const SIGNAL_REASONS = ["hard-to-read", "stripes", "stock-look", "product-distorted", "too-much-text", "wrong-colours", "dull", "wrong-font", "overlap", "other"] as const;
export type SignalReason = (typeof SIGNAL_REASONS)[number];
export const REASON_LABEL: Record<SignalReason, string> = {
  "hard-to-read": "Плохо читается", stripes: "Полосы или рамки", "stock-look": "Как «сток»", "product-distorted": "Товар искажён или обрезан", "too-much-text": "Много текста",
  "wrong-colours": "Не те цвета", dull: "Скучно или сухо", "wrong-font": "Не тот шрифт", overlap: "Элементы наезжают", other: "Другое",
};
/** The lesson the code proposes for a reason. Observations about THIS brand, phrased as rules for the next carousels. */
export const REASON_RULE: Record<Exclude<SignalReason, "other">, string> = {
  "hard-to-read": "Текст на слайдах должен хорошо читаться: крупный шрифт, контрастный цвет, при фотографии на фоне — затемнение под текстом.",
  stripes: "Не добавлять на слайды полосы и рамки: чистый фон без лишних линий.",
  "stock-look": "Картинки без «стокового» вида: живая сцена в духе бренда, без постановочных улыбок и пустых офисных кадров.",
  "product-distorted": "Товар на слайде показывать целиком, без обрезки и искажения пропорций.",
  "too-much-text": "Меньше текста на слайде: короткий заголовок и одна мысль на слайд.",
  "wrong-colours": "Держаться цветов бренда: не вводить на слайдах посторонние цвета.",
  dull: "Слайды должны выглядеть живее: яркий акцент, контрастный заголовок, не «сухой» шаблон.",
  "wrong-font": "Не менять шрифт бренда на слайдах и не смешивать больше двух шрифтов.",
  overlap: "Следить, чтобы тексты, плашки и логотип не наезжали друг на друга.",
};
export const CANDIDATE_THRESHOLD = 3;
const WINDOW_DAYS = 120;

export const ratingInput = z.object({
  slide: z.number().int().min(1).max(20),
  version: z.number().int().min(1).max(10000).optional(),
  sentiment: z.enum(["good", "bad"]),
  reasons: z.array(z.enum(SIGNAL_REASONS)).max(SIGNAL_REASONS.length).default([]),
  comment: z.string().trim().max(500).optional(),
}).strict();
export type RatingInput = z.infer<typeof ratingInput>;

const S = () => schema.postSlideSignals;

async function postOf(postId: string) {
  const [p] = await db().select({ business: schema.posts.business, v: schema.posts.currentVersion, format: schema.posts.format }).from(schema.posts).where(eq(schema.posts.id, postId));
  if (!p) throw new UserError("Пост не найден.", 409);
  return p;
}

/** 👍 / 👎 on one slide. A repeat rating of the same slide and version by the same person replaces the earlier one. */
export async function rateSlide(postId: string, input: unknown, actor: Actor): Promise<{ lessons: string[] }> {
  const r = ratingInput.parse(input);
  const p = await postOf(postId);
  const version = r.version ?? p.v;
  await withTx(async (tx) => {
    if (actor.id) await tx.delete(S()).where(and(eq(S().postId, postId), eq(S().slide, r.slide), eq(S().version, version), eq(S().kind, "rating"), eq(S().createdBy, actor.id)));
    await tx.insert(S()).values({
      postId, version, slide: r.slide, business: p.business, kind: "rating", score: r.sentiment === "good" ? 1 : -1,
      reasons: r.sentiment === "bad" ? r.reasons : [], comment: r.comment ?? null, createdBy: actor.id ?? null,
    });
  });
  return { lessons: await proposeLessons(p.business) };
}

export async function ratingsOf(postId: string, version: number, userId: string | null) {
  const rows = await db().select().from(S()).where(and(eq(S().postId, postId), eq(S().version, version), eq(S().kind, "rating"))).orderBy(desc(S().createdAt));
  return rows.filter((r) => !userId || r.createdBy === userId).map((r) => ({ slide: r.slide!, sentiment: r.score > 0 ? "good" : "bad", reasons: r.reasons, comment: r.comment }));
}

/** Approval = plus for the whole post; a request for changes = minus for the slide (or the post). Never throws into the caller. */
export async function recordApproval(postId: string, userId: string | null): Promise<void> {
  try {
    const p = await postOf(postId);
    if (!p.v) return;
    const [ex] = await db().select({ id: S().id }).from(S()).where(and(eq(S().postId, postId), eq(S().version, p.v), eq(S().kind, "approve"))).limit(1);
    if (ex) return;
    await db().insert(S()).values({ postId, version: p.v, slide: null, business: p.business, kind: "approve", score: 1, createdBy: userId });
  } catch { /* a signal must never block an approval */ }
}
export async function recordRevision(postId: string, slide: number | null, instruction: string, userId: string | null): Promise<void> {
  try {
    const p = await postOf(postId);
    if (!p.v) return;
    await db().insert(S()).values({ postId, version: p.v, slide, business: p.business, kind: "revise", score: -1, comment: instruction.slice(0, 500), createdBy: userId });
  } catch { /* see above */ }
}

// ------------------------------------------------------------------ editor tweaks

/** What a person changed on a slide, as short tags like `headline:size-down` (weak, free signals). */
export function layoutChangeTags(before: SlideLayout, after: SlideLayout): string[] {
  const tags: string[] = [];
  const ids = new Set([...before.elements.map((e) => e.id), ...after.elements.map((e) => e.id)]);
  for (const id of ids) {
    const a = before.elements.find((e) => e.id === id), b = after.elements.find((e) => e.id === id);
    if (!a || !b) { tags.push(`${id}:${a ? "removed" : "added"}`); continue; }
    if (Boolean(a.hidden) !== Boolean(b.hidden)) tags.push(`${id}:${b.hidden ? "hidden" : "shown"}`);
    if (a.kind === "text" && b.kind === "text") {
      if (b.fontSize < a.fontSize) tags.push(`${id}:size-down`); else if (b.fontSize > a.fontSize) tags.push(`${id}:size-up`);
      if (a.fill !== b.fill) tags.push(`${id}:recolored`);
      if (a.fontFamily !== b.fontFamily) tags.push(`${id}:font`);
    }
  }
  if (before.background.zoom !== after.background.zoom || before.background.focusX !== after.background.focusX || before.background.focusY !== after.background.focusY) tags.push("background:cropped");
  return tags.slice(0, 20);
}

export async function recordEditorTweaks(o: { postId: string; version: number; business: Business; slide: number; before: SlideLayout; after: SlideLayout; userId: string | null; scale?: number }): Promise<void> {
  try {
    const tags = layoutChangeTags(o.before, o.after);
    if (!tags.length) return;
    await db().insert(S()).values({ postId: o.postId, version: o.version, slide: o.slide, business: o.business, kind: "editor_tweak", score: 0, data: { tags, ...(o.scale ? { titleScale: o.scale } : {}) }, createdBy: o.userId });
    await proposeLessons(o.business);
  } catch { /* weak signal */ }
}

// ------------------------------------------------------------------ candidates

type Candidate = { key: string; rule: string; reason?: SignalReason; count: number; pref?: { titleScale: number }; tag?: string };

async function findCandidates(business: Business): Promise<Candidate[]> {
  const since = new Date(Date.now() - WINDOW_DAYS * 86400_000);
  const rows = await db().select().from(S()).where(and(eq(S().business, business), gte(S().createdAt, since)));
  const out: Candidate[] = [];
  const byReason = new Map<SignalReason, number>();
  for (const r of rows) if (r.kind === "rating" && r.score < 0) for (const x of new Set(r.reasons)) if (x !== "other" && x in REASON_RULE) byReason.set(x as SignalReason, (byReason.get(x as SignalReason) ?? 0) + 1);
  for (const [reason, n] of byReason) if (n >= CANDIDATE_THRESHOLD) out.push({ key: `reason:${reason}`, rule: REASON_RULE[reason as Exclude<SignalReason, "other">], reason, count: n });
  const tagCount = new Map<string, number>();
  for (const r of rows) if (r.kind === "editor_tweak") for (const t of new Set(((r.data as { tags?: string[] } | null)?.tags) ?? [])) tagCount.set(t, (tagCount.get(t) ?? 0) + 1);
  if ((tagCount.get("headline:size-down") ?? 0) >= CANDIDATE_THRESHOLD) out.push({ key: "tweak:headline:size-down", rule: "Заголовки на слайдах этого бренда лучше делать мельче: люди уменьшают их при каждой правке.", count: tagCount.get("headline:size-down")!, tag: "headline:size-down", pref: { titleScale: 0.9 } });
  if ((tagCount.get("headline:size-up") ?? 0) >= CANDIDATE_THRESHOLD) out.push({ key: "tweak:headline:size-up", rule: "Заголовки на слайдах этого бренда лучше делать крупнее: люди увеличивают их при каждой правке.", count: tagCount.get("headline:size-up")!, tag: "headline:size-up", pref: { titleScale: 1.1 } });
  return out;
}

/** Write the lesson candidates that are due (≥3 similar signals) and put each into «Решения». Returns the new lesson ids. */
export async function proposeLessons(business: Business): Promise<string[]> {
  const created: string[] = [];
  await sweepRejected(business);
  for (const c of await findCandidates(business)) {
    const dedupeKey = `content.lesson:design:${business}:${c.key}`;
    const ids = await withTx(async (tx) => {
      // One lesson per brand and reason, whatever its status: an archived lesson means the owner said no.
      const [ex] = await tx.select({ id: schema.designLessons.id }).from(schema.designLessons)
        .where(and(eq(schema.designLessons.business, business), eq(schema.designLessons.area, "design"), sql`${schema.designLessons.evidence}->>'key' = ${c.key}`)).limit(1);
      if (ex) return null;
      const [row] = await tx.insert(schema.designLessons).values({
        business, scope: "brand", area: "design", rule: c.rule, signalCount: c.count, status: "candidate",
        evidence: { key: c.key, source: "design_signals", signals: c.count, ...(c.reason ? { reason: c.reason } : {}), ...(c.pref ? { pref: c.pref, tag: c.tag } : {}) },
      }).returning();
      const ap = await requestApproval(tx, {
        kind: "content.lesson", entity: { type: "design_lesson", id: row!.id }, business, title: `Урок дизайна: ${c.rule.slice(0, 80)}`, summary: c.rule,
        payload: { lessonId: row!.id, source: "design_signals" }, preview: { "Правило": c.rule, "Сигналов": String(c.count), "Откуда": c.reason ? `оценки слайдов: «${REASON_LABEL[c.reason]}»` : "правки в редакторе слайда" },
        checks: [{ label: `Не меньше ${CANDIDATE_THRESHOLD} похожих сигналов этого бренда`, ok: true }, { label: "Урок войдёт в задание только для этого бренда", ok: true }],
        risk: "low", reversible: true, requestedBy: null, dedupeKey, notify: true,
      });
      await tx.update(schema.designLessons).set({ approvalId: ap.id }).where(eq(schema.designLessons.id, row!.id));
      return { id: row!.id, notes: ap.notificationIds };
    });
    if (ids) { created.push(ids.id); await deliverMany(ids.notes).catch(() => undefined); }
  }
  return created;
}

// ------------------------------------------------------------------ activation (called from the `content.lesson` kind)

/** `content.lesson` approved for a DESIGN lesson: activate it; a layout preference (`titleScale`) goes into the brand's typography. */
export async function activateDesignLesson(a: Approval): Promise<boolean> {
  const id = (a.payload as { lessonId?: string }).lessonId ?? a.entityId;
  if (!id) return false;
  const [l] = await db().select().from(schema.designLessons).where(eq(schema.designLessons.id, id));
  if (!l || l.area !== "design") return false;
  if (l.status !== "candidate") return true;
  const pref = (l.evidence as { pref?: { titleScale?: number } }).pref;
  await withTx(async (tx) => {
    await tx.update(schema.designLessons).set({ status: "active", updatedAt: new Date() }).where(and(eq(schema.designLessons.id, id), eq(schema.designLessons.status, "candidate")));
    if (pref?.titleScale && l.business) {
      const [b] = await tx.select({ t: schema.brand.typography }).from(schema.brand).where(eq(schema.brand.id, brandRowId(l.business)));
      const before = (b?.t ?? {}) as Record<string, unknown>;
      await tx.update(schema.brand).set({ typography: { ...before, titleScale: pref.titleScale }, updatedAt: new Date() }).where(eq(schema.brand.id, brandRowId(l.business)));
      await mutate(tx, { entityType: "brand", entityId: String(brandRowId(l.business)), actor: { kind: "system" }, changes: { "масштаб заголовка": [before.titleScale ?? null, pref.titleScale] } });
    }
  });
  return true;
}

export async function archiveLesson(id: string, business: Business, actor: Actor): Promise<void> {
  const [l] = await db().select().from(schema.designLessons).where(and(eq(schema.designLessons.id, id), eq(schema.designLessons.business, business)));
  if (!l) throw new UserError("Урок не найден у этого бренда.", 409);
  if (l.status === "archived") return;
  await withTx(async (tx) => {
    await tx.update(schema.designLessons).set({ status: "archived", updatedAt: new Date() }).where(eq(schema.designLessons.id, id));
    const pref = (l.evidence as { pref?: { titleScale?: number } }).pref;
    if (pref?.titleScale && l.status === "active") {
      const [b] = await tx.select({ t: schema.brand.typography }).from(schema.brand).where(eq(schema.brand.id, brandRowId(business)));
      const t = { ...((b?.t ?? {}) as Record<string, unknown>) }; delete t.titleScale;
      await tx.update(schema.brand).set({ typography: t }).where(eq(schema.brand.id, brandRowId(business)));
    }
    await mutate(tx, { entityType: "design_lesson", entityId: id, actor, changes: { статус: [l.status, "archived"] } });
  });
}

/** A candidate whose card the owner rejected is archived: the brand does not get asked about it again. */
export async function sweepRejected(business: Business): Promise<void> {
  await db().execute(sql`update design_lessons l set status = 'archived', updated_at = now() from approvals a
    where l.approval_id = a.id and a.status = 'rejected' and l.status = 'candidate' and l.business = ${business} and l.area = 'design'`);
}

export async function lessonsOf(business: Business) {
  await sweepRejected(business);
  return db().select({ id: schema.designLessons.id, rule: schema.designLessons.rule, status: schema.designLessons.status, signalCount: schema.designLessons.signalCount, approvalId: schema.designLessons.approvalId, area: schema.designLessons.area })
    .from(schema.designLessons).where(and(eq(schema.designLessons.business, business), inArray(schema.designLessons.status, ["candidate", "active"]))).orderBy(desc(schema.designLessons.updatedAt)).limit(40);
}
