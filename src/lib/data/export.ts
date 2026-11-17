/**
 * Client data export (GDPR Art. 15 and 20): one ZIP with machine-readable JSON, Excel-friendly CSV (`;`, UTF-8 BOM) and a readable
 * `index.html`, plus the client's own files and a manifest with checksums.
 *
 *   const { zip, filename, manifest } = await buildClientExport(session, contactId, { code })
 *
 * Rules: owner (`data.manage`) only. Everything is selected by the client's id, so nothing foreign gets in. Staff ids, link tokens,
 * the quote token and the audit log are left out (not the client's data and not safe to hand over). Health questionnaires only
 * DECRYPTED and only with `health.details.read` + a fresh step-up; every read writes a `read_c3` audit row (`readWaiverDetails`),
 * and the export itself writes an `export` audit row with counts. If the client has questionnaires and the person has no right or
 * no step-up, the export fails (never a silent gap); `withoutHealth: true` makes the gap explicit in the manifest.
 */
import { createHash } from "node:crypto";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { HttpError, type Session } from "../auth";
import { can } from "../auth/can";
import { toCsv, type CsvCell } from "../csv";
import { mutate, withTx } from "../mutate";
import { getObject } from "../storage";
import { canSeeDetails, readWaiverDetails } from "../health/access";
import { createZip, safeFileName, ZIP_MAX_TOTAL, type ZipFile } from "./zip";

/** Fields that identify staff or hold secrets: never handed over. */
const OMIT = new Set([
  "createdBy", "assigneeId", "ownerId", "authorId", "handledBy", "voidedBy", "reviewedBy", "actorId", "decidedBy", "requestedBy", "seenBy", "mentions",
  "token", "tokenHash", "revokedBy", "clientHash", "raw", "dedupeKey", "refKey",
]);
const strip = <T extends Record<string, unknown>>(row: T): Record<string, unknown> => Object.fromEntries(Object.entries(row).filter(([k]) => !OMIT.has(k)));

export type ExportManifest = {
  format: "gleb-protko-client-export/1";
  generatedAt: string;
  subject: { contactId: string };
  tables: { name: string; label: string; rows: number; files: string[] }[];
  files: { path: string; bytes: number; sha256: string }[];
  attachments: { included: number; skipped: { reason: string; count: number }[] };
  health: { included: boolean; waivers: number; note: string };
  notes: string[];
};

type Table = { name: string; label: string; rows: Record<string, unknown>[] };

const iso = (v: unknown): unknown => (v instanceof Date ? v.toISOString() : v);
const cell = (v: unknown): CsvCell => {
  const x = iso(v);
  if (x === null || x === undefined) return "";
  if (typeof x === "object") return JSON.stringify(x);
  return x as CsvCell;
};
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function toCsvFile(rows: Record<string, unknown>[]): string {
  const headers = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  return toCsv(rows.map((r) => headers.map((h) => cell(r[h]))), { headers });
}

function toHtml(contactId: string, generatedAt: string, tables: Table[], health: string, files: string[]): string {
  const sect = tables.map((t) => {
    if (!t.rows.length) return `<section><h2>${esc(t.label)}</h2><p>Записей нет.</p></section>`;
    const headers = [...new Set(t.rows.flatMap((r) => Object.keys(r)))];
    const body = t.rows.map((r) => `<tr>${headers.map((h) => `<td>${esc(String(cell(r[h])))}</td>`).join("")}</tr>`).join("");
    return `<section><h2>${esc(t.label)} (${t.rows.length})</h2><div class="w"><table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div></section>`;
  }).join("\n");
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Данные клиента</title>
<style>body{font:15px/1.45 system-ui,sans-serif;margin:24px;color:#1c1917}h1{font-size:22px}h2{font-size:17px;margin-top:28px}.w{overflow:auto}table{border-collapse:collapse;font-size:13px}th,td{border:1px solid #d6d3d1;padding:4px 8px;text-align:left;vertical-align:top;max-width:360px;overflow-wrap:anywhere}th{background:#f5f5f4}</style></head><body>
<h1>Данные клиента</h1><p>Выгрузка от ${esc(generatedAt)}. Идентификатор: ${esc(contactId)}. Машиночитаемые копии: папки <code>json/</code> и <code>csv/</code>.</p>
<p>${esc(health)}</p>${files.length ? `<p>Файлы клиента: ${files.length} (папка <code>files/</code>).</p>` : ""}
${sect}</body></html>`;
}

/** Collect every table that holds this client. Pure reads. */
export async function collectClientData(contactId: string): Promise<{ tables: Table[]; waiverIds: string[]; attachmentRows: { assetId: string; attachmentId: string; entityType: string; label: string | null }[] }> {
  const S = schema, q = db();
  const [contact] = await q.select().from(S.contacts).where(eq(S.contacts.id, contactId));
  if (!contact) throw new HttpError(404, "Клиент не найден");
  const convs = await q.select().from(S.conversations).where(eq(S.conversations.contactId, contactId)).orderBy(S.conversations.createdAt);
  const convIds = convs.map((c) => c.id);
  const messages = convIds.length ? await q.select().from(S.messages).where(inArray(S.messages.conversationId, convIds)).orderBy(S.messages.createdAt) : [];
  const deals = await q.select().from(S.deals).where(eq(S.deals.contactId, contactId)).orderBy(S.deals.createdAt);
  const orders = await q.select().from(S.orders).where(eq(S.orders.contactId, contactId)).orderBy(S.orders.number);
  const orderIds = orders.map((o) => o.id), dealIds = deals.map((d) => d.id);
  const quotes = (orderIds.length || dealIds.length)
    ? await q.select().from(S.quotes).where(or(orderIds.length ? inArray(S.quotes.orderId, orderIds) : sql`false`, dealIds.length ? inArray(S.quotes.dealId, dealIds) : sql`false`)).orderBy(S.quotes.createdAt)
    : [];
  const payments = await q.select().from(S.payments).where(eq(S.payments.contactId, contactId)).orderBy(S.payments.paidAt);
  const bookings = await q.select().from(S.bookings).where(eq(S.bookings.contactId, contactId)).orderBy(S.bookings.startsAt);
  const passes = await q.select().from(S.passes).where(eq(S.passes.contactId, contactId)).orderBy(S.passes.createdAt);
  const feedback = await q.select().from(S.feedback).where(eq(S.feedback.contactId, contactId)).orderBy(S.feedback.createdAt);
  const consents = await q.select().from(S.consentRecords).where(eq(S.consentRecords.contactId, contactId)).orderBy(S.consentRecords.createdAt);
  const waivers = await q.select().from(S.waivers).where(eq(S.waivers.contactId, contactId)).orderBy(S.waivers.signedAt);
  const activities = await q.select().from(S.activities).where(eq(S.activities.contactId, contactId)).orderBy(S.activities.createdAt);
  const tasks = await q.select().from(S.tasks).where(or(eq(S.tasks.contactId, contactId), orderIds.length ? inArray(S.tasks.orderId, orderIds) : sql`false`, dealIds.length ? inArray(S.tasks.dealId, dealIds) : sql`false`)).orderBy(S.tasks.createdAt);
  const links = await q.select().from(S.clientLinks).where(eq(S.clientLinks.contactId, contactId)).orderBy(S.clientLinks.createdAt);
  const aiRuns = await q.select({ id: S.aiRuns.id, agentKey: S.aiRuns.agentKey, mode: S.aiRuns.mode, status: S.aiRuns.status, model: S.aiRuns.model, dataClassesSent: S.aiRuns.dataClassesSent, redactionsCount: S.aiRuns.redactionsCount, reason: S.aiRuns.reason, createdAt: S.aiRuns.createdAt })
    .from(S.aiRuns).where(sql`${S.aiRuns.contactIds} @> ARRAY[${contactId}]::uuid[]`).orderBy(S.aiRuns.createdAt);

  const ents: Record<string, string[]> = { contact: [contactId], conversation: convIds, order: orderIds, deal: dealIds, quote: quotes.map((x) => x.id), booking: bookings.map((b) => b.id), task: tasks.map((t) => t.id) };
  const entCond = (t: AnyPgColumn, i: AnyPgColumn) => {
    const parts = Object.entries(ents).filter(([, v]) => v.length).map(([k, v]) => and(eq(t, k), inArray(i, v)));
    return or(...parts)!;
  };
  const comments = await q.select().from(S.comments).where(and(entCond(S.comments.entityType, S.comments.entityId), isNull(S.comments.deletedAt))).orderBy(S.comments.createdAt);
  const attachments = await q.select().from(S.attachments).where(and(entCond(S.attachments.entityType, S.attachments.entityId), isNull(S.attachments.deletedAt))).orderBy(S.attachments.createdAt);

  const tables: Table[] = [
    { name: "contact", label: "Контакт", rows: [strip(contact)] },
    { name: "conversations", label: "Диалоги", rows: convs.map(strip) },
    { name: "messages", label: "Сообщения", rows: messages.map(strip) },
    { name: "deals", label: "Сделки", rows: deals.map(strip) },
    { name: "orders", label: "Заказы", rows: orders.map(strip) },
    { name: "quotes", label: "КП", rows: quotes.map(strip) },
    { name: "payments", label: "Платежи", rows: payments.map(strip) },
    { name: "bookings", label: "Записи", rows: bookings.map(strip) },
    { name: "passes", label: "Абонементы", rows: passes.map(strip) },
    { name: "feedback", label: "Отзывы", rows: feedback.map(strip) },
    { name: "consents", label: "Согласия (журнал)", rows: consents.map(strip) },
    { name: "waivers_meta", label: "Анкеты здоровья: факт подписи", rows: waivers.map((w) => ({ id: w.id, version: w.version, signedAt: w.signedAt, validUntil: w.validUntil, result: w.result, decision: w.decision, reviewedAt: w.reviewedAt, purgedAt: w.purgedAt, signedName: w.signedName })) },
    { name: "activities", label: "История клиента", rows: activities.map(strip) },
    { name: "tasks", label: "Задачи по клиенту", rows: tasks.map((t) => strip({ id: t.id, title: t.title, description: t.description, status: t.status, dueAt: t.dueAt, createdAt: t.createdAt, draft: t.draft })) },
    { name: "comments", label: "Комментарии команды", rows: comments.map((c) => strip({ id: c.id, entityType: c.entityType, entityId: c.entityId, body: c.body, createdAt: c.createdAt })) },
    { name: "attachments", label: "Вложения", rows: attachments.map((a) => strip({ id: a.id, entityType: a.entityType, entityId: a.entityId, tag: a.tag, label: a.label, createdAt: a.createdAt })) },
    { name: "links", label: "Ссылки клиента (без адресов)", rows: links.map((l) => ({ purpose: l.purpose, refType: l.refType, createdAt: l.createdAt, expiresAt: l.expiresAt, revokedAt: l.revokedAt, views: l.views, submits: l.submits })) },
    { name: "ai_processing", label: "Журнал обработки ИИ (без текстов)", rows: aiRuns },
  ];
  return { tables, waiverIds: waivers.map((w) => w.id), attachmentRows: attachments.map((a) => ({ assetId: a.assetId, attachmentId: a.id, entityType: a.entityType, label: a.label })) };
}

export type ExportOpts = {
  /** Step-up code typed with the request (when 2FA is on and no fresh step-up). */
  code?: string | null;
  /** Export without questionnaires on purpose (the manifest says so). */
  withoutHealth?: boolean;
  includeFiles?: boolean;
  now?: Date;
};

export async function buildClientExport(session: Session, contactId: string, opts: ExportOpts = {}): Promise<{ zip: Buffer; filename: string; manifest: ExportManifest }> {
  if (!can(session, "data.manage")) throw new HttpError(403, "Данные клиента выгружает только владелец.");
  const now = opts.now ?? new Date();
  const generatedAt = now.toISOString();
  const { tables, waiverIds, attachmentRows } = await collectClientData(contactId);

  // ---- health: decrypted, only with the right + step-up (every read is an audit row inside `readWaiverDetails`)
  const files: ZipFile[] = [];
  const enc = (s: string) => new TextEncoder().encode(s);
  let healthNote: string;
  let healthIncluded = false;
  if (!waiverIds.length) healthNote = "Анкет здоровья у клиента нет.";
  else if (opts.withoutHealth) healthNote = "Анкеты здоровья исключены по выбору владельца (при подаче запроса клиенту их нужно выдать отдельно).";
  else {
    if (!canSeeDetails(session)) throw new HttpError(403, "Анкеты здоровья выгружает только владелец или сотрудник с правом «Здоровье» после подтверждения кодом. Выгрузите без анкет или получите право.");
    const rows: Record<string, unknown>[] = [];
    for (const id of waiverIds) {
      const d = await readWaiverDetails(session, id, { code: opts.code });
      rows.push({ id: d.id, version: d.version, signedAt: d.signedAt, result: d.result, decision: d.decision, reviewedAt: d.reviewedAt, detailsPurged: d.purged, answersYes: d.items.map((i) => i.label), note: d.note, reviewNote: d.reviewNote });
    }
    tables.push({ name: "waivers_health", label: "Анкеты здоровья (расшифровано)", rows });
    healthIncluded = true;
    healthNote = `Анкеты здоровья (${waiverIds.length}) расшифрованы; просмотры записаны в журнал.`;
  }

  // ---- the client's files (private, not deleted)
  const skipped: Record<string, number> = {};
  const skip = (r: string) => { skipped[r] = (skipped[r] ?? 0) + 1; };
  const filesDone: string[] = [];
  const fileIndex: Record<string, unknown>[] = [];
  if (opts.includeFiles !== false && attachmentRows.length) {
    const assetIds = [...new Set(attachmentRows.map((a) => a.assetId))];
    const assets = await db().select().from(schema.assets).where(and(inArray(schema.assets.id, assetIds), isNull(schema.assets.deletedAt)));
    const byId = new Map(assets.map((a) => [a.id, a]));
    let total = 0, n = 0;
    for (const a of attachmentRows) {
      const asset = byId.get(a.assetId);
      if (!asset) { skip("файл удалён"); continue; }
      if (asset.visibility !== "private") { skip("публичный материал, не файл клиента"); continue; }
      if (total + asset.bytes > ZIP_MAX_TOTAL * 0.8) { skip("не поместился в архив (выгрузите частями)"); continue; }
      try {
        const bytes = await getObject(asset.storageKey);
        total += bytes.byteLength; n++;
        const ext = (safeFileName(asset.originalName ?? "").match(/\.[A-Za-z0-9]{1,6}$/)?.[0] ?? "");
        const base = safeFileName((asset.originalName ?? "file").replace(/\.[^.]*$/, ""), "file");
        const path = `files/${String(n).padStart(3, "0")}-${base}${ext}`;
        files.push({ name: path, bytes });
        filesDone.push(path);
        fileIndex.push({ file: path, original: asset.originalName, mime: asset.mime, bytes: asset.bytes, attachedTo: a.entityType, label: a.label });
      } catch { skip("не удалось прочитать из хранилища"); }
    }
    if (fileIndex.length) tables.push({ name: "files", label: "Файлы клиента", rows: fileIndex });
  }

  // ---- assemble
  const outFiles: ZipFile[] = [];
  const mTables: ExportManifest["tables"] = [];
  for (const t of tables) {
    const jp = `json/${t.name}.json`, cp = `csv/${t.name}.csv`;
    outFiles.push({ name: jp, bytes: enc(JSON.stringify(t.rows, (_k, v) => iso(v), 2)) }, { name: cp, bytes: enc(toCsvFile(t.rows)) });
    mTables.push({ name: t.name, label: t.label, rows: t.rows.length, files: [jp, cp] });
  }
  outFiles.push({ name: "index.html", bytes: enc(toHtml(contactId, generatedAt, tables, healthNote, filesDone)) });
  outFiles.push(...files);
  const sum = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
  const manifest: ExportManifest = {
    format: "gleb-protko-client-export/1", generatedAt, subject: { contactId }, tables: mTables,
    files: outFiles.map((f) => ({ path: f.name, bytes: f.bytes.byteLength, sha256: sum(f.bytes) })),
    attachments: { included: filesDone.length, skipped: Object.entries(skipped).map(([reason, count]) => ({ reason, count })) },
    health: { included: healthIncluded, waivers: waiverIds.length, note: healthNote },
    notes: [
      "Не включены: служебные идентификаторы сотрудников, адреса и токены ссылок, журнал действий сотрудников.",
      "Журнал обработки ИИ приведён без текстов запросов.",
      "Формат CSV: разделитель «;», UTF-8 с BOM (открывается в Excel).",
    ],
  };
  outFiles.unshift({ name: "manifest.json", bytes: enc(JSON.stringify(manifest, null, 2)) });
  const zip = createZip(outFiles);

  // ---- audit: counts only
  await withTx((tx) => mutate(tx, {
    entityType: "contact", entityId: contactId, action: "export", actor: { kind: "user", id: session.userId },
    changes: { tables: [null, Object.fromEntries(mTables.map((t) => [t.name, t.rows]))], health: [null, healthIncluded], files: [null, filesDone.length] },
  }));
  return { zip, filename: `client-data-${contactId.slice(0, 8)}-${generatedAt.slice(0, 10)}.zip`, manifest };
}
