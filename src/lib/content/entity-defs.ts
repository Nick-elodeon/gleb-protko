/**
 * Entity definitions of wave 5 «Контент» (package A): cards that «Решения», comments, history and chips point at.
 * No import of `@/lib/entities` here (circular): `entities.ts` registers them. Packages add fields (labels for the
 * history) to these defs — append only (requests-w5.md §4).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { EntityDef } from "../entities";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const short = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const DATES = { createdAt: { label: "Создано", kind: "date" as const } };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const byId = <T>(table: any) => async (id: string): Promise<T | null> => (UUID.test(id) ? ((await db().select().from(table).where(eq(table.id, id)))[0] as T) ?? null : null);

type Idea = typeof schema.contentIdeas.$inferSelect;
type Version = typeof schema.postVersions.$inferSelect;
type Lesson = typeof schema.designLessons.$inferSelect;
type Trend = typeof schema.trendCards.$inferSelect;
type Plan = typeof schema.planRuns.$inferSelect;
type Delivery = typeof schema.publicationDeliveries.$inferSelect;
type Connection = typeof schema.socialConnections.$inferSelect;
type AdsRun = typeof schema.adsAnalysisRuns.$inferSelect;
type Seo = typeof schema.seoAuditRuns.$inferSelect;
type Knowledge = typeof schema.knowledgeEntries.$inferSelect;
type VideoProj = typeof schema.videoProjects.$inferSelect;

export const contentIdeaEntityDef: EntityDef<Idea> = {
  type: "content_idea", label: "Идея контента",
  href: (id) => `/content/plan?idea=${id}`,
  load: byId<Idea>(schema.contentIdeas),
  business: (r) => r.business,
  title: (r) => short(r.title),
  fields: {
    title: { label: "Идея", editable: true, class: "C0" }, status: { label: "Статус", editable: true, kind: "status" },
    plannedAt: { label: "Дата", editable: true, kind: "date" }, format: { label: "Формат", editable: true }, hook: { label: "Крючок", editable: true, class: "C0" },
    cta: { label: "Призыв", editable: true, class: "C0" }, business: { label: "Бизнес", editable: true }, ...DATES,
  },
};

/** Review 5A: a version has no business column — it takes its post's (before: null = visible to every business). */
type VersionRow = Version & { business: Idea["business"] };
export const postVersionEntityDef: EntityDef<VersionRow> = {
  type: "post_version", label: "Версия поста",
  href: (_id, r) => (r?.postId ? `/content/posts/${r.postId}?version=${r.version}` : "/content/posts"),
  load: async (id) => {
    const v = await byId<Version>(schema.postVersions)(id);
    if (!v) return null;
    const [p] = await db().select({ business: schema.posts.business }).from(schema.posts).where(eq(schema.posts.id, v.postId));
    return p ? { ...v, business: p.business } : null; // a version without its post is not a card
  },
  business: (r) => r.business,
  title: (r) => `Версия ${r.version}`,
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: { caption: { label: "Подпись", class: "C0" }, source: { label: "Источник" }, instruction: { label: "Правка" }, ...DATES },
};

export const designLessonEntityDef: EntityDef<Lesson> = {
  type: "design_lesson", label: "Урок",
  href: (id) => `/content/knowledge?lesson=${id}`,
  load: byId<Lesson>(schema.designLessons),
  business: (r) => r.business,
  title: (r) => short(r.rule),
  fields: { rule: { label: "Правило", editable: true, class: "C1" }, status: { label: "Статус", kind: "status" }, scope: { label: "Охват" }, area: { label: "Область" }, ...DATES },
};

export const trendCardEntityDef: EntityDef<Trend> = {
  type: "trend_card", label: "Тренд",
  href: (id) => `/content/trends?card=${id}`,
  load: byId<Trend>(schema.trendCards),
  business: (r) => r.business,
  title: (r) => short(r.title),
  fields: { title: { label: "Тренд", class: "C0" }, angle: { label: "Угол подачи", editable: true, class: "C0" }, status: { label: "Статус", editable: true, kind: "status" }, expiresAt: { label: "Актуален до", kind: "date" }, ...DATES },
};

export const planRunEntityDef: EntityDef<Plan> = {
  type: "plan_run", label: "Контент-план",
  href: (id) => `/content/plan?run=${id}`,
  load: byId<Plan>(schema.planRuns),
  business: (r) => (r.businesses.length === 1 ? r.businesses[0] : null),
  title: (r) => `План от ${r.createdAt.toISOString().slice(0, 10)}`,
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: { status: { label: "Статус", kind: "status" }, ...DATES },
};

export const deliveryEntityDef: EntityDef<Delivery> = {
  type: "publication_delivery", label: "Публикация",
  href: (_id, r) => (r?.postId ? `/content/posts/${r.postId}` : "/content/queue"),
  load: byId<Delivery>(schema.publicationDeliveries),
  business: (r) => r.business,
  title: (r) => `${r.channel} · ${r.format === "story" ? "сторис" : "лента"}`,
  fields: { status: { label: "Статус", kind: "status" }, scheduledAt: { label: "Время", kind: "date" }, errorCode: { label: "Ошибка" }, permalink: { label: "Ссылка" }, ...DATES },
};

/** Never exposes the token (only status fields are listed and loaded rows are not sent to the client by the registry). */
export const socialConnectionEntityDef: EntityDef<Connection> = {
  type: "social_connection", label: "Подключение",
  href: (id) => `/settings/integrations?connection=${id}`,
  load: byId<Connection>(schema.socialConnections),
  business: (r) => r.business,
  title: (r) => `${r.channel}${r.username ? ` @${r.username}` : ""}`,
  fields: { status: { label: "Статус", kind: "status" }, health: { label: "Состояние" }, tokenExpiresAt: { label: "Токен до", kind: "date" }, business: { label: "Бренд" }, ...DATES },
};

export const adsAnalysisEntityDef: EntityDef<AdsRun> = {
  type: "ads_analysis_run", label: "Анализ рекламы",
  href: (id) => `/ads/analysis?run=${id}`,
  load: byId<AdsRun>(schema.adsAnalysisRuns),
  business: (r) => r.business,
  title: (r) => `Анализ ${r.periodFrom} — ${r.periodTo}`,
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: { status: { label: "Статус", kind: "status" }, progress: { label: "Готово, %" }, ...DATES },
};

export const seoAuditEntityDef: EntityDef<Seo> = {
  type: "seo_audit_run", label: "SEO-аудит",
  href: (id) => `/content/seo?run=${id}`,
  load: byId<Seo>(schema.seoAuditRuns),
  business: (r) => r.business,
  title: (r) => `SEO ${short(r.url, 40)}`,
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: { status: { label: "Статус", kind: "status" }, score: { label: "Оценка" }, url: { label: "Сайт" }, ...DATES },
};

export const knowledgeEntityDef: EntityDef<Knowledge> = {
  type: "knowledge_entry", label: "Знание бренда",
  href: (id) => `/content/knowledge?entry=${id}`,
  load: byId<Knowledge>(schema.knowledgeEntries),
  business: (r) => r.business,
  title: (r) => short(r.title),
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: { title: { label: "Название", editable: true, class: "C1" }, content: { label: "Текст", editable: true, class: "C1" }, status: { label: "Статус", kind: "status" }, ...DATES },
};

export const videoProjectEntityDef: EntityDef<VideoProj> = {
  type: "video_project", label: "Видео-проект",
  href: (id) => `/content/video/${id}`,
  load: byId<VideoProj>(schema.videoProjects),
  business: (r) => r.business,
  title: (r) => short(r.title || "Видео без названия"),
  owners: (r) => ({ createdBy: r.createdBy }),
  fields: {
    title: { label: "Название", editable: true }, status: { label: "Статус", kind: "status" }, version: { label: "Версия монтажа" },
    postId: { label: "Пост" }, exportedVersion: { label: "Версия экспорта" }, exportAssetId: { label: "Файл экспорта" }, ...DATES,
  },
};

export const CONTENT_ENTITY_DEFS = [
  contentIdeaEntityDef, postVersionEntityDef, designLessonEntityDef, trendCardEntityDef, planRunEntityDef, deliveryEntityDef,
  socialConnectionEntityDef, adsAnalysisEntityDef, seoAuditEntityDef, knowledgeEntityDef, videoProjectEntityDef,
] as unknown as EntityDef[];
