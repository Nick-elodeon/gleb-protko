/**
 * Batches («съёмки») of the Telegram intake (M1-6). One album = one shoot (`tg:<chat>:mg:<media_group_id>`); single files sent within
 * 60 s of each other = one burst (`tg:<chat>:win:<first message id>`). Two shoots in a row never merge: an album has its own key, and a
 * burst closes after 60 s of silence. The keyboard answers («чьё», «люди») belong to the BATCH, not to the chat session (13 P2-15).
 */
import { and, desc, eq, gt, like, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";
import type { MaterialCollection } from "../db/schema/pool";
import { getSetting } from "../settings";
import { markCollectionPeopleOk, unmarkCollectionPeopleOk } from "./consent";
import { mutate, userActor, withTx } from "../mutate";

export const BURST_WINDOW_MS = 60_000;
export type BatchPeople = "none" | "present" | "ok";
export const BATCH_PEOPLE: readonly BatchPeople[] = ["none", "present", "ok"];

export type BatchRef = { chatId: string; messageId: number; mediaGroupId?: string | null; at?: Date; userId?: string | null };

/** Finds or creates the batch of a message. Safe under parallel webhook deliveries (unique `source_ref`). */
export async function resolveCollection(r: BatchRef): Promise<MaterialCollection> {
  const C = schema.materialCollections;
  const now = r.at ?? new Date();
  const touch = async (c: MaterialCollection) => {
    await db().update(C).set({ lastItemAt: now }).where(eq(C.id, c.id));
    return c;
  };
  if (r.mediaGroupId) {
    const ref = `tg:${r.chatId}:mg:${r.mediaGroupId}`;
    return create({ ref, kind: "shoot", r, now }, touch);
  }
  const [open] = await db().select().from(C)
    .where(and(eq(C.chatId, r.chatId), like(C.sourceRef, `tg:${r.chatId}:win:%`), gt(C.lastItemAt, new Date(now.getTime() - BURST_WINDOW_MS))))
    .orderBy(desc(C.lastItemAt)).limit(1);
  if (open) return touch(open);
  return create({ ref: `tg:${r.chatId}:win:${r.messageId}`, kind: "auto_batch", r, now }, touch);
}

async function create(o: { ref: string; kind: "shoot" | "auto_batch"; r: BatchRef; now: Date }, touch: (c: MaterialCollection) => Promise<MaterialCollection>) {
  const C = schema.materialCollections;
  const [c] = await db().insert(C).values({
    sourceRef: o.ref, kind: o.kind, chatId: o.r.chatId, createdBy: o.r.userId ?? null, lastItemAt: o.now,
    shotOn: o.now.toISOString().slice(0, 10), title: o.kind === "shoot" ? "Съёмка из Telegram" : "",
  }).onConflictDoNothing().returning();
  if (c) return c;
  const [ex] = await db().select().from(C).where(eq(C.sourceRef, o.ref));
  return touch(ex);
}

/** The default business of a batch: a sender of one business, else the setting (`ask` → null until the keyboard is answered). */
export async function defaultBusinessFor(businesses: readonly Business[] | null | undefined): Promise<Business | null> {
  if (businesses?.length === 1) return businesses[0];
  const s = await getSetting("pool.bot").catch(() => null);
  const d = s?.defaultBusiness;
  return d === "polar" || d === "homestory" ? d : null;
}

/** The caption of the album's first message is the note of the shoot; the first non-empty wins. */
export async function setCollectionNote(collectionId: string, note: string | null | undefined) {
  const text = note?.trim();
  if (!text) return;
  const C = schema.materialCollections;
  await db().update(C).set({ note: text }).where(and(eq(C.id, collectionId), sql`${C.note} is null`));
}

/** A text sent within 10 minutes after the last material of this chat becomes (part of) that batch's note. */
export async function appendRecentNote(chatId: string, text: string): Promise<boolean> {
  const body = text.trim();
  if (!body) return false;
  const C = schema.materialCollections;
  const [c] = await db().select({ id: C.id }).from(C)
    .where(and(eq(C.chatId, chatId), gt(C.lastItemAt, new Date(Date.now() - 10 * 60_000))))
    .orderBy(desc(C.lastItemAt)).limit(1);
  if (!c) return false;
  await db().update(C).set({ note: sql`case when ${C.note} is null or ${C.note} = '' then ${body} else ${C.note} || E'\n' || ${body} end` }).where(eq(C.id, c.id));
  return true;
}

/** Answers of the keyboard: applied to the batch and to everything already in it; later items read them from the batch. */
export async function setBatchAnswers(collectionId: string, a: { business?: Business | null; people?: BatchPeople }, by: { id: string | null }) {
  const C = schema.materialCollections, M = schema.materialItems, I = schema.materialCollectionItems;
  const actor = userActor(by.id);
  await withTx(async (tx) => {
    const [c] = await tx.select().from(C).where(eq(C.id, collectionId)).for("update");
    if (!c) throw new Error("Съёмка не найдена");
    const items = tx.select({ id: I.materialId }).from(I).where(eq(I.collectionId, collectionId));
    if (a.business !== undefined) {
      await tx.update(C).set({ pendingBusiness: a.business ?? "none", business: a.business }).where(eq(C.id, collectionId));
      await tx.update(M).set({ business: a.business, updatedAt: new Date() }).where(sql`${M.id} in ${items}`);
    }
    if (a.people) {
      await tx.update(C).set({ pendingPeople: a.people }).where(eq(C.id, collectionId));
      const state = a.people === "none" ? "none" : "present";
      await tx.update(M).set({ peopleState: state, peopleSource: "human", peopleSetBy: by.id, peopleSetAt: new Date(), updatedAt: new Date(), ...(state === "present" ? { aiAllowed: false, aiAllowedBy: null, aiAllowedAt: null } : {}) })
        .where(sql`${M.id} in ${items} and ${M.kind} in ('photo','video')`);
    }
    await mutate(tx, { entityType: "material_collection", entityId: collectionId, actor, changes: {
      ...(a.business !== undefined ? { business: [c.business, a.business] } : {}), ...(a.people ? { people: [c.pendingPeople, a.people] } : {}) } });
  });
  // the brand is known now: the sound of the batch's videos/voices goes to transcription if this business allows the cloud (HomeStory;
  // Polar unless MONTAGE_CLOUD_ASR_POLAR=0 (owner 12.12: on by default); «Общее» never) — the ingest skipped it while the business was unknown
  if (a.business !== undefined) {
    const ids = (await db().select({ id: I.materialId }).from(I).where(eq(I.collectionId, collectionId))).map((r) => r.id);
    await (await import("./transcribe")).queueMaterialTranscription(ids, a.business).catch((e) => console.error("[pool] transcription queue", (e as Error).message));
  }
  if (a.people === "ok") await markCollectionPeopleOk(collectionId, actor);
  else if (a.people) {
    const [c] = await db().select().from(C).where(eq(C.id, collectionId));
    if (c?.peopleOk) await unmarkCollectionPeopleOk(collectionId, actor, "Отметка «люди согласны» снята ответом в боте");
  }
}

/** The one who gets the prompt of the batch: claims it atomically so parallel files send it once. */
export async function claimPrompt(collectionId: string): Promise<boolean> {
  const C = schema.materialCollections;
  const r = await db().update(C).set({ promptMessageId: 0 }).where(and(eq(C.id, collectionId), sql`${C.promptMessageId} is null`)).returning({ id: C.id });
  return r.length > 0;
}

export async function setPromptMessage(collectionId: string, messageId: number) {
  await db().update(schema.materialCollections).set({ promptMessageId: messageId }).where(eq(schema.materialCollections.id, collectionId));
}

export async function claimSummary(collectionId: string): Promise<boolean> {
  const C = schema.materialCollections;
  const r = await db().update(C).set({ summarySentAt: new Date() }).where(and(eq(C.id, collectionId), sql`${C.summarySentAt} is null`)).returning({ id: C.id });
  return r.length > 0;
}

export type BatchProgress = { total: number; live: number; duplicate: number; failed: number; skipped: number; pending: number; failures: string[] };
export async function batchProgress(collectionId: string): Promise<BatchProgress> {
  const S = schema.materialSourceFiles;
  const rows = await db().select({ state: S.state, reason: S.skipReason }).from(S).where(eq(S.collectionId, collectionId));
  const p: BatchProgress = { total: rows.length, live: 0, duplicate: 0, failed: 0, skipped: 0, pending: 0, failures: [] };
  for (const r of rows) {
    if (r.state === "live") p.live++;
    else if (r.state === "duplicate") p.duplicate++;
    else if (r.state === "failed") { p.failed++; if (r.reason) p.failures.push(r.reason); }
    else if (r.state === "skipped") { p.skipped++; if (r.reason) p.failures.push(r.reason); }
    else p.pending++;
  }
  return p;
}

const plural = (n: number, one: string, few: string, many: string) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
export function summaryText(p: BatchProgress): string {
  const parts = [`Сохранил ${p.live} ${plural(p.live, "файл", "файла", "файлов")} во «Входящие»`];
  if (p.duplicate) parts.push(`${p.duplicate} уже были (дубли пропущены)`);
  const head = `${parts.join(", ")}.`;
  const lost = p.failed + p.skipped;
  return lost ? `${head}\nНе сохранено: ${lost} (причины выше).` : head;
}

export const BATCH_PROMPT = "Получил ✅ Всё попадёт в панель: <b>Контент → Пул</b>. Там и выберешь, что из этого делать.\nМожно дописать текстом или голосом, о чём это, — сохраню как описание.";
export function batchKeyboard(collectionId: string, st: { business?: string | null; people?: string | null; peopleOk?: boolean } = {}) {
  const mark = (on: boolean, t: string) => (on ? `✓ ${t}` : t);
  return [
    [
      { text: mark(st.business === "polar", "Polar"), callback_data: `pb:bp:${collectionId}` },
      { text: mark(st.business === "homestory", "HomeStory"), callback_data: `pb:bh:${collectionId}` },
      { text: mark(st.business === "none", "Общее"), callback_data: `pb:bg:${collectionId}` },
    ],
    [
      { text: mark(st.people === "none", "Без людей"), callback_data: `pb:p0:${collectionId}` },
      { text: mark(st.people === "present", "Есть люди"), callback_data: `pb:p1:${collectionId}` },
    ],
    [{ text: mark(Boolean(st.peopleOk), "Люди согласны (для постов)"), callback_data: `pb:pk:${collectionId}` }],
  ];
}
