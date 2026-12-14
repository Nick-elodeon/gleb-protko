/**
 * Ideas of the content plan (`content_ideas`): add, edit, move to a day, replace, drop and restore, hand to the studio
 * (draft post) or to the Lab. Every change is audited (`mutate`), permissions are `content.write` + the person's businesses.
 * `used` (wave 2 flag read by the studio list) follows the status: in_work / done / dropped = used.
 */
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { Session as AuthSession } from "@/lib/auth";
import { UserError, NotFound } from "@/lib/crm/errors";
import { mutate, userActor, withTx, diff } from "@/lib/mutate";
import { parseRigaLocal, ymd } from "@/lib/time";
import { createPost, getBrand, logEvent } from "@/lib/posts";
import { createIdea as createLabIdea } from "@/lib/lab/experiments";
import { assertContent, assertScope, inScope } from "./access";
import { notThreadsFeedRow } from "./threads-sql";
import { richIdeaBrief, isYmd, PILLARS, type PillarKey, type Fmt } from "./pure";
import { parseIdeaEngineMeta, type IdeaEngineMeta } from "../ie/schema";
import { queuedMark } from "./idea-queued";
import { reelNeedsMontage } from "@/lib/content/reel-state";
import { topicScore } from "@/lib/pool/topic-match";
import { autoPickPeopleOk, notPanelOutput, notPublishedImport } from "@/lib/pool/published-import";
import { ideaLanguageOf } from "./plan-language";

type Idea = typeof schema.contentIdeas.$inferSelect;
type S = AuthSession;

const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n);
const USED = new Set(["in_work", "done", "dropped"]);
/** The person's own «использована» mark (details.usedManual); the column `used` is this OR a status that implies use. */
export const manualUsed = (details: unknown) => !!details && typeof details === "object" && (details as { usedManual?: unknown }).usedManual === true;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIME_DEFAULT = "12:00";

export type IdeaInput = {
  title: string; format?: Fmt; pillar?: PillarKey; hook?: string; cta?: string; business: Business;
  /** YYYY-MM-DD (Riga) or null */
  date?: string | null; time?: string | null; details?: Record<string, unknown>; source?: string; planRunId?: string | null; status?: Idea["status"];
};

export async function getIdea(s: S, id: string): Promise<Idea> {
  if (!UUID.test(id)) throw new NotFound("Идея не найдена.");
  const [row] = await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.id, id));
  if (!row || !inScope(s, row.business)) throw new NotFound("Идея не найдена.");
  return row;
}

const plannedAtOf = (date: string | null | undefined, time?: string | null): Date | null => {
  if (!date) return null;
  if (!isYmd(date)) throw new UserError("Неверная дата: ожидается ГГГГ-ММ-ДД.");
  return parseRigaLocal(`${date}T${time && /^\d{2}:\d{2}$/.test(time) ? time : TIME_DEFAULT}`);
};
export const ideaDate = (i: Pick<Idea, "plannedAt">) => (i.plannedAt ? ymd(i.plannedAt) : null);

export async function listIdeas(s: S, o: { businesses?: Business[]; statuses?: string[]; from?: Date; to?: Date; q?: string; limit?: number } = {}): Promise<Idea[]> {
  const biz = (o.businesses ?? s.businesses).filter((b) => s.businesses.includes(b));
  const cond = [or(inArray(schema.contentIdeas.business, biz.length ? biz : ["polar"]), /* ideas without a business show only in «Все», not inside one brand */ biz.length > 1 ? isNull(schema.contentIdeas.business) : sql`false`)];
  if (!biz.length) cond.length = 0, cond.push(sql`false`);
  cond.push(notThreadsFeedRow);
  if (o.statuses?.length) cond.push(inArray(schema.contentIdeas.status, o.statuses as Idea["status"][]));
  if (o.from) cond.push(gte(schema.contentIdeas.plannedAt, o.from));
  if (o.to) cond.push(lt(schema.contentIdeas.plannedAt, o.to));
  if (o.q?.trim()) cond.push(sql`(${schema.contentIdeas.title} ilike ${"%" + o.q.trim().replace(/[%_]/g, "") + "%"} or ${schema.contentIdeas.hook} ilike ${"%" + o.q.trim().replace(/[%_]/g, "") + "%"})`);
  return db().select().from(schema.contentIdeas).where(and(...cond)).orderBy(sql`${schema.contentIdeas.plannedAt} asc nulls last`, desc(schema.contentIdeas.createdAt)).limit(o.limit ?? 300);
}

export async function createIdea(s: S, input: IdeaInput): Promise<Idea> {
  assertContent(s, "content.write", input.business);
  assertScope(s, input.business);
  const title = clip(input.title, 200);
  if (!title) throw new UserError("Напишите идею одной строкой.");
  const pillar = input.pillar && PILLARS.includes(input.pillar) ? input.pillar : "experience";
  const plannedAt = plannedAtOf(input.date, input.time);
  return withTx(async (tx) => {
    const [row] = await tx.insert(schema.contentIdeas).values({
      title, format: input.format ?? "post", pillar, hook: clip(input.hook ?? "", 600), cta: clip(input.cta ?? "", 200), business: input.business,
      plannedAt, status: input.status ?? (plannedAt ? "planned" : "new"), details: input.details ?? {}, source: input.source ?? "manual",
      planRunId: input.planRunId ?? null, updatedAt: new Date(),
    }).returning();
    await mutate(tx, { entityType: "content_idea", entityId: row.id, action: "create", actor: userActor(s.userId), changes: { title: [null, row.title], business: [null, row.business] } });
    return row;
  });
}

export type IdeaPatch = Partial<{ title: string; format: Fmt; pillar: PillarKey; hook: string; cta: string; business: Business; date: string | null; time: string | null; status: Idea["status"]; details: Record<string, unknown> }>;

export async function updateIdea(s: S, id: string, patch: IdeaPatch): Promise<Idea> {
  const cur = await getIdea(s, id);
  assertContent(s, "content.write", cur.business);
  if (patch.business) { assertContent(s, "content.write", patch.business); assertScope(s, patch.business); }
  const set: Partial<typeof schema.contentIdeas.$inferInsert> = { updatedAt: new Date() };
  if (patch.title !== undefined) { const t = clip(patch.title, 200); if (!t) throw new UserError("Название идеи не может быть пустым."); set.title = t; }
  if (patch.format) set.format = patch.format;
  if (patch.pillar && PILLARS.includes(patch.pillar)) set.pillar = patch.pillar;
  if (patch.hook !== undefined) set.hook = clip(patch.hook, 600);
  if (patch.cta !== undefined) set.cta = clip(patch.cta, 200);
  if (patch.business) set.business = patch.business;
  if (patch.details) set.details = { ...cur.details, ...patch.details };
  // The analysis described the old words: the plan shows «идея изменилась — разобрать заново» (the scores stay until then).
  const words = (patch.title !== undefined && clip(patch.title, 200) !== cur.title) || (patch.hook !== undefined && clip(patch.hook, 600) !== cur.hook);
  if (words && !patch.details && (cur.details as { ie?: unknown } | null)?.ie) set.details = { ...cur.details, ieStale: true };
  if (patch.date !== undefined) {
    const keepTime = cur.plannedAt ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(cur.plannedAt) : TIME_DEFAULT;
    set.plannedAt = plannedAtOf(patch.date, patch.time ?? keepTime);
    // round 8: a proposal of a plan run (planRunId, «new») stays a proposal when its day changes — only «Взять в план» accepts it
    if (patch.date && cur.status === "new" && !cur.planRunId && patch.status === undefined) set.status = "planned";
    if (!patch.date && cur.status === "planned" && patch.status === undefined) set.status = "new";
  }
  if (patch.status) {
    if (!["new", "planned", "in_work", "done", "dropped"].includes(patch.status)) throw new UserError("Неизвестный статус идеи.");
    set.status = patch.status;
  }
  // a manual «использована» survives status changes: used = the person's mark OR a status that implies use
  if (set.status) set.used = USED.has(set.status) || manualUsed(cur.details);
  return withTx(async (tx) => {
    const [row] = await tx.update(schema.contentIdeas).set(set).where(eq(schema.contentIdeas.id, id)).returning();
    await mutate(tx, { entityType: "content_idea", entityId: id, actor: userActor(s.userId), changes: diff(cur as never, row as never, ["title", "format", "pillar", "hook", "cta", "business", "plannedAt", "status"]) });
    return row;
  });
}

/**
 * Drag on the plan / calendar: a new day (and time). The same rules as the screen (`calendar-move.ts` dragRule): an idea with a post
 * moves with its post (the post is dragged), a Threads text lives in «Лента Threads», a done idea stays where it was; no past days.
 */
export async function moveIdea(s: S, id: string, date: string | null, time?: string | null, timeSet?: boolean): Promise<Idea> {
  const cur = await getIdea(s, id);
  if (cur.source === "threads") throw new UserError("Это текст для Threads: его время меняется в «Ленте Threads».", 409);
  if (cur.postId || cur.status === "in_work") throw new UserError("По идее уже есть пост: перенесите сам пост в календаре.", 409);
  if (cur.status === "done" || cur.status === "dropped") throw new UserError("Эта идея уже не в плане: переносить нечего.", 409);
  if (date && date < ymd(new Date())) throw new UserError("Этот день уже прошёл. Выберите сегодня или позже.", 400);
  if (time !== undefined && time !== null && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new UserError("Неверное время: ожидается ЧЧ:ММ.", 400);
  return updateIdea(s, id, { date, ...(time ? { time } : {}), ...(timeSet !== undefined ? { details: { timeSet } } : {}) });
}

/** «Отметить использованной» / undo: the person's mark only; status and date stay, and a later status change never clears it. */
export async function setIdeaUsed(s: S, id: string, used: boolean): Promise<Idea> {
  const cur = await getIdea(s, id);
  assertContent(s, "content.write", cur.business);
  return withTx(async (tx) => {
    const [row] = await tx.update(schema.contentIdeas)
      .set({ used: used || USED.has(cur.status), details: { ...(cur.details as Record<string, unknown> | null), usedManual: used }, updatedAt: new Date() })
      .where(eq(schema.contentIdeas.id, id)).returning();
    return row;
  });
}

/** «Убрать»: the idea leaves the plan but can be restored (nothing is lost). */
export const dropIdea = (s: S, id: string) => updateIdea(s, id, { status: "dropped" });
export async function restoreIdea(s: S, id: string) {
  const cur = await getIdea(s, id);
  if (cur.status !== "dropped") return cur;
  // round 8: a dropped proposal of a plan that still waits for its decision comes back as a proposal (not straight into the calendar)
  const [run] = cur.planRunId && !cur.postId ? await db().select({ status: schema.planRuns.status }).from(schema.planRuns).where(eq(schema.planRuns.id, cur.planRunId)) : [];
  return updateIdea(s, id, { status: cur.postId ? "in_work" : run?.status === "done" ? "new" : cur.plannedAt ? "planned" : "new" });
}

/** Permanent delete: only a dropped idea without a post. */
export async function deleteIdea(s: S, id: string): Promise<void> {
  const cur = await getIdea(s, id);
  assertContent(s, "content.write", cur.business);
  if (cur.status !== "dropped") throw new UserError("Сначала уберите идею из плана: удалить навсегда можно только убранную.", 409);
  if (cur.postId) throw new UserError("У идеи есть черновик поста: удалять нельзя.", 409);
  await withTx(async (tx) => {
    await tx.delete(schema.contentIdeas).where(eq(schema.contentIdeas.id, id));
    await mutate(tx, { entityType: "content_idea", entityId: id, action: "delete", actor: userActor(s.userId), changes: { title: [cur.title, null] } });
  });
}

type Lang = "lv" | "ru" | "en";

/**
 * Photos / videos of the idea's pool materials (`details.materials.pool_ids`), checked again at draft time: the material is
 * still live, not on hold, not sensitive, no possible minors. Carousel and post take photos; a reel takes its videos first.
 */
export async function ideaAssets(idea: Pick<Idea, "details" | "format" | "business"> & { title?: string; hook?: string }): Promise<string[]> {
  const ids = ((idea.details as { materials?: { pool_ids?: unknown } }).materials?.pool_ids ?? []) as unknown[];
  const mids = ids.filter((x): x is string => typeof x === "string" && UUID.test(x)).slice(0, 10);
  if (!mids.length) return pickPoolFor(idea);
  const M = schema.materialItems;
  const rows = await db().select({ id: M.id, assetId: M.assetId, kind: M.kind, business: M.business }).from(M)
    .innerJoin(schema.assets, eq(schema.assets.id, M.assetId))
    .where(and(inArray(M.id, mids), notPanelOutput(), notPublishedImport(), autoPickPeopleOk(), isNull(M.deletedAt), inArray(M.state, ["inbox", "ready"]), eq(M.sensitive, false), eq(M.minorsPossible, false), eq(M.ingestState, "done")));
  const ordered = mids.map((id) => rows.find((r) => r.id === id)).filter((r): r is (typeof rows)[number] => !!r && !!r.assetId && (!r.business || r.business === idea.business));
  const photos = ordered.filter((r) => r.kind === "photo").map((r) => r.assetId!);
  const videos = ordered.filter((r) => r.kind === "video").map((r) => r.assetId!);
  const list = idea.format === "reel" ? [...videos, ...photos] : photos;
  const chosen = [...new Set(list)].slice(0, idea.format === "carousel" ? 10 : idea.format === "reel" ? 4 : 5);
  // every material the engine chose was filtered out (people, published import…): the pool fallback gets its turn
  return chosen.length ? chosen : pickPoolFor(idea);
}

/**
 * An idea without chosen materials (a plan idea) still gets real footage: the business's own pool items, best word overlap of the
 * AI description with the idea's title and hook, then the newest. A Reel needs a video, so it takes videos first; other formats photos.
 * Same safety filters as chosen materials (not sensitive, no minors, ingested); never another business's items.
 */
async function pickPoolFor(idea: Pick<Idea, "details" | "format" | "business"> & { title?: string; hook?: string }): Promise<string[]> {
  if (!idea.business) return [];
  const M = schema.materialItems;
  const kinds: ("video" | "photo")[] = idea.format === "reel" ? ["video", "photo"] : ["photo"];
  const rows = await db().select({ assetId: M.assetId, kind: M.kind, description: M.description, title: M.title, tags: M.tagsAi, tagsManual: M.tagsManual, at: M.capturedAt, created: M.createdAt }).from(M)
    .innerJoin(schema.assets, eq(schema.assets.id, M.assetId))
    .where(and(eq(M.business, idea.business), notPanelOutput(), isNull(M.deletedAt), inArray(M.state, ["inbox", "ready"]), eq(M.sensitive, false), eq(M.minorsPossible, false), eq(M.ingestState, "done"), inArray(M.kind, kinds), notPublishedImport(),
      // a photo for a public slide: only one a person or the detector marked «без людей» (video footage is the owner's own shoot)
      autoPickPeopleOk()))
    .orderBy(desc(M.createdAt)).limit(300);
  const topic = `${idea.title ?? ""} ${idea.hook ?? ""}`;
  const ranked = rows.filter((r) => r.assetId).map((r, i) => ({ r, fit: topicScore(topic, `${r.title ?? ""} ${r.description ?? ""} ${(r.tags ?? []).join(" ")} ${(r.tagsManual ?? []).join(" ")}`), s: 0 - i / 1000 }))
    .map((x) => ({ ...x, s: x.fit * 10 + x.s })).sort((a, b) => b.s - a.s);
  const videos = ranked.map((x) => x.r).filter((r) => r.kind === "video").map((r) => r.assetId!);
  // a photo is a public picture: only one that fits the topic (an awning for a curtain-cleaning post is worse than no photo; the carousel then draws or stays typographic)
  const photos = ranked.filter((x) => x.r.kind === "photo" && x.fit >= 1).map((x) => x.r.assetId!);
  if (idea.format === "reel") return videos.length ? videos.slice(0, 3) : [];
  return photos.slice(0, idea.format === "carousel" ? 6 : idea.format === "story" ? 3 : 1);
}

/** Footage for an idea by id (used when a linked post has none). */
export async function ideaFootage(ideaId: string): Promise<string[]> {
  const [idea] = await db().select().from(schema.contentIdeas).where(eq(schema.contentIdeas.id, ideaId));
  return idea ? ideaAssets(idea as never) : [];
}

const langOf = (idea: Idea, o?: Lang): Lang | undefined => {
  if (o) return o;
  // an idea without a stored language (manual, trend, occasion, old): by its title — a Russian idea never silently becomes lv
  return ideaLanguageOf(idea.details, idea.title);
};

/**
 * Core of «idea → post» (also used when a plan is accepted and by the job `content-idea-drafts`): a post on the idea's day and time,
 * linked both ways, with the idea's rich brief (angle, hook, scenario/slides/frames, caption draft, CTA, language) and its pool
 * materials. `autoGenerate` (only when the AI is ready): the text is written at once — a carousel through the carousel pipeline
 * (composer → slides → checks), other formats through the post writer. Without it: an empty draft for a person.
 */
export async function draftFromIdea(idea: Idea, userId: string | null, o: { autoGenerate?: boolean; language?: Lang } = {}) {
  if (!idea.business) throw new UserError("Сначала выберите бизнес для идеи.", 409);
  if (idea.source === "threads") throw new UserError("Это пост для Threads: он пишется и одобряется в «Ленте Threads».", 409);
  if (idea.postId) {
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, idea.postId));
    if (post) return { post, created: false as const };
  }
  // The post's language: the person's choice, else the idea's own (auto drafts and old callers pass none). A choice other than the idea's
  // language writes the post in that language: the idea's texts and CTA in the other language are not passed on (richIdeaBrief).
  const language = langOf(idea, o.language);
  const brandCta = language ? ((await getBrand(idea.business).catch(() => null))?.ctas as Record<string, string> | undefined)?.[language] ?? "" : "";
  const brief = richIdeaBrief({ title: idea.title, hook: idea.hook, cta: idea.cta, format: idea.format as Fmt, details: idea.details }, { language: o.language, cta: brandCta });
  const assetIds = await ideaAssets(idea);
  const generate = o.autoGenerate === true;
  const origin = idea.source === "trend" ? "trend" : idea.source === "occasion" ? "occasion" : "plan";
  let post: Awaited<ReturnType<typeof createPost>>;
  if (idea.format === "carousel") {
    const { createCarouselPost } = await import("@/lib/content/carousel/pipeline");
    post = await createCarouselPost({ business: idea.business, request: brief, language, assetIds, ideaId: idea.id, origin, userId, scheduledAt: idea.plannedAt ?? null });
  } else {
    post = await createPost({ format: idea.format, business: idea.business, brief, userId, language, assetIds, autoGenerate: generate, scheduledAt: idea.plannedAt ?? null, ideaId: idea.id, origin, pillar: idea.pillar as never });
  }
  await db().update(schema.posts).set({ ideaId: idea.id, origin, pillar: idea.pillar }).where(eq(schema.posts.id, post.id));
  await logEvent(post.id, "from_idea", `Из плана: ${clip(idea.title, 120)}${assetIds.length ? ` · материалов: ${assetIds.length}` : ""}`, userId ?? "system");
  await withTx(async (tx) => {
    await tx.update(schema.contentIdeas).set({ postId: post.id, status: "in_work", used: true, updatedAt: new Date() }).where(eq(schema.contentIdeas.id, idea.id));
    await mutate(tx, { entityType: "content_idea", entityId: idea.id, actor: userActor(userId), changes: { status: [idea.status, "in_work"], postId: [null, post.id] } });
  });
  if (generate && idea.format === "carousel") {
    const { queueGenerate } = await import("@/lib/content/carousel/pipeline");
    await queueGenerate(post.id, { actorId: userId });
  }
  return { post: { ...post, ideaId: idea.id }, created: true as const, generated: generate };
}

/**
 * The idea ↔ post link both ways and the idea «в работе» — for every path that makes a post FOR a plan idea (studio carousel, realise).
 * Only an idea without a post (or already with this one) is taken; returns false when another post won the idea.
 */
export async function linkIdeaToPost(ideaId: string, postId: string, userId: string | null): Promise<boolean> {
  const [cur] = await db().select({ status: schema.contentIdeas.status, postId: schema.contentIdeas.postId }).from(schema.contentIdeas).where(eq(schema.contentIdeas.id, ideaId));
  if (!cur) return false;
  if (cur.postId && cur.postId !== postId) return false;
  await withTx(async (tx) => {
    // a published idea («Сделано») keeps its status; anything else is in work now
    const status = cur.status === "done" ? "done" : "in_work";
    await tx.update(schema.contentIdeas).set({ postId, status, used: true, updatedAt: new Date() }).where(and(eq(schema.contentIdeas.id, ideaId), or(isNull(schema.contentIdeas.postId), eq(schema.contentIdeas.postId, postId))));
    await tx.update(schema.posts).set({ ideaId }).where(eq(schema.posts.id, postId));
    if (cur.postId !== postId) await mutate(tx, { entityType: "content_idea", entityId: ideaId, actor: userActor(userId), changes: { status: [cur.status, status], postId: [cur.postId, postId] } });
  });
  return true;
}

/** Idea → post. With the AI ready the post is written at once (the person can still edit it); `autoGenerate: false` — an empty draft. */
export async function ideaToDraft(s: S, id: string, o: { autoGenerate?: boolean; language?: Lang } = {}) {
  const idea = await getIdea(s, id);
  if (!idea.business) throw new UserError("Сначала выберите бизнес для идеи.", 409);
  assertContent(s, "content.write", idea.business);
  const { aiReady } = await import("@/lib/ai");
  const autoGenerate = o.autoGenerate ?? (await aiReady().catch(() => false));
  if (!idea.postId) {
    // a double click or the half-hourly job at the same moment must not make two posts from one idea
    const claim = new Date();
    const stale = new Date(claim.getTime() - 10 * 60_000).toISOString();
    const won = await db().update(schema.contentIdeas).set({ details: sql`${schema.contentIdeas.details} || ${JSON.stringify({ draftClaim: claim.toISOString() })}::jsonb` })
      .where(and(eq(schema.contentIdeas.id, id), isNull(schema.contentIdeas.postId),
        sql`(${schema.contentIdeas.details}->>'draftClaim' is null or (${schema.contentIdeas.details}->>'draftClaim')::timestamptz < ${stale}::timestamptz)`))
      .returning({ id: schema.contentIdeas.id });
    if (!won.length) {
      const [now] = await db().select({ postId: schema.contentIdeas.postId }).from(schema.contentIdeas).where(eq(schema.contentIdeas.id, id));
      if (now?.postId) return { ...(await draftFromIdea({ ...idea, postId: now.postId }, s.userId, { ...o, autoGenerate })), postId: now.postId };
      throw new UserError("Пост по этой идее уже создаётся. Подождите минуту и обновите страницу.", 409);
    }
  }
  try {
    const r = await draftFromIdea(idea, s.userId, { ...o, autoGenerate });
    return { ...r, postId: r.post.id };
  } finally {
    await db().update(schema.contentIdeas).set({ details: sql`${schema.contentIdeas.details} - 'draftClaim'` }).where(eq(schema.contentIdeas.id, id));
  }
}

/** Idea → Lab idea (a card with a title; the Lab turns it into a hypothesis). One lab card per idea. */
export async function ideaToLab(s: S, id: string) {
  const idea = await getIdea(s, id);
  assertContent(s, "entity.write", idea.business, "Недостаточно прав: идею в Лабораторию передаёт менеджер.");
  const known = (idea.details as { labItemId?: string }).labItemId;
  if (known) return { labItemId: known, created: false as const };
  const body = [idea.hook, `Формат: ${idea.format}`, idea.cta ? `Призыв: ${idea.cta}` : ""].filter(Boolean).join("\n");
  const item = await withTx(async (tx) => {
    const lab = await createLabIdea(tx, { title: idea.title, body, business: idea.business, sourceKind: "human", sourceRef: `content_idea:${idea.id}` }, userActor(s.userId));
    await tx.update(schema.contentIdeas).set({ details: { ...idea.details, labItemId: lab.id }, updatedAt: new Date() }).where(eq(schema.contentIdeas.id, id));
    await mutate(tx, { entityType: "content_idea", entityId: id, actor: userActor(s.userId), changes: { labItemId: [null, lab.id] } });
    return lab;
  });
  return { labItemId: item.id, created: true as const };
}

/** Brand language for briefs. */
export async function briefLanguage(business: Business): Promise<"lv" | "ru" | "en"> {
  const b = await getBrand(business);
  return (b.defaultLanguages?.[0] ?? "ru") as "lv" | "ru" | "en";
}

// ------------------------------------------------------------------ replace

export type ReplaceResult = { idea: Idea; mode: "ai" | "manual"; note?: string };

/**
 * «Заменить идею»: the same slot, format and rubric get a new angle. With the model: one fresh idea (`content_idea_writer`).
 * Without: the person's own words if they gave a request, otherwise the next unused topic seed of the rubric (a placeholder).
 * Only this idea changes; the previous text is kept in `details.replaced` (undo by hand).
 */
export async function replaceIdea(s: S, id: string, request = ""): Promise<ReplaceResult> {
  const cur = await getIdea(s, id);
  if (!cur.business) throw new UserError("Сначала выберите бизнес для идеи.", 409);
  assertContent(s, "content.write", cur.business);
  if (cur.status === "in_work" || cur.status === "done") throw new UserError("По идее уже идёт работа: заменить её нельзя. Создайте новую идею.", 409);
  const history = ((cur.details as { replaced?: unknown[] }).replaced ?? []).slice(-4);
  const prev = { title: cur.title, hook: cur.hook, cta: cur.cta, at: new Date().toISOString() };
  // A generated idea keeps the runners-up of its slot: the next one is taken without a model call (a person's wish goes to the model).
  const alts = ((cur.details as { alternatives?: unknown[] }).alternatives ?? []).filter((a): a is Record<string, unknown> => !!a && typeof a === "object" && typeof (a as { title?: unknown }).title === "string");
  if (alts.length && !request.trim()) {
    const [next, ...rest] = alts;
    const { title, hook, cta, why, ...more } = next as { title: string; hook?: string; cta?: string; why?: string } & Record<string, unknown>;
    const { loadRubrics } = await import("./plan-data");
    const rub = (await loadRubrics(cur.business)).find((r) => r.key === more.rubric);
    const idea = await updateIdea(s, id, {
      title, hook: hook ?? "", cta: cta ?? "", ...(rub ? { pillar: rub.pillar } : {}),
      details: { ...more, why: why ?? "", placeholder: false, mode: "ai", alternatives: rest, replaced: [...history, prev], ie: null, ieStale: null, pickedBy: null },
    });
    return { idea, mode: "ai", note: "Взята запасная идея этого слота — без нового запроса к ИИ." };
  }
  const { runAgent } = await import("@/lib/ai");
  const { contentIdeaWriter, ReplaceOutput } = await import("./agents");
  void contentIdeaWriter;
  const r = await runAgent("content_idea_writer", { type: "content_idea", id }, { ideaId: id, request: request.slice(0, 400) }, userActor(s.userId), { business: cur.business, idempotencyKey: `replace:${id}:${Date.now()}` });
  // The generated plan of the old idea (scenario, caption draft, materials) does not describe the new one.
  const stale = { angle: null, format_plan: null, caption_draft: null, hook_type: null, evidence_refs: [], materials: null, self_scores: null, alternatives: [], ie: null, ieStale: null, pickedBy: null };
  if (r.mode === "ai" && r.output) {
    const o = ReplaceOutput.parse(r.output);
    const idea = await updateIdea(s, id, { title: o.title, hook: o.hook, cta: o.cta, details: { ...stale, why: o.why, placeholder: false, mode: "ai", replaced: [...history, prev] } });
    return { idea, mode: "ai" };
  }
  const { loadRubrics } = await import("./plan-data");
  const rubrics = await loadRubrics(cur.business);
  const key = (cur.details as { rubric?: string }).rubric;
  const rub = rubrics.find((x) => x.key === key) ?? rubrics.find((x) => x.pillar === cur.pillar) ?? rubrics[0];
  const used = new Set((await db().select({ t: schema.contentIdeas.title }).from(schema.contentIdeas).where(and(eq(schema.contentIdeas.business, cur.business), sql`${schema.contentIdeas.status} <> 'dropped'`))).map((x) => x.t.toLowerCase().trim()));
  const wish = request.trim();
  const seed = rub?.topics.find((t) => !used.has(t.toLowerCase().trim()));
  if (!wish && !seed) throw new UserError("ИИ сейчас недоступен, а заготовки рубрики закончились. Напишите идею своими словами.", 409);
  const idea = await updateIdea(s, id, { title: wish || seed!, hook: wish ? cur.hook : "", details: { ...stale, placeholder: !wish, mode: "manual", replaced: [...history, prev] } });
  return { idea, mode: "manual", note: r.reasonText };
}

/** What the plan screen needs from an idea (Riga day and time as strings, no Date objects across the client boundary). */
export type IdeaView = {
  id: string; title: string; format: Fmt; pillar: string; rubric: string | null; status: Idea["status"]; business: Business | null; date: string | null; time: string | null; hook: string; cta: string; postId: string | null; planRunId: string | null; source: string; labItemId: string | null; reason: string | null; postStatus?: string | null;
  /** Language of the idea's texts (`details.language`); null for an idea without it (the post then follows the brand). */
  language?: "lv" | "ru" | "en" | null;
  /** Idea engine (unified plan): analysis, three scores and channels; null for ideas made before it (they render as before). */
  ie?: IdeaEngineMeta | null;
  /** leader-rework | leader-similar and the leader's own idea. */
  lineage?: string | null; parentIdeaId?: string | null;
  /** A Threads post (source `threads`): what the Threads week keeps in `details.threads`. */
  threads?: { kind: string; text: string; topicTag: string; pollOptions?: string[]; photoBrief?: string; replyIdea?: string; weekStart: string; planKey?: string; slot?: string; ideaId?: string } | null;
  /** A6: «Разобрать идею» in work (ISO time it was asked), the last failure, the words changed after the analysis. */
  ieQueued?: string | null; ieError?: string | null; ieStale?: boolean;
  /** «Отметить использованной» (plan list): the idea was taken into work by hand; the column the status also feeds. */
  used?: boolean;
  /** «Реализовать»: in work / draft ready / published / failed, and where «Открыть» leads (realise.ts); absent = nothing made yet */
  realise?: import("./realise-pure").RealiseState | null;
};
/** Views plus the linked post's status (one query), so the plan card says "ready / scheduled / published" instead of a bare "draft". */
export async function ideaViewsWithPosts(ideas: Idea[]): Promise<IdeaView[]> {
  const ids = ideas.map((i) => i.postId).filter((x): x is string => !!x);
  const rows = ids.length ? await db().select({ id: schema.posts.id, status: schema.posts.status, format: schema.posts.format, videoOptions: schema.posts.videoOptions, quality: schema.posts.quality }).from(schema.posts).where(inArray(schema.posts.id, ids)) : [];
  // a Reels that is only the trimmed source footage says «needs_montage», never «draft» / «ready» (reel-state.ts)
  // a finished carousel with an open stop-check is not «waiting for approval»: no card exists until the check is fixed (needs_fix)
  const stopped = (r: (typeof rows)[number]) => r.format === "carousel" && r.status === "ready" && (r.quality as { pass?: boolean } | null)?.pass === false;
  const byId = new Map(rows.map((r) => [r.id, reelNeedsMontage(r) ? "needs_montage" : stopped(r) ? "needs_fix" : (r.status as string)]));
  // «Реализовать»: the one state of each idea that has a draft or a running build (a finished Reels build is linked on the way)
  const states = ideas.some((i) => i.postId || (i.details as { realise?: unknown } | null)?.realise) ? await (await import("./realise")).realiseStates(ideas).catch(() => new Map()) : new Map();
  return ideas.map((i) => ({ ...ideaView(i), postStatus: i.postId ? byId.get(i.postId) ?? null : null, realise: states.get(i.id) ?? null }));
}
export function ideaView(i: Idea): IdeaView {
  const d = (i.details ?? {}) as Record<string, unknown>;
  const time = i.plannedAt ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(i.plannedAt) : null;
  return {
    id: i.id, title: i.title, format: i.format as Fmt, pillar: i.pillar, rubric: typeof d.rubric === "string" ? d.rubric : null, status: i.status, business: i.business, date: ideaDate(i), time,
    hook: i.hook, cta: i.cta, postId: i.postId, planRunId: i.planRunId, source: i.source, labItemId: typeof d.labItemId === "string" ? d.labItemId : null, reason: typeof d.reason === "string" ? d.reason : null,
    language: d.language === "lv" || d.language === "ru" || d.language === "en" ? d.language : null,
    used: i.used === true, ie: parseIdeaEngineMeta(d), ieQueued: queuedMark(d)?.at ?? null, ieError: typeof d.ieError === "string" ? d.ieError : null, ieStale: d.ieStale === true, lineage: i.lineage ?? null, parentIdeaId: i.parentIdeaId ?? null, threads: threadsOf(i.source, d.threads),
  };
}
function threadsOf(source: string, raw: unknown): IdeaView["threads"] {
  if (source !== "threads" || !raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const str = (k: string) => (typeof t[k] === "string" ? (t[k] as string) : undefined);
  return {
    kind: str("kind") ?? "question", text: str("text") ?? "", topicTag: str("topicTag") ?? "", weekStart: str("weekStart") ?? "",
    ...(Array.isArray(t.pollOptions) ? { pollOptions: t.pollOptions.filter((x): x is string => typeof x === "string") } : {}),
    ...(str("photoBrief") ? { photoBrief: str("photoBrief") } : {}), ...(str("replyIdea") ? { replyIdea: str("replyIdea") } : {}),
    ...(str("planKey") ? { planKey: str("planKey") } : {}), ...(str("slot") ? { slot: str("slot") } : {}), ...(str("ideaId") ? { ideaId: str("ideaId") } : {}),
  };
}
