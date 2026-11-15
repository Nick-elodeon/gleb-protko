/**
 * Массовые действия плиток «Сегодня»: «Напомнить N» о долгах и «Написать всем» абонементам на грани.
 * Тексты готовятся детерминированно, на языке клиента, и попадают в «Отправить вручную» (задачи с черновиком).
 * Когда 2B даст `requestApproval`, один вызов `queueDraft` перейдёт на апрувы (см. requests-w2.md).
 */
import { inArray } from "drizzle-orm";
import { db, schema } from "../db";
import { emit } from "../crm/events";
import { registerRules, debtReminderRefKey } from "../crm/rules";
import { createAutoTask } from "../crm/tasks";
import { debts } from "../finance";
import { listPasses } from "../crm/passes";
import { remindableDebts } from "./owner";
import { nextSendingTime } from "../time";
import { getSetting } from "../settings";

/** «Напомнить N»: по каждому заказу с долгом, по которому сегодня ещё нет напоминания, создаётся задача «К отправке». */
export async function remindDebts(opts: { orderIds?: string[]; actor?: string; now?: Date } = {}): Promise<{ created: number; skipped: number; taskIds: string[] }> {
  const now = opts.now ?? new Date();
  registerRules();
  const all = await debts(now);
  const pool = opts.orderIds ? all.filter((d) => opts.orderIds!.includes(d.orderId)) : all;
  const todo = await remindableDebts(pool, now);
  for (const d of todo) await emit("debt_reminder", { orderId: d.orderId, contactId: d.contactId, amountCents: d.debtCents, actor: opts.actor });
  const keys = todo.map((d) => debtReminderRefKey(d.orderId, now));
  const tasks = keys.length ? await db().select({ id: schema.tasks.id }).from(schema.tasks).where(inArray(schema.tasks.refKey, keys)) : [];
  return { created: tasks.length, skipped: pool.length - todo.length, taskIds: tasks.map((t) => t.id) };
}

const PASS_TEXT: Record<"ru" | "lv" | "en", string> = {
  ru: "{имя}, ваш абонемент «{название}» скоро закончится ({остаток}). Хотите продлить? Напишите, подберём время.",
  lv: "{имя}, jūsu abonements «{название}» drīz beigsies ({остаток}). Vēlaties pagarināt? Uzrakstiet, piemeklēsim laiku.",
  en: "Hi {имя}, your pass “{название}” is about to run out ({остаток}). Would you like to renew it? Write to us and we'll find a time.",
};

export function passLeftText(p: { remaining: number | null; validUntil: string | null; daysLeft: number | null }, lang: "ru" | "lv" | "en"): string {
  const parts: string[] = [];
  if (p.remaining !== null) parts.push(lang === "ru" ? `осталось сеансов: ${p.remaining}` : lang === "lv" ? `atlikušas sesijas: ${p.remaining}` : `sessions left: ${p.remaining}`);
  if (p.validUntil) parts.push(lang === "ru" ? `до ${p.validUntil.split("-").reverse().join(".")}` : lang === "lv" ? `līdz ${p.validUntil.split("-").reverse().join(".")}` : `until ${p.validUntil.split("-").reverse().join(".")}`);
  return parts.join(", ");
}

/** «Написать всем»: черновик продления на языке каждого клиента. Один абонемент (и одна дата окончания) — одна задача. */
export async function writeEndingPasses(opts: { passIds?: string[]; now?: Date } = {}): Promise<{ created: number; skipped: number; withoutAddress: number }> {
  const now = opts.now ?? new Date();
  const ending = (await listPasses({ limit: 300 })).filter((p) => p.status === "ending" && (!opts.passIds || opts.passIds.includes(p.id)));
  const contacts = ending.length ? await db().select().from(schema.contacts).where(inArray(schema.contacts.id, ending.map((p) => p.contactId))) : [];
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const win = await getSetting("sendingWindow");
  let created = 0, skipped = 0, withoutAddress = 0;
  for (const p of ending) {
    const c = byId.get(p.contactId);
    if (!c) continue;
    const channel = c.phone ? "whatsapp" as const : c.email ? "email" as const : null;
    if (!channel) { withoutAddress++; continue; }
    const text = (PASS_TEXT[c.language as "ru" | "lv" | "en"] ?? PASS_TEXT.ru).replace("{имя}", c.name.split(" ")[0] || c.name)
      .replace("{название}", p.title).replace("{остаток}", passLeftText(p, c.language as "ru" | "lv" | "en"));
    const t = await createAutoTask({
      refKey: `polar:pass_expiring:${p.id}:${p.validUntil ?? p.remaining ?? "x"}`, title: `Написать ${c.name}: абонемент заканчивается`.slice(0, 300),
      dueAt: nextSendingTime(now, win), business: "polar", contactId: c.id, draft: text, channel,
    });
    if (t) created++; else skipped++;
  }
  return { created, skipped, withoutAddress };
}
