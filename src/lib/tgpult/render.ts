/** Texts and keyboards of the pult (pure: tests compare them as strings). */
import { dueLabel } from "../quickadd";
import { esc, linkLine, row, urlButton, type Keyboard } from "./io";
import { onlyOpen, ruDate } from "./intent";
import type { ApprovalView } from "./ports";
import type { VacationDraft } from "./state";
import { verbsFor } from "../approvals/verbs";
import type { Business } from "../db/schema";
import type { Locale } from "../locale";
import { clip, MAX_CLIENT_TEXT, safeTexts } from "./pii";
import { tr } from "./strings";
import type { BriefData } from "../digest/brief";

const BIZ: Record<Business, string> = { polar: "Polar", homestory: "HomeStory" };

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

/**
 * The morning brief and the evening summary of the owner: ONE message each (03-spec §10.3). The brief lists the top cards with their own
 * buttons «N · Да / N · Нет / N · Подробнее» (money and client texts: «N · Открыть»); «Подробнее» sends the full card with «Комментарий».
 */
export function renderBrief(b: BriefData, dateLabel: string): { html: string; keyboard: Keyboard } {
  const L = b.locale;
  if (b.kind === "evening") {
    const lines = [`<b>${esc(tr(L, "evening.title", { date: dateLabel }))}</b>`, ...b.evening.map(esc)];
    return { html: lines.join("\n") + linkLine("/"), keyboard: [row(b.decisions > 0 ? { text: tr(L, "btn.decisions", { n: b.decisions }), callback_data: "dg:dec" } : null, urlButton(tr(L, "btn.panel"), "/"))] };
  }
  const lines = [`<b>${esc(tr(L, "brief.title", { date: dateLabel }))}</b>`];
  if (b.headline) lines.push(esc(b.headline));
  lines.push(...b.numbers.map(esc));
  lines.push("");
  if (!b.cards.length) lines.push(esc(tr(L, "brief.calm")));
  else {
    lines.push(`<b>${esc(tr(L, "brief.decisions", { n: b.decisions }))}</b>`);
    b.cards.forEach((c, i) => lines.push(`${i + 1}. ${esc(c.title)}${c.deadline ? ` · <i>${esc(c.deadline)}</i>` : ""}`));
    if (b.more > 0) lines.push(esc(tr(L, "brief.more", { n: b.more })));
  }
  lines.push("", esc(b.nightLine));
  if (b.shadow) lines.push(esc(b.shadow));
  const keyboard: Keyboard = b.cards.map((c, i) => c.openOnly
    ? row(urlButton(`${i + 1} · ${tr(L, "btn.open")}`, `/decisions?open=${c.id}`) ?? { text: `${i + 1} · ${tr(L, "btn.open")}`, callback_data: `appr:${c.id}:open` })
    : row({ text: `${i + 1} · ${tr(L, "btn.yes")}`, callback_data: `appr:${c.id}:ok` }, { text: `${i + 1} · ${tr(L, "btn.no")}`, callback_data: `appr:${c.id}:no` }, { text: `${i + 1} · ${tr(L, "btn.more")}`, callback_data: `appr:${c.id}:more` }));
  keyboard.push(row(b.decisions > b.cards.length ? { text: tr(L, "btn.decisions", { n: b.decisions }), callback_data: "dg:dec" } : null, b.green > 0 ? { text: tr(L, "btn.green", { n: b.green }), callback_data: "apprg:ask" } : null));
  keyboard.push(row(urlButton(tr(L, "btn.panel"), "/")));
  return { html: lines.join("\n") + linkLine("/"), keyboard };
}

/** `openOnly`: this reader may not decide it (their own request, over their limit) — «Открыть» only, like client texts and money. */
export function renderApproval(a: ApprovalView, opts: { openOnly?: boolean; locale?: Locale } = {}): { html: string; keyboard: Keyboard } {
  const L = opts.locale ?? "ru";
  const path = a.href || `/decisions?open=${a.id}`;
  // S7: Polar — no client name or text; HomeStory client text ≤120 signs.
  const t = safeTexts({ business: a.business, kind: a.kind, title: a.title, summary: a.summary }, L);
  const c = a.card;
  const head = `<b>${esc(tr(L, "card.title"))}</b>`;
  if (c && !t.hidden) {
    const by = c.source.kind === "ai" ? tr(L, "card.by.ai") : c.source.kind === "rule" ? tr(L, "card.by.rule") : tr(L, "card.by.human", { name: c.source.name ?? "" }).trim();
    const lines = [[head, a.business ? BIZ[a.business] : null, c.topic].filter(Boolean).join(" · ")];
    lines.push(`<i>${esc([by, c.deadlineLabel].filter(Boolean).join(" · "))}</i>`);
    lines.push(esc(t.title));
    if (c.external?.text) lines.push(`<i>${esc(c.external.label)} «${esc(clip(c.external.text, a.business === "homestory" ? MAX_CLIENT_TEXT : 200))}»</i>`);
    else if (t.summary) lines.push(esc(t.summary));
    if (c.effect) lines.push(esc(tr(L, "card.what", { text: c.effect })));
    if (c.undo) lines.push(`<i>${esc(c.undo)}</i>`);
    if (c.why) lines.push(esc(tr(L, "card.why", { text: c.why })));
    return finishApproval(a, path, lines, opts, L, c.type === "manual");
  }
  const lines = [head, esc(t.title)];
  if (t.summary) lines.push(esc(t.summary));
  if (!t.hidden) {
    // Without the card model (no reader's session): the same honest lines as the panel's card (§4.3).
    const v = verbsFor(a.kind, a.amountCents != null ? { amount: `${Math.round(a.amountCents / 100)} €` } : {});
    if (v.effect) lines.push(esc(v.effect));
    if (v.undo) lines.push(`<i>${esc(v.undo)}</i>`);
  }
  return finishApproval(a, path, lines, opts, L, false);
}

function finishApproval(a: ApprovalView, path: string, lines: string[], opts: { openOnly?: boolean }, L: Locale, manual: boolean): { html: string; keyboard: Keyboard } {
  const open = urlButton(tr(L, "btn.open"), path);
  const only = opts.openOnly || onlyOpen(a) || manual;
  if (only) {
    lines.push(opts.openOnly && !onlyOpen(a) ? `<i>${esc(tr(L, "card.other.decides"))}</i>` : `<i>${esc(tr(L, "card.openonly"))}</i>`);
    return { html: lines.join("\n") + linkLine(path), keyboard: [row(open)] };
  }
  return {
    html: lines.join("\n") + linkLine(path),
    keyboard: [row(
      { text: tr(L, "btn.yes"), callback_data: `appr:${a.id}:ok` }, { text: tr(L, "btn.no"), callback_data: `appr:${a.id}:no` },
      { text: tr(L, "btn.comment"), callback_data: `appr:${a.id}:cm` }, open,
    )],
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
