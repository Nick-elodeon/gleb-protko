/**
 * «Threads из идеи» (ported from Social Assist `src/server/threads-from-idea.ts`, CAL D4): a Threads draft made from an ordinary plan
 * idea. No AI and no credits: the draft is the text the analysis already wrote for Threads, else the idea's own words (hook or title).
 *   - the idea must be in a business the person can write to, and must not itself be a Threads row;
 *   - one draft per idea: a second press, a second tab or a retry returns the same row (an advisory lock per idea); a draft the plan
 *     already made for the idea is returned, a dropped one comes back as a draft;
 *   - the row lands in the Threads week of the idea's day, in the free slot of its kind (the plan's slot rules), status `new`.
 * Nothing is published (flag `content.threads_publish`).
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { ideaLanguageOf } from "./plan-language";
import { cyrillicWords } from "../language-guard";
import type { Session } from "@/lib/auth";
import { NotFound, UserError } from "@/lib/crm/errors";
import { withTx } from "@/lib/mutate";
import { parseRigaLocal, ymd } from "@/lib/time";
import { getSetting } from "@/lib/settings";
import { assertContent, assertScope } from "./access";
import { parseIdeaEngineMeta, type ThreadsChannel } from "../ie/schema";
import { threadsChildDetails, threadsSlotFor, weekStartOf } from "../ie/channels";
import { threadsWeekOf } from "../threads-rules";
import { keepPostLines } from "../threads-format";
import { takenThreadsSlots } from "./idea-engine";

import { tr } from "@/i18n/core";
const tl = (key: string, params?: Record<string, string | number>) => tr("ru", key, params);

export type ThreadsFromIdea = { id: string; weekStart: string; created: boolean };

/** The Threads channel of a new draft: the analyst's text when it exists, else a tip made of the idea's own words. Pure. */
export function threadsDraftOf(idea: { title: string; hook: string | null; details: unknown }): ThreadsChannel {
  const ie = parseIdeaEngineMeta(idea.details);
  const ch = ie?.channels.find((c): c is ThreadsChannel => c.network === "threads");
  if (ch) return ch;
  const text = keepPostLines((idea.hook ?? "").trim() || idea.title, 1000);
  return { network: "threads", kind: "tip", text, topicTag: "", pollOptions: null, photoBrief: null, replyIdea: null };
}

export async function threadsFromIdea(s: Session, ideaId: string, now = new Date(), o: { language?: "lv" | "ru" | "en" } = {}): Promise<ThreadsFromIdea> {
  if (!/^[0-9a-f-]{36}$/i.test(ideaId)) throw new NotFound("Идея не найдена.");
  const I = schema.contentIdeas;
  // Another language than the idea's: its texts (the analyst's Threads text, its words) are in the wrong language and cannot be used. The model
  // gets the TOPIC only and writes one post in the chosen language (before the transaction: a model call never holds the idea lock).
  let written: ThreadsChannel | null = null;
  if (o.language) {
    const [peek] = await db().select().from(I).where(eq(I.id, ideaId));
    if (peek?.business && peek.source !== "threads") {
      assertScope(s, peek.business); assertContent(s, "content.write", peek.business);
      const own = ideaLanguageOf(peek.details, peek.title);
      if (o.language !== own) written = await writeInLanguage(s, peek, o.language, now);
    }
  }
  return withTx(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`threads-from-idea:${ideaId}`}))`);
    const [idea] = await tx.select().from(I).where(eq(I.id, ideaId));
    if (!idea || !idea.business) throw new NotFound("Идея не найдена.");
    assertScope(s, idea.business);
    assertContent(s, "content.write", idea.business);
    if (idea.source === "threads") throw new UserError("Это уже пост Threads.", 400);

    const [owned] = await tx.select({ id: I.id, status: I.status, details: I.details }).from(I)
      .where(and(eq(I.business, idea.business), eq(I.source, "threads"), sql`${I.details}->'threads'->>'ideaId' = ${idea.id}`))
      .orderBy(I.createdAt).limit(1);
    if (owned) {
      // a draft the person dropped comes back as a draft when they make it from the idea again
      if (owned.status === "dropped") await tx.update(I).set({ status: "new", updatedAt: new Date() }).where(eq(I.id, owned.id));
      const week = ((owned.details ?? {}) as { threads?: { weekStart?: string } }).threads?.weekStart ?? "";
      return { id: owned.id, weekStart: week, created: false };
    }

    const ch = written ?? threadsDraftOf(idea);
    if (!ch.text) throw new UserError("У идеи нет текста для Threads.", 400);
    const date = idea.plannedAt ? ymd(idea.plannedAt) : ymd(now);
    const weekStart = weekStartOf(date);
    const taken = await takenThreadsSlots(tx, idea.business, weekStart);
    const week = threadsWeekOf(await getSetting("content.threads_week", idea.business).catch(() => []));
    const slot = threadsSlotFor(date, ch.kind, taken.used, week);
    const firstLine = ch.text.split("\n").map((x) => x.trim()).find(Boolean) ?? ch.text;
    const ie = parseIdeaEngineMeta(idea.details) ?? undefined;
    const [row] = await tx.insert(I).values({
      business: idea.business, title: firstLine.slice(0, 200), format: "post", pillar: idea.pillar, hook: firstLine.slice(0, 600), cta: "",
      plannedAt: parseRigaLocal(`${slot.date}T${slot.time}`), status: "new", source: "threads", planRunId: idea.planRunId, updatedAt: new Date(),
      details: { threads: threadsChildDetails(ch, { weekStart: slot.weekStart, planKey: "idea", hook: written ? firstLine : (idea.hook ?? "").trim() || firstLine, ideaId: idea.id, ie: written ? undefined : ie }), ...(written && o.language ? { language: o.language } : {}) },
    }).returning({ id: I.id });
    return { id: row!.id, weekStart: slot.weekStart, created: true };
  });
}

/** One Threads post about the idea's topic in `language` (the idea's own texts do not go on). A leak of another language is refused. */
async function writeInLanguage(s: Session, idea: typeof schema.contentIdeas.$inferSelect, language: "lv" | "ru" | "en", now: Date): Promise<ThreadsChannel> {
  const { freeSlots, writeThreadsWeek } = await import("./threads-week");
  const date = idea.plannedAt ? ymd(idea.plannedAt) : ymd(now);
  const weekStart = weekStartOf(date);
  const free = await freeSlots(idea.business!, weekStart);
  const slot = free.slots[0];
  if (!slot) throw new UserError("В этой неделе Threads нет свободного места для нового поста.", 409);
  const focus = `${tl("content.threadsFromIdea.topicOnly", { lang: tl(`content.brief.lang${language === "lv" ? "Lv" : language === "en" ? "En" : "Ru"}`) })} «${idea.title}». ${(idea.hook ?? "").trim()}`.slice(0, 600);
  const out = await writeThreadsWeek(s, { business: idea.business!, weekStart, language, focus, slots: [slot], recent: [] });
  const p = out.posts[0];
  if (!p) throw new UserError("ИИ не дал годного поста Threads. Попробуйте ещё раз.", 409);
  if (language !== "ru" && cyrillicWords(language, [p.text, p.hook, p.photoBrief, p.replyIdea, ...(p.pollOptions ?? [])]).length) throw new UserError("В тексте остались слова другого языка. Попробуйте ещё раз.", 409);
  return { network: "threads", kind: p.kind, text: p.text, topicTag: p.topicTag ?? "", pollOptions: p.pollOptions ?? null, photoBrief: p.photoBrief ?? null, replyIdea: p.replyIdea ?? null };
}
