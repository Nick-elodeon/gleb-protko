"use server";
/**
 * Actions of «Маркетинг → Отзывы». Each one checks the session and `entity.write` on the feedback's business (the owner, managers
 * and the SMM; a viewer and a master only read). Errors come back as `{ ok: false, error }` with a Russian text.
 */
import { revalidatePath } from "next/cache";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getSession, type Session } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { db, schema } from "@/lib/db";
import { userActor, withTx } from "@/lib/mutate";
import { setSetting } from "@/lib/settings";
import { describeZod } from "@/lib/http";
import { FEEDBACK_STATUSES } from "@/lib/db/schema/feedback";
import {
  canWriteFeedback, createIdeaFor, createManual, createPostDraftFor, createTaskFor, safeHttpUrl, setStatus, setTags,
} from "@/lib/feedback";

export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; error: string };

async function session(): Promise<Session> {
  const s = await getSession();
  if (!s) throw new Error("Войдите заново: сессия закончилась.");
  return s;
}

async function forFeedback(id: string): Promise<Session> {
  const s = await session();
  const [row] = await db().select({ business: schema.feedback.business }).from(schema.feedback).where(eq(schema.feedback.id, z.string().uuid().parse(id)));
  if (!row || !s.businesses.includes(row.business)) throw new Error("Отзыв не найден.");
  if (!canWriteFeedback(s, row.business)) throw new Error("Менять отзывы могут владелец, менеджер и SMM. У вас доступ только на чтение.");
  return s;
}

async function run<T extends object>(fn: () => Promise<T>): Promise<ActionResult<T>> {
  try {
    const r = await fn();
    revalidatePath("/feedback");
    return { ok: true, ...r };
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: describeZod(e) };
    return { ok: false, error: (e as Error).message || "Не получилось. Попробуйте ещё раз." };
  }
}

export async function setStatusAction(id: string, status: string): Promise<ActionResult> {
  return run(async () => {
    const s = await forFeedback(id);
    if (!(FEEDBACK_STATUSES as readonly string[]).includes(status)) throw new Error("Неизвестный статус.");
    await withTx((tx) => setStatus(tx, id, status as (typeof FEEDBACK_STATUSES)[number], userActor(s.userId)));
    return {};
  });
}

export async function setTagsAction(id: string, tags: string[]): Promise<ActionResult> {
  return run(async () => {
    const s = await forFeedback(id);
    await withTx((tx) => setTags(tx, id, z.array(z.string().max(60)).max(20).parse(tags), userActor(s.userId)));
    return {};
  });
}

export async function createTaskAction(id: string): Promise<ActionResult<{ existing: boolean; href: string }>> {
  return run(async () => {
    const s = await forFeedback(id);
    const r = await withTx((tx) => createTaskFor(tx, id, userActor(s.userId)));
    const [t] = await db().select({ number: schema.tasks.number }).from(schema.tasks).where(eq(schema.tasks.id, r.taskId));
    return { existing: r.existing, href: t ? `/tasks/${t.number}` : "/tasks" };
  });
}

export async function createIdeaAction(id: string): Promise<ActionResult<{ existing: boolean; href: string }>> {
  return run(async () => {
    const s = await forFeedback(id);
    const r = await withTx((tx) => createIdeaFor(tx, id, userActor(s.userId)));
    return { existing: r.existing, href: `/lab/${r.itemId}` };
  });
}

export async function createPostAction(id: string): Promise<ActionResult<{ existing: boolean; href: string }>> {
  return run(async () => {
    const s = await forFeedback(id);
    const r = await withTx((tx) => createPostDraftFor(tx, id, userActor(s.userId)));
    return { existing: r.existing, href: `/content/posts/${r.postId}` };
  });
}

const Manual = z.object({
  business: z.enum(["polar", "homestory"]),
  rating: z.coerce.number().int().min(1, "Выберите оценку").max(5),
  text: z.string().max(2000).default(""),
  tags: z.array(z.string().max(60)).max(10).default([]),
  publicOk: z.boolean().default(false),
});

export async function createManualAction(input: z.input<typeof Manual>): Promise<ActionResult<{ id: string }>> {
  return run(async () => {
    const s = await session();
    const d = Manual.parse(input);
    if (!s.businesses.includes(d.business) || !canWriteFeedback(s, d.business)) throw new Error("Добавлять отзывы могут владелец, менеджер и SMM своего бизнеса.");
    const row = await withTx((tx) => createManual(tx, d, userActor(s.userId)));
    return { id: row.id };
  });
}

/** The Google review link of a business (owner only): everyone who rates gets it on the thank-you page. */
export async function setReviewUrlAction(business: "polar" | "homestory", url: string): Promise<ActionResult> {
  return run(async () => {
    const s = await session();
    if (!can(s, "integration.manage")) throw new Error("Ссылку на отзывы в Google меняет только владелец.");
    const v = url.trim();
    if (v && !safeHttpUrl(v)) throw new Error("Ссылка должна начинаться с https://");
    await setSetting(business === "homestory" ? "homestory.reviewUrl" : "polar.reviewUrl", v);
    return {};
  });
}
