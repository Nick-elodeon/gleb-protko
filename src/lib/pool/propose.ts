/**
 * «Фото → пост» (03-spec §10.3 П8, D16). Пачка фото из бота: тишина 10 минут после последнего файла (это решает задача
 * `ai-loop/pool` П5, она же отмечает `material_collections.proposed_at`) → `proposePostFromPool(collectionId)`:
 *
 *   1. гейт пула: только живые фото (state inbox/ready, файл принят, без «особых данных» и возможных детей);
 *   2. `proposeAction` (fn `post.publish`, агент `carousel_composer`): правила владельца, уровень, запись в `ai_proposals`;
 *   3. черновик карусели на этих фото тем же путём, что «Пост из фото» с телефона (`createPostFromPhotos`):
 *      `carousel_composer` со скиллами carousel-assembly и caption-hashtags и правилами владельца (`lessonsFor`);
 *   4. карточка `post.publish` появляется, когда черновик собран и проверки пройдены (`finishPhotoPost`).
 *
 * Одну пачку дважды не предлагаем: ключ `pool:<id>` в `ai_proposals` и `material_collections.post_id`.
 * Здоровье и анамнез Polar сюда не попадают: в факты предложения идут только числа и id.
 */
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import { proposeAction, registerPoolProposer, lessonsFor } from "@/lib/ai/loop";
import { loadSkills } from "@/lib/ai/skills";
import { createPostFromPhotos, instagramState, PHOTO_MAX } from "@/lib/content/photo-post";
import { defaultBusinessFor } from "./collections";
import { proposeVideoFromPool } from "./propose-video";

const C = schema.materialCollections, I = schema.materialCollectionItems, M = schema.materialItems;

export type PoolProposeResult = { postId: string | null; proposalId: string | null; skipped: string | null };

/** Фото пачки, которые можно превратить в пост (порядок как в пачке). */
export async function poolPhotosOf(collectionId: string): Promise<{ assetIds: string[]; skipped: number; businesses: Business[] }> {
  const rows = await db().select({ m: M }).from(I).innerJoin(M, eq(M.id, I.materialId))
    .where(and(eq(I.collectionId, collectionId), isNull(M.deletedAt))).orderBy(asc(I.position), asc(I.createdAt));
  const ok = rows.map((r) => r.m).filter((m) =>
    m.kind === "photo" && m.assetId && (m.state === "inbox" || m.state === "ready") && m.ingestState === "done" && m.sourceState === "live" && !m.sensitive && !m.minorsPossible);
  const assetIds = [...new Set(ok.map((m) => m.assetId!))];
  const alive = assetIds.length ? await db().select({ id: schema.assets.id }).from(schema.assets).where(and(inArray(schema.assets.id, assetIds), isNull(schema.assets.deletedAt))) : [];
  const live = new Set(alive.map((a) => a.id));
  const final = assetIds.filter((id) => live.has(id)).slice(0, PHOTO_MAX);
  const businesses = [...new Set(ok.map((m) => m.business).filter((b): b is Business => !!b))];
  return { assetIds: final, skipped: rows.filter((r) => r.m.kind === "photo").length - final.length, businesses };
}

async function ownerRulesOf(business: Business) {
  const rules = await lessonsFor("carousel_composer", business, "post.publish").catch(() => []);
  return rules.map((r) => r.id);
}

export async function proposePostFromPool(collectionId: string): Promise<PoolProposeResult> {
  const [c] = await db().select().from(C).where(eq(C.id, collectionId));
  if (!c) return { postId: null, proposalId: null, skipped: "Пачка не найдена" };
  // Повторно одну пачку не предлагаем.
  if (c.postId || c.proposalId) return { postId: c.postId, proposalId: c.proposalId, skipped: "Эту пачку уже предлагали" };
  const [done] = await db().select({ id: schema.aiProposals.id, subject: schema.aiProposals.subjectId, type: schema.aiProposals.subjectType })
    .from(schema.aiProposals).where(eq(schema.aiProposals.dedupeKey, `pool:${collectionId}`));
  if (done) return { postId: done.type === "post" ? done.subject : null, proposalId: done.id, skipped: "Эту пачку уже предлагали" };

  const { assetIds, skipped, businesses } = await poolPhotosOf(collectionId);
  if (!assetIds.length) return { postId: null, proposalId: null, skipped: "Нет подходящих фото" };
  // Чьи фото: ответ в боте → бизнес пачки; иначе единственный бизнес файлов; иначе настройка «по умолчанию». Не угадываем.
  const business: Business | null = c.business ?? (businesses.length === 1 ? businesses[0]! : null) ?? (await defaultBusinessFor(null));
  if (!business) return { postId: null, proposalId: null, skipped: "Не ясно, чьи фото: ответьте в боте" };

  const ig = await instagramState(business);
  let skillVersions: Record<string, string> = {};
  try { skillVersions = loadSkills("carousel_composer", business).versions; } catch { /* скиллы не обязательны для записи */ }
  const proposed = await proposeAction({
    agentKey: "carousel_composer", fn: "post.publish", business, subject: { type: "material_collection", id: collectionId }, source: "ai",
    facts: { photos: assetIds.length, skipped, format: "carousel", instagram: ig.connected, handle: ig.handle, origin: "bot" },
    payload: { kind: "post_from_photos", collectionId, assetIds, format: "carousel", origin: "bot" },
    why: `Серия из ${assetIds.length} фото в боте, 10 минут тишины: собрать карусель в стиле бренда.`,
    skillVersions, rulesApplied: await ownerRulesOf(business), risk: "low", reversible: false, dedupeKey: `pool:${collectionId}`,
  });
  // Контур выключен (`ai.loop`) — работаем как «Пост из фото» с телефона, без записи предложения.
  const proposalId = proposed.proposal?.id ?? null;
  if (proposed.proposal && !proposed.created) return { postId: null, proposalId, skipped: "Эту пачку уже предлагали" };
  // Правило владельца или выключенная функция: предложение записано как отменённое, поста нет. Тень: записано, поста нет.
  if (proposed.proposal && proposed.status !== "pending") return { postId: null, proposalId, skipped: proposed.reason ?? "Предложение не показано" };

  const r = await createPostFromPhotos({
    business, assetIds, note: c.note ?? undefined, userId: c.createdBy ?? null, actor: { kind: "system" },
    session: { businesses: [business] }, source: { kind: "pool", collectionId, proposalId },
  });
  return { postId: r.postId, proposalId, skipped: null };
}

/**
 * Пачка из бота: фото → карусель (`proposePostFromPool`), видео → ролик (`proposeVideoFromPool`, очередь монтажа).
 * Смешанная пачка даёт оба предложения; в пачку записывается предложение фото, если оно есть.
 */
export async function proposeFromPool(collectionId: string): Promise<PoolProposeResult> {
  const video = await proposeVideoFromPool(collectionId).catch((e) => { console.error("[pool-propose] video", (e as Error).message); return null; });
  const photos = await proposePostFromPool(collectionId);
  if (photos.postId || photos.proposalId || !video?.proposalId) return photos;
  return { postId: null, proposalId: video.proposalId, skipped: null };
}

/** Подключить сборку к задаче `pool` воркера П5. Вызывается при загрузке модуля. */
registerPoolProposer(proposeFromPool);
