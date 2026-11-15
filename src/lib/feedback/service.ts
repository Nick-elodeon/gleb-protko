/**
 * Feedback service (wave 4B). Callers pass their transaction and an actor; permission checks are the callers' (`canWriteFeedback`).
 *
 *   submitViaLink(tx, link, {rating, text, publicOk})   a client's rating; a repeated submit updates the same row
 *   createManual(tx, input, actor)                      a rating typed in by a person
 *   setStatus / setTags                                  work on the card
 *   createTaskFor / createIdeaFor / createPostDraftFor   follow-ups; each remembers its object on the row
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, ClientLink, Task } from "../db/schema";
import type { FeedbackRow, FeedbackSource, FeedbackStatus } from "../db/schema/feedback";
import { FEEDBACK_STATUSES } from "../db/schema/feedback";
import { UserError, NotFound } from "../crm/errors";
import { createTask, inWindow } from "../crm/tasks";
import { createIdea } from "../lab";
import { emit, mutate, diff, type Actor, type Tx } from "../mutate";
import { createLink } from "../links";
import { firstName, isLow, STATUS_LABEL } from "./types";

const clip = (s: string, n: number) => s.trim().slice(0, n);
const norm = (s: string | null | undefined) => (s ?? "").replace(/\r\n/g, "\n").trim();

// ------------------------------------------------------------------ the client's link

export type FeedbackRef = { type: "booking" | "order"; id: string };

/** A link `/f/<token>` for a closed visit / a handed-over order. The token is returned once (it goes into the message). */
export async function issueFeedbackLink(tx: Tx, p: { ref: FeedbackRef; contactId: string; business: Business; lang?: "ru" | "lv" | "en"; actor: Actor; now?: Date }) {
  return createLink(tx, {
    purpose: "feedback", ref: p.ref, contactId: p.contactId, business: p.business, lang: p.lang ?? "ru",
    data: { source: p.ref.type === "booking" ? "visit" : "order" }, now: p.now,
  }, p.actor);
}

export type Submit = { rating: number; text?: string; publicOk?: boolean };

/**
 * A client's answer through `/f/<token>`. One row per link: the first submit creates it, every next one replaces rating,
 * text and consent (the form shows the saved values, so «replace» never loses what the client wrote). Returns the row.
 */
export async function submitViaLink(tx: Tx, link: ClientLink, input: Submit, actor: Actor): Promise<FeedbackRow> {
  const F = schema.feedback;
  const rating = Math.round(input.rating);
  if (!(rating >= 1 && rating <= 5)) throw new UserError("Выберите оценку от 1 до 5.");
  const text = clip(input.text ?? "", 2000);
  const publicOk = input.publicOk === true;
  const business = link.business;
  if (!business) throw new NotFound("Нет бизнеса у ссылки");
  const [cur] = await tx.select().from(F).where(eq(F.linkId, link.id)).for("update");
  if (cur) {
    const changed = cur.rating !== rating || norm(cur.text) !== norm(text) || cur.publicOk !== publicOk;
    if (!changed) return cur;
    const submits = cur.submits + 1;
    const reopen = cur.status === "closed";
    const [row] = await tx.update(F).set({
      rating, text, publicOk, submits, updatedAt: new Date(),
      ...(reopen ? { status: "new" as const, handledBy: null, handledAt: null } : {}),
    }).where(eq(F.id, cur.id)).returning();
    await mutate(tx, {
      entityType: "feedback", entityId: row.id, actor,
      changes: { ...diff({ rating: cur.rating, text: cur.text, publicOk: cur.publicOk, status: cur.status }, { rating, text, publicOk, status: row.status }) },
    });
    await emit(tx, "feedback.received", { entity: { type: "feedback", id: row.id }, business, actor, dedupeKey: `feedback.received:${row.id}:${submits}`, data: { feedbackId: row.id, rating, channel: "link", updated: true } });
    return row;
  }
  const source: FeedbackSource = link.refType === "order" ? "order" : "visit";
  const [row] = await tx.insert(F).values({
    business, contactId: link.contactId, source, refType: link.refType, refId: link.refId, linkId: link.id, rating, text, publicOk,
  }).returning();
  await mutate(tx, { entityType: "feedback", entityId: row.id, action: "create", actor, changes: { rating: [null, rating], source: [null, source] } });
  await emit(tx, "feedback.received", { entity: { type: "feedback", id: row.id }, business, actor, dedupeKey: `feedback.received:${row.id}:1`, data: { feedbackId: row.id, rating, channel: "link", updated: false } });
  return row;
}

/** The saved answer behind a link (for the form to show it again). */
export async function feedbackOfLink(linkId: string): Promise<FeedbackRow | null> {
  const [r] = await db().select().from(schema.feedback).where(eq(schema.feedback.linkId, linkId));
  return r ?? null;
}

// ------------------------------------------------------------------ typed in by hand

export type ManualInput = { business: Business; contactId?: string | null; rating: number; text?: string; tags?: string[]; publicOk?: boolean };

export async function createManual(tx: Tx, input: ManualInput, actor: Actor): Promise<FeedbackRow> {
  const rating = Math.round(input.rating);
  if (!(rating >= 1 && rating <= 5)) throw new UserError("Выберите оценку от 1 до 5.");
  const [row] = await tx.insert(schema.feedback).values({
    business: input.business, contactId: input.contactId ?? null, source: "manual", rating, text: clip(input.text ?? "", 2000),
    tags: cleanTags(input.tags ?? []), publicOk: input.publicOk === true, createdBy: actor.kind === "user" ? actor.id ?? null : null,
  }).returning();
  await mutate(tx, { entityType: "feedback", entityId: row.id, action: "create", actor, changes: { rating: [null, rating], source: [null, "manual"] } });
  await emit(tx, "feedback.received", { entity: { type: "feedback", id: row.id }, business: row.business, actor, dedupeKey: `feedback.received:${row.id}:1`, data: { feedbackId: row.id, rating, channel: "manual", updated: false } });
  return row;
}

export const cleanTags = (tags: string[]) => [...new Set(tags.map((t) => t.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 30)).filter(Boolean))].slice(0, 10);

// ------------------------------------------------------------------ work on the card

async function lock(tx: Tx, id: string): Promise<FeedbackRow> {
  const [r] = await tx.select().from(schema.feedback).where(eq(schema.feedback.id, id)).for("update");
  if (!r) throw new NotFound("Отзыв не найден");
  return r;
}

export async function setStatus(tx: Tx, id: string, status: FeedbackStatus, actor: Actor): Promise<FeedbackRow> {
  if (!(FEEDBACK_STATUSES as readonly string[]).includes(status)) throw new UserError("Неизвестный статус.");
  const cur = await lock(tx, id);
  if (cur.status === status) return cur;
  const userId = actor.kind === "user" ? actor.id ?? null : null;
  const [row] = await tx.update(schema.feedback).set({
    status, updatedAt: new Date(), handledBy: status === "new" ? null : userId ?? cur.handledBy, handledAt: status === "new" ? null : new Date(),
  }).where(eq(schema.feedback.id, id)).returning();
  await mutate(tx, { entityType: "feedback", entityId: id, actor, changes: { status: [STATUS_LABEL[cur.status], STATUS_LABEL[status]] } });
  return row;
}

export async function setTags(tx: Tx, id: string, tags: string[], actor: Actor): Promise<FeedbackRow> {
  const cur = await lock(tx, id);
  const next = cleanTags(tags);
  if (JSON.stringify(next) === JSON.stringify(cur.tags)) return cur;
  const [row] = await tx.update(schema.feedback).set({ tags: next, updatedAt: new Date() }).where(eq(schema.feedback.id, id)).returning();
  await mutate(tx, { entityType: "feedback", entityId: id, actor, changes: { tags: [cur.tags, next] } });
  return row;
}

async function contactName(id: string | null): Promise<string> {
  if (!id) return "";
  const [c] = await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, id));
  return c?.name ?? "";
}

const bizName = (b: Business) => (b === "homestory" ? "HomeStory" : "Polar");

/** «Создать задачу» from the card: a task for the person who pressed, linked to the rating; one per rating (the second press returns the first). */
export async function createTaskFor(tx: Tx, id: string, actor: Actor, assigneeId?: string | null): Promise<{ task: Task | null; existing: boolean; taskId: string }> {
  const cur = await lock(tx, id);
  if (cur.taskId) return { task: null, existing: true, taskId: cur.taskId };
  const name = await contactName(cur.contactId);
  const task = await createTask(tx, {
    title: `Разобрать отзыв ${cur.rating}★${name ? `: ${name}` : ""}`.slice(0, 300), business: cur.business, contactId: cur.contactId,
    assigneeId: assigneeId ?? (actor.kind === "user" ? actor.id ?? null : null), subjectType: "feedback", subjectId: cur.id,
    description: cur.text ? `Отзыв: «${cur.text.slice(0, 600)}»` : `Оценка ${cur.rating} из 5 без текста.`, labels: ["feedback"],
    dueAt: await inWindow(new Date()),
  }, actor);
  await tx.update(schema.feedback).set({ taskId: task.id, updatedAt: new Date() }).where(eq(schema.feedback.id, id));
  await mutate(tx, { entityType: "feedback", entityId: id, actor, changes: { taskId: [null, task.id] } });
  return { task, existing: false, taskId: task.id };
}

/** «Идея в лабораторию»: an idea card with the source «отзыв». One per rating. */
export async function createIdeaFor(tx: Tx, id: string, actor: Actor): Promise<{ itemId: string; existing: boolean }> {
  const cur = await lock(tx, id);
  if (cur.labItemId) return { itemId: cur.labItemId, existing: true };
  const name = firstName(await contactName(cur.contactId));
  const title = cur.text ? `Отзыв ${cur.rating}★: ${cur.text.replace(/\s+/g, " ").slice(0, 120)}` : `Отзыв ${cur.rating}★${name ? ` (${name})` : ""}: что улучшить`;
  const idea = await createIdea(tx, {
    title, body: `${cur.text || "Без текста."}\n\nИсточник: отзыв ${cur.rating} из 5, ${bizName(cur.business)}.`,
    business: cur.business, sourceKind: "feedback", sourceRef: `feedback:${cur.id}`,
  }, actor);
  await tx.update(schema.feedback).set({ labItemId: idea.id, updatedAt: new Date() }).where(eq(schema.feedback.id, id));
  await mutate(tx, { entityType: "feedback", entityId: id, actor, changes: { labItemId: [null, idea.id] } });
  return { itemId: idea.id, existing: false };
}

/** The quote of a review for a post: first name only, never a surname or a phone. */
export function quoteCaption(text: string, name: string, business: Business): string {
  const who = firstName(name);
  return `«${text.trim().replace(/\s+/g, " ")}»\n\n— ${who ? `${who}, ` : ""}гость ${bizName(business)}`;
}

/**
 * «Взять в контент»: a draft post with the quote. Only when the client ticked «можно опубликовать отзыв» and wrote a text.
 * The post is a draft: it goes through the usual approval before anything is published. One post per rating.
 */
export async function createPostDraftFor(tx: Tx, id: string, actor: Actor): Promise<{ postId: string; existing: boolean }> {
  const { createPost } = await import("../posts");
  const cur = await lock(tx, id);
  if (cur.postId) return { postId: cur.postId, existing: true };
  if (!cur.publicOk) throw new UserError("Клиент не разрешил публиковать этот отзыв: в контент его брать нельзя.", 403);
  if (!norm(cur.text)) throw new UserError("У отзыва нет текста: цитировать нечего.");
  const name = await contactName(cur.contactId);
  const post = await createPost({
    format: "post", business: cur.business, autoGenerate: false, language: "ru", userId: actor.kind === "user" ? actor.id ?? null : null,
    brief: `Отзыв клиента (разрешил публиковать), оценка ${cur.rating} из 5. Оформить цитатой, без фамилии.`,
  });
  await db().update(schema.posts).set({ caption: quoteCaption(cur.text, name, cur.business) }).where(eq(schema.posts.id, post.id));
  await tx.update(schema.feedback).set({ postId: post.id, updatedAt: new Date() }).where(eq(schema.feedback.id, id));
  await mutate(tx, { entityType: "feedback", entityId: id, actor, changes: { postId: [null, post.id] } });
  return { postId: post.id, existing: false };
}

export { isLow };
