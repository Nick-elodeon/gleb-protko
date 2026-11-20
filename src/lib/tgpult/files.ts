/**
 * Photo / document in the chat → «К чему?» → attachment (1B `storeAttachment`: private bytes, audit, `attachment.added`).
 * Candidates: the last 3 objects the user worked with + today's trips + search. Rights: `canOnEntity(entity.write)`.
 */
import { and, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import { fromZonedTime } from "date-fns-tz";
import { db, schema } from "../db";
import type { Session } from "../auth";
import type { User } from "../db/schema";
import { scopeQuery } from "../auth/can";
import { canOnEntity, entityRef, isEntityType, loadEntity } from "../entities";
import { searchRefs, cameraTargets, type RefHit } from "../activity/search";
import { storeAttachment } from "../files/attachments";
import { addRigaDays, TZ, ymd } from "../time";
import { answer, clearKeyboard, download, esc, linkLine, row, say, urlButton, type Keyboard } from "./io";
import { appendFiles, getPending, setPending, takePending } from "./state";
import { MAX_BOT_DOWNLOAD, type FileDesc, type TgCallback, type TgMessage } from "./types";

/** Files of a message (the largest photo size, a document of any type, a video). Voice notes are not files here. */
export function describeFiles(m: TgMessage): FileDesc[] {
  const out: FileDesc[] = [];
  if (m.photo?.length) { const p = m.photo[m.photo.length - 1]; out.push({ fileId: p.file_id, name: "photo.jpg", mime: "image/jpeg", size: p.file_size ?? 0 }); }
  if (m.video) out.push({ fileId: m.video.file_id, name: m.video.file_name ?? "video.mp4", mime: m.video.mime_type ?? "video/mp4", size: m.video.file_size ?? 0 });
  if (m.video_note) out.push({ fileId: m.video_note.file_id, name: "note.mp4", mime: "video/mp4", size: m.video_note.file_size ?? 0 });
  if (m.document) out.push({ fileId: m.document.file_id, name: m.document.file_name ?? "file", mime: m.document.mime_type ?? "application/octet-stream", size: m.document.file_size ?? 0 });
  return out;
}

const LETTER: Record<string, string> = { order: "o", task: "k", contact: "c", deal: "d", quote: "q", booking: "b" };
const TYPE = Object.fromEntries(Object.entries(LETTER).map(([t, l]) => [l, t]));

const plural = (n: number, one: string, few: string, many: string) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
const short = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const labelOf = (h: Pick<RefHit, "label" | "title">) => short(h.title.toLowerCase().startsWith(h.label.toLowerCase()) ? h.title : `${h.label} ${h.title}`, 40);

/** Last 3 objects the user changed, then today's trips (measure / pickup / delivery), then the camera list as a fallback. */
export async function candidateTargets(user: User, session: Session, now = new Date()): Promise<RefHit[]> {
  const A = schema.auditLog;
  const recent = await db().select({ type: A.entityType, id: A.entityId, at: sql<Date>`max(${A.createdAt})` }).from(A)
    .where(and(eq(A.actorId, user.id), eq(A.actorKind, "user"), inArray(A.entityType, ["order", "task", "contact", "deal"])))
    .groupBy(A.entityType, A.entityId).orderBy(sql`max(${A.createdAt}) desc`).limit(12);
  const out: RefHit[] = [];
  const seen = new Set<string>();
  const add = async (type: string, id: string) => {
    if (seen.has(`${type}:${id}`) || !LETTER[type]) return;
    const ref = await entityRef(type, id);
    const ent = ref && (await loadEntity(type, id));
    if (!ref || !ent || !canOnEntity(session, "entity.write", type, ent)) return;
    seen.add(`${type}:${id}`);
    out.push({ type, id, label: ref.label, title: ref.title, href: ref.href });
  };
  let n = 0;
  for (const r of recent) { if (n >= 3) break; const before = out.length; await add(r.type, r.id); n += out.length - before; }
  for (const id of await tripsToday(session, now)) await add("order", id);
  if (!out.length) for (const h of (await cameraTargets(session)).slice(0, 3)) await add(h.type, h.id);
  return out.slice(0, 6);
}

async function tripsToday(session: Session, now: Date): Promise<string[]> {
  if (!session.businesses.includes("homestory")) return [];
  const o = schema.orders;
  const day = ymd(now);
  const from = fromZonedTime(`${day}T00:00:00`, TZ), to = fromZonedTime(`${ymd(addRigaDays(now, 1))}T00:00:00`, TZ);
  const rows = await db().select({ id: o.id }).from(o)
    .where(and(sql`${o.stage} <> 'cancelled'`, or(and(gte(o.measureAt, from), lt(o.measureAt, to)), and(gte(o.pickupAt, from), lt(o.pickupAt, to)), and(gte(o.deliveryAt, from), lt(o.deliveryAt, to))), scopeQuery(session, "order")))
    .orderBy(desc(o.createdAt)).limit(3);
  return rows.map((r) => r.id);
}

const targetRow = (hits: RefHit[]): Keyboard => hits.filter((h) => LETTER[h.type]).map((h) => [{ text: labelOf(h), callback_data: `tf:${LETTER[h.type]}:${h.id}` }]);

/** Remember the files and ask «К чему?» (once per album). `studio` adds the «В контент» button for owner/SMM. */
export async function askTarget(chatId: string, user: User, session: Session, files: FileDesc[], caption: string, groupId: string | null, opts: { studio?: boolean } = {}) {
  const { prompt } = await appendFiles(chatId, files, caption, groupId);
  if (!prompt) return;
  const hits = await candidateTargets(user, session);
  const keyboard: Keyboard = [...targetRow(hits), row({ text: "Поиск", callback_data: "tf:s" }, { text: "Отмена", callback_data: "tf:x" })];
  await say(chatId, `Получил файл ✅ <b>К чему прикрепить?</b>${hits.length ? "" : "\nНедавних объектов нет — нажмите «Поиск»."}`, keyboard);
}

/** For owner / SMM the studio flow stays; this only remembers the files so that «Прикрепить к объекту» can use them. */
export async function rememberForStudio(chatId: string, files: FileDesc[], caption: string, groupId: string | null) {
  await appendFiles(chatId, files, caption, groupId);
}

/** A text while the bot waits for a search phrase. Returns true when the message was consumed. */
export async function handleSearchText(chatId: string, session: Session, text: string): Promise<boolean> {
  const p = await getPending(chatId);
  if (p?.kind !== "files" || !p.awaitSearch) return false;
  const hits = (await searchRefs(session, text, 8)).filter((h) => LETTER[h.type]).slice(0, 6);
  if (!hits.length) { await say(chatId, "Ничего не нашёл. Напишите номер заказа (1047) или часть названия."); return true; }
  await setPending(chatId, { ...p, awaitSearch: false, at: Date.now() });
  await say(chatId, "<b>Нашёл. К чему?</b>", [...targetRow(hits), row({ text: "Отмена", callback_data: "tf:x" })]);
  return true;
}

/** `tf:<letter>:<id>` / `tf:s` / `tf:x` / `tf:ask`. */
export async function handleFileCallback(q: TgCallback, chatId: string, user: User, session: Session, a1: string, id: string | undefined) {
  const messageId = q.message?.message_id;
  if (a1 === "x") {
    await takePending(chatId);
    await clearKeyboard(chatId, messageId);
    return void await answer(q.id, "Отменил");
  }
  if (a1 === "s") {
    const p = await getPending(chatId);
    if (p?.kind !== "files") return void await answer(q.id, "Файлов нет — пришлите заново");
    await setPending(chatId, { ...p, awaitSearch: true, at: Date.now() });
    await answer(q.id);
    return void await say(chatId, "Напишите номер заказа или часть названия/имени клиента.");
  }
  if (a1 === "ask") {
    const p = await getPending(chatId);
    if (p?.kind !== "files") return void await answer(q.id, "Файлов нет — пришлите заново");
    await answer(q.id);
    const hits = await candidateTargets(user, session);
    return void await say(chatId, "<b>К чему прикрепить?</b>", [...targetRow(hits), row({ text: "Поиск", callback_data: "tf:s" }, { text: "Отмена", callback_data: "tf:x" })]);
  }
  const type = TYPE[a1];
  if (!type || !id || !isEntityType(type)) return void await answer(q.id);
  const rowData = await loadEntity(type, id);
  if (!rowData) return void await answer(q.id, "Объект не найден: возможно, его удалили");
  if (!canOnEntity(session, "entity.write", type, rowData)) return void await answer(q.id, "Нет доступа к этому объекту. Откройте панель или попросите владельца.");
  const p = await takePending(chatId);
  if (p?.kind !== "files" || !p.files.length) return void await answer(q.id, "Файлов нет — пришлите заново");
  await answer(q.id, "Прикрепляю…");
  await clearKeyboard(chatId, messageId);
  const ref = await entityRef(type, id);
  let ok = 0;
  const problems: string[] = [];
  for (const f of p.files) {
    if (f.size > MAX_BOT_DOWNLOAD) { problems.push(`${esc(f.name)}: больше 20 МБ, загрузите через панель`); continue; }
    try {
      const { buf } = await download(f.fileId);
      await storeAttachment({ buf, name: f.name, mime: f.mime, entity: { type, id }, userId: user.id, label: p.caption || null });
      ok++;
    } catch (e) {
      problems.push(`${esc(f.name)}: ${esc((e as Error).message)}`);
    }
  }
  const path = ref?.href ?? "/";
  const head = ok ? `Прикрепил ${ok} ${plural(ok, "файл", "файла", "файлов")} к «${esc(ref ? labelOf(ref) : type)}» ✅` : "Не удалось прикрепить";
  await say(chatId, [head, ...problems.map((x) => `⚠️ ${x}`)].join("\n") + linkLine(path), [row(urlButton("Открыть", path))]);
}
