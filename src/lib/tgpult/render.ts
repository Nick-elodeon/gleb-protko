/** Texts and keyboards of the pult (pure: tests compare them as strings). */
import { dueLabel } from "../quickadd";
import { esc, linkLine, row, urlButton, type Keyboard } from "./io";
import { onlyOpen, ruDate } from "./intent";
import type { ApprovalView } from "./ports";
import type { VacationDraft } from "./state";
import { verbsFor } from "../approvals/verbs";

export const DIGEST_MAX_LINES = 10;

/** ≤10 lines in all: a title and the fact lines of the digest (the same numbers as the panel). */
export function renderDigest(kind: "daily" | "evening" | "weekly", dateLabel: string, lines: string[], counts: { decisions: number; green: number }): { html: string; keyboard: Keyboard } {
  const title = kind === "daily" ? `<b>Утро · ${esc(dateLabel)}</b>` : kind === "weekly" ? `<b>Неделя · ${esc(dateLabel)}</b>` : `<b>Вечер · ${esc(dateLabel)}</b>`;
  const body = lines.map((l) => l.trim()).filter(Boolean).slice(0, DIGEST_MAX_LINES - 1).map(esc);
  const keyboard: Keyboard = [row(
    counts.decisions > 0 ? { text: `Решения (${counts.decisions})`, callback_data: "dg:dec" } : null,
    counts.green > 0 ? { text: `Утвердить зелёные (${counts.green})`, callback_data: "apprg:ask" } : null,
  ), row(urlButton("Открыть панель", "/"))];
  return { html: [title, ...body, linkLine("/")].filter(Boolean).join("\n"), keyboard };
}

/** `openOnly`: this reader may not decide it (their own request, over their limit) — «Открыть» only, like client texts and money. */
export function renderApproval(a: ApprovalView, opts: { openOnly?: boolean } = {}): { html: string; keyboard: Keyboard } {
  const path = a.href || `/decisions?open=${a.id}`;
  const lines = [`<b>Нужно решение</b>`, esc(a.title)];
  if (a.summary) lines.push(esc(a.summary));
  // Те же честные строки, что на карточке в панели (§4.3): что будет после «Да» и можно ли отменить.
  const v = verbsFor(a.kind, a.amountCents != null ? { amount: `${Math.round(a.amountCents / 100)} €` } : {});
  if (v.effect) lines.push(esc(v.effect));
  if (v.undo) lines.push(`<i>${esc(v.undo)}</i>`);
  const open = urlButton("Открыть", path);
  if (opts.openOnly || onlyOpen(a)) {
    lines.push(opts.openOnly && !onlyOpen(a) ? "<i>Решает другой человек: здесь можно только открыть.</i>" : "<i>Текст клиенту или деньги: решение — в панели.</i>");
    return { html: lines.join("\n") + linkLine(path), keyboard: [row(open)] };
  }
  return {
    html: lines.join("\n") + linkLine(path),
    keyboard: [row({ text: "Одобрить", callback_data: `appr:${a.id}:ok` }, { text: "Отклонить", callback_data: `appr:${a.id}:no` }, open)],
  };
}

export function renderTaskCreated(t: { id: string; number: number; title: string; dueAt: Date | null; dueHasTime: boolean; assigneeName: string | null; contactName: string | null; refLabel?: string | null }, now = new Date()): { html: string; keyboard: Keyboard } {
  const bits = [`<b>T-${t.number}</b>`];
  if (t.assigneeName) bits.push(`@${esc(t.assigneeName)}`);
  if (t.dueAt) bits.push(esc(dueLabel(t.dueAt, t.dueHasTime, now)));
  if (t.refLabel) bits.push(esc(t.refLabel));
  else if (t.contactName) bits.push(esc(t.contactName));
  const path = `/tasks/${t.number}`;
  return {
    html: `Создал ${bits.join(" · ")}\n${esc(t.title)}${linkLine(path)}`,
    keyboard: [row({ text: "Отменить", callback_data: `tq:${t.id}:undo` }, urlButton("Открыть", path))],
  };
}

export function renderVacation(d: VacationDraft): { html: string; keyboard: Keyboard } {
  const lines = [`<b>Отпуск ${ruDate(d.from)}–${ruDate(d.to)}</b>`];
  lines.push(d.delegateName ? `Решения за вас: ${esc(d.delegateName)}${d.limitCents != null ? ` до ${Math.round(d.limitCents / 100)} €` : ""}` : "Делегата нет");
  lines.push(d.pauseOutbound ? "Исходящие клиентам: пауза" : "Исходящие клиентам: как обычно");
  lines.push("<i>Это черновик: ничего не изменено, пока вы не подтвердите.</i>");
  return { html: lines.join("\n"), keyboard: [row({ text: "Подтвердить", callback_data: "vac:ok" }, { text: "Изменить", callback_data: "vac:edit" }, { text: "Отмена", callback_data: "vac:no" })] };
}
