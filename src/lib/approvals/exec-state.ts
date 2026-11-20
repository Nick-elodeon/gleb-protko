/**
 * `ExecState`: что стало с решением после «Да» (03-spec §4.3). Вычисляется, в базе не хранится (волна 1 без миграции):
 * из строки `approvals`, результата исполнителя (`executedAt`/`execError`), окна отмены пакета и фактов о доставке.
 * Чистая функция: журнал П5 и карточки П3 зовут её одинаково. Тексты по-русски, время по Риге.
 */
import type { ExecState } from "@/lib/contracts";
import type { ApprovalStatus } from "@/lib/db/schema";

export type ExecInput = {
  kind: string;
  status: ApprovalStatus;
  /** Ждёт решения, но объект изменился (отпечаток). */
  stale?: boolean;
  decidedAt: Date | null;
  undoUntil: Date | null;
  executedAt: Date | null;
  execError: string | null;
  closedReason?: string | null;
  rejectReason?: string | null;
  /** После выполнения вернуть нельзя (`approvals.reversible = no`). */
  reversible: boolean;
  /** Публикация/отправка назначена на это время (доставка в очереди). */
  scheduledAt?: Date | null;
  /**
   * Нужен шаг человека: у панели нет канала или права (ответ клиенту без канала, реклама при `ads_read`, ручной двойник ИИ).
   * `done` — человек уже отметил «Сделано» (например, закрыта задача «Отправить вручную»).
   */
  manual?: { text?: string; done?: boolean } | null;
  /** Есть откат (новое действие). */
  canRollback?: boolean;
  /**
   * Предложение ИИ за этой карточкой (`ai_proposals`, по `approval_id`): его статус точнее строки решения, когда исполнитель
   * ведёт запись сам (окно отмены уровня 4, откат, ручной шаг). `shadow` владельцу не показывается.
   */
  proposal?: { status: string; undoUntil: Date | null; executedAt: Date | null; error: string | null; at?: Date | null } | null;
};

export type ExecView = {
  state: ExecState;
  /** Текст карточки и журнала. */
  text: string;
  /** Момент, к которому относится текст: выход, конец окна отмены, время решения. */
  at: Date | null;
};

const TZ = "Europe/Riga";
const hm = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit" }).format(d);
const dayHm = (d: Date, now: Date) => {
  const day = (x: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(x);
  if (day(d) === day(now)) return hm(d);
  return `${new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, day: "numeric", month: "long" }).format(d)} ${hm(d)}`;
};
const minus1 = (d: Date) => new Date(d.getTime() - 60_000);
/** «9:41» до конца окна. */
export const countdown = (until: Date, now: Date): string => {
  const s = Math.max(0, Math.ceil((until.getTime() - now.getTime()) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** `null` — решение ещё ждёт ответа (состояния выполнения нет). */
export function execState(a: ExecInput, now: Date = new Date()): ExecView | null {
  const at = a.decidedAt;
  const pr = a.proposal ?? null;
  if (pr?.status === "shadow") return null; // тень: Глеб её не видит (03-spec §7.4)
  switch (a.status) {
    case "pending":
      return a.stale ? { state: "stale", text: "Устарело: объект изменили после предложения. ИИ подготовит заново", at: null } : null;
    case "superseded":
      return { state: "stale", text: "Устарело: объект изменили после предложения. ИИ подготовит заново", at };
    case "rejected":
      return { state: "rejected", text: `Нет · ${a.rejectReason?.trim() || "не сейчас"}`, at };
    case "expired":
      return { state: "expired", text: "Истекло — ничего не сделано", at };
    case "cancelled":
      return { state: "cancelled", text: `Отменено${at ? ` в ${hm(at)}` : ""} — ничего не сделано`, at };
    case "approved": break;
  }
  if (pr) {
    const when = pr.at ?? at;
    if (pr.status === "failed") return { state: "failed", text: `Не удалось: ${(pr.error ?? a.execError ?? "исполнитель вернул ошибку").slice(0, 160)}. Ничего не выполнено`, at };
    if (pr.status === "reverted") return { state: "cancelled", text: `Было сделано и откачено${when ? ` в ${hm(when)}` : ""}`, at: when };
    if (pr.status === "cancelled") return { state: "cancelled", text: `Отменено${when ? ` в ${hm(when)}` : ""} — ничего не сделано`, at: when };
    if (pr.status === "needs_manual") return { state: "needs_manual", text: a.manual?.text ?? manualText(a.kind), at };
    if (pr.status === "executing") {
      if (pr.undoUntil && pr.undoUntil > now) return { state: "undo_window", text: `Выполнится через ${countdown(pr.undoUntil, now)}`, at: pr.undoUntil };
      return { state: "scheduled", text: "В очереди: выполнится в ближайшую минуту", at };
    }
  }
  const proposalDone = pr?.status === "done";
  const executedAt = a.executedAt ?? (proposalDone ? pr!.executedAt ?? at : null);
  const execError = proposalDone ? null : a.execError;
  if (execError && !executedAt) return { state: "failed", text: `Не удалось: ${execError.slice(0, 160)}. Ничего не выполнено`, at };
  if (!executedAt) {
    if (a.undoUntil && a.undoUntil > now) return { state: "undo_window", text: `Выполнится через ${countdown(a.undoUntil, now)}`, at: a.undoUntil };
    if (a.scheduledAt && a.scheduledAt > now) return { state: "scheduled", text: `Запланировано на ${dayHm(a.scheduledAt, now)} · отменить можно до ${hm(minus1(a.scheduledAt))}`, at: a.scheduledAt };
    return { state: "scheduled", text: "В очереди: выполнится в ближайшую минуту", at };
  }
  if (a.scheduledAt && a.scheduledAt > now) return { state: "scheduled", text: `Запланировано на ${dayHm(a.scheduledAt, now)} · отменить можно до ${hm(minus1(a.scheduledAt))}`, at: a.scheduledAt };
  if (a.manual && !a.manual.done) return { state: "needs_manual", text: a.manual.text ?? "Записано. Нужен ваш шаг", at };
  const when = a.manual?.done || !a.scheduledAt ? executedAt : a.scheduledAt;
  if (!a.reversible) return { state: "done_irreversible", text: `${a.kind === "post.publish" ? "Опубликовано" : "Сделано"} ${hm(when)} · вернуть нельзя`, at: when };
  return { state: "done", text: `Сделано ${hm(when)}`, at: when };
}

/** Текст «нужен ваш шаг» по виду (§4.3, таблица `needs_manual`). */
export function manualText(kind: string): string {
  if (kind === "message.send") return "Записано. Нужен ваш шаг: отправьте текст сами";
  if (/^ads\./.test(kind)) return "В кабинет не отправлено: у панели только право чтения Meta. Сделайте в Ads Manager";
  if (kind === "post.publish") return "Пакет готов. Нужен ваш шаг: опубликуйте сами";
  return "Записано. Нужен ваш шаг";
}
