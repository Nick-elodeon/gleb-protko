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
import { ideaBrief, isYmd, PILLARS, type PillarKey, type Fmt } from "./pure";

type Idea = typeof schema.contentIdeas.$inferSelect;
type S = AuthSession;

const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n);
const USED = new Set(["in_work", "done", "dropped"]);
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
  const cond = [or(inArray(schema.contentIdeas.business, biz.length ? biz : ["polar"]), s.businesses.length > 1 ? isNull(schema.contentIdeas.business) : sql`false`)];
  if (!biz.length) cond.length = 0, cond.push(sql`false`);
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
  if (patch.date !== undefined) {
    const keepTime = cur.plannedAt ? new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(cur.plannedAt) : TIME_DEFAULT;
    set.plannedAt = plannedAtOf(patch.date, patch.time ?? keepTime);
    if (patch.date && cur.status === "new" && patch.status === undefined) set.status = "planned";
    if (!patch.date && cur.status === "planned" && patch.status === undefined) set.status = "new";
  }
  if (patch.status) {
    if (!["new", "planned", "in_work", "done", "dropped"].includes(patch.status)) throw new UserError("Неизвестный статус идеи.");
    set.status = patch.status;
  }
  if (set.status) set.used = USED.has(set.status);
  return withTx(async (tx) => {
    const [row] = await tx.update(schema.contentIdeas).set(set).where(eq(schema.contentIdeas.id, id)).returning();
    await mutate(tx, { entityType: "content_idea", entityId: id, actor: userActor(s.userId), changes: diff(cur as never, row as never, ["title", "format", "pillar", "hook", "cta", "business", "plannedAt", "status"]) });
    return row;
  });
}

export const moveIdea = (s: S, id: string, date: string | null) => updateIdea(s, id, { date });

/** «Убрать»: the idea leaves the plan but can be restored (nothing is lost). */
export const dropIdea = (s: S, id: string) => updateIdea(s, id, { status: "dropped" });
export async function restoreIdea(s: S, id: string) {
  const cur = await getIdea(s, id);
  if (cur.status !== "dropped") return cur;
  return updateIdea(s, id, { status: cur.postId ? "in_work" : cur.plannedAt ? "planned" : "new" });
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

/** Core of «idea → draft post» (also used when a plan is accepted): a manual draft on the idea's day, linked both ways. */
export async function draftFromIdea(idea: Idea, userId: string | null, o: { autoGenerate?: boolean; language?: "lv" | "ru" | "en" } = {}) {
  if (!idea.business) throw new UserError("Сначала выберите бизнес для идеи.", 409);
  if (idea.postId) {
    const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, idea.postId));
    if (post) return { post, created: false as const };
  }
  const brief = ideaBrief({ title: idea.title, hook: idea.hook, cta: idea.cta, details: idea.details });
  const post = await createPost({
    format: idea.format, business: idea.business, brief, userId, language: o.language, autoGenerate: o.autoGenerate === true, scheduledAt: idea.plannedAt ?? null,
  });
  await db().update(schema.posts).set({ ideaId: idea.id, origin: idea.source === "trend" ? "trend" : idea.source === "occasion" ? "occasion" : "plan", pillar: idea.pillar }).where(eq(schema.posts.id, post.id));
  await logEvent(post.id, "from_idea", `Из плана: ${clip(idea.title, 120)}`, userId ?? "system");
  await withTx(async (tx) => {
    await tx.update(schema.contentIdeas).set({ postId: post.id, status: "in_work", used: true, updatedAt: new Date() }).where(eq(schema.contentIdeas.id, idea.id));
    await mutate(tx, { entityType: "content_idea", entityId: idea.id, actor: userActor(userId), changes: { status: [idea.status, "in_work"], postId: [null, post.id] } });
  });
  return { post: { ...post, ideaId: idea.id }, created: true as const };
}

/** Idea → draft post (manual draft, the studio fills it in; `autoGenerate` only when the person asks and AI is on). */
export async function ideaToDraft(s: S, id: string, o: { autoGenerate?: boolean; language?: "lv" | "ru" | "en" } = {}) {
  const idea = await getIdea(s, id);
  if (!idea.business) throw new UserError("Сначала выберите бизнес для идеи.", 409);
  assertContent(s, "content.write", idea.business);
  return draftFromIdea(idea, s.userId, o);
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
  const { runAgent } = await import("@/lib/ai");
  const { contentIdeaWriter, ReplaceOutput } = await import("./agents");
  void contentIdeaWriter;
  const r = await runAgent("content_idea_writer", { type: "content_idea", id }, { ideaId: id, request: request.slice(0, 400) }, userActor(s.userId), { business: cur.business, idempotencyKey: `replace:${id}:${Date.now()}` });
  const history = ((cur.details as { replaced?: unknown[] }).replaced ?? []).slice(-4);
  const prev = { title: cur.title, hook: cur.hook, cta: cur.cta, at: new Date().toISOString() };
  if (r.mode === "ai" && r.output) {
    const o = ReplaceOutput.parse(r.output);
    const idea = await updateIdea(s, id, { title: o.title, hook: o.hook, cta: o.cta, details: { why: o.why, placeholder: false, mode: "ai", replaced: [...history, prev] } });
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
  const idea = await updateIdea(s, id, { title: wish || seed!, hook: wish ? cur.hook : "", details: { placeholder: !wish, mode: "manual", replaced: [...history, prev] } });
  return { idea, mode: "manual", note: r.reasonText };
}

/** What the plan screen needs from an idea (Riga day and time as strings, no Date objects across the client boundary). */
export type IdeaView = { id: string; title: string; format: Fmt; pillar: string; rubric: string | null; status: Idea["status"]; business: Business | null; date: string | null; time: string | null; hook: string; cta: string; postId: string | null; planRunId: string | null; source: string; labItemId: string | null; reason: string | null };
export function ideaView(i: Idea): IdeaView {
  const d = (i.details ?? {}) as Record<string, unknown>;
  const time = i.plannedAt ? new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(i.plannedAt) : null;
  return {
    id: i.id, title: i.title, format: i.format as Fmt, pillar: i.pillar, rubric: typeof d.rubric === "string" ? d.rubric : null, status: i.status, business: i.business, date: ideaDate(i), time,
    hook: i.hook, cta: i.cta, postId: i.postId, planRunId: i.planRunId, source: i.source, labItemId: typeof d.labItemId === "string" ? d.labItemId : null, reason: typeof d.reason === "string" ? d.reason : null,
  };
}
