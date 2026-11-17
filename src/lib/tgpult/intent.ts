/**
 * Pure routing helpers of the bot: what a free text means. No database, no network (unit-tested in tests/bot-pult.test.ts).
 */
import { formatInTimeZone } from "date-fns-tz";
import { matchUser, type QuickAddChip, type QuickAddUser } from "../quickadd";
import { TZ } from "../time";
import type { ApprovalView } from "./ports";
import { telegramOpenOnly } from "../auth/danger";
import type { VacationDraft } from "./state";

// ------------------------------------------------------------------ quick add or a question for Jarvis

const EXPLICIT = /^\s*(?:задач[аиу]|task|uzdevums)\s*[:\-–—]\s*|^\s*\+\s+/iu;
// No \b: it does not work with Cyrillic and Latvian letters.
const QUESTION = /^\s*(?:сколько|что|как|кто|когда|где|почему|зачем|покажи|найди|расскажи|дай|сделай|скажи|пришли|how|what|when|who|where|show|find|tell|make|cik|kas|kā|kad|kur|parādi)(?![\p{L}])/iu;

/** «Задача: …» / «+ …» — the user said it is a task; the prefix is not part of the title. */
export function explicitTask(text: string): { explicit: boolean; text: string } {
  const m = EXPLICIT.exec(text);
  return m ? { explicit: true, text: text.slice(m[0].length).trim() } : { explicit: false, text };
}

/**
 * A free text is a task when the user said so, or when the parser found an assignee or a due date and the text is not a
 * question to the assistant. Everything else stays with Jarvis (owner / SMM) or the help (other staff).
 */
export function isTaskText(text: string, chips: Pick<QuickAddChip, "kind">[], explicit: boolean): boolean {
  if (!text.trim()) return false;
  if (explicit) return true;
  if (/\?\s*$/.test(text) || QUESTION.test(text)) return false;
  return chips.some((c) => c.kind === "assignee" || c.kind === "due");
}

// ------------------------------------------------------------------ approvals in Telegram

/**
 * Client texts and money: only «Открыть» (SPEC §3.20). Money = any amount (like 2B's notification buttons); a kind that 2B
 * does not mark `telegramButtons` is «Открыть» only; without the flag the kind's name decides.
 */
const CLIENT_TEXT_KIND = /^(?:quote|campaign|message|outbox|invoice|client|reminder|debt|discount|refund|payment|booking\.message)/i;
export function onlyOpen(a: Pick<ApprovalView, "kind" | "amountCents" | "telegramButtons" | "risk">): boolean {
  if (a.amountCents != null) return true;
  // Critic P0-4: marketing money actions and anything that resumes spend (resume / revert / restore) are «Открыть» only.
  if (telegramOpenOnly(a.kind)) return true;
  if (a.risk === "high") return true;
  return a.telegramButtons === undefined ? CLIENT_TEXT_KIND.test(a.kind) : !a.telegramButtons;
}

// ------------------------------------------------------------------ «Отпуск с 20 по 27, Анна до 100 €»

const VACATION = /^\s*(?:в\s+)?(?:отпуск(?:а|е|у|ом)?|atvaļinājum\p{L}*|vacation|holiday|leave)(?![\p{L}])/iu;
export const isVacationText = (text: string) => VACATION.test(text);

const MONTH_STEMS: [RegExp, number][] = [
  [/^(янв|janv|jan)/i, 1], [/^(фев|febr|feb)/i, 2], [/^(мар|mar)/i, 3], [/^(апр|apr)/i, 4], [/^(ма[йяю]|mai|may)/i, 5], [/^(июн|jūn|jun)/i, 6],
  [/^(июл|jūl|jul)/i, 7], [/^(авг|aug)/i, 8], [/^(сен|sept?)/i, 9], [/^(окт|okt|oct)/i, 10], [/^(ноя|nov)/i, 11], [/^(дек|dec)/i, 12],
];
const monthOf = (w: string | undefined) => (w ? MONTH_STEMS.find(([re]) => re.test(w))?.[1] ?? null : null);
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

const RANGE = /(\d{1,2})(?:\.(\d{1,2}))?\s*([\p{L}]{3,}\.?)?\s*(?:по|[-–—]|to|līdz)\s*(\d{1,2})(?:\.(\d{1,2}))?\s*([\p{L}]{3,}\.?)?/iu;
const LIMIT = /(?:до|līdz|up\s+to|max)\s*(\d[\d\s]*(?:[.,]\d{1,2})?)\s*(?:€|eur\w*|евро|euro)/iu;

/** The draft of a pause / delegate for a vacation, or null when no date range was found. */
export function parseVacation(text: string, ctx: { users: QuickAddUser[]; now?: Date }): VacationDraft | null {
  const now = ctx.now ?? new Date();
  const [ty, tm, td] = formatInTimeZone(now, TZ, "yyyy-M-d").split("-").map(Number);
  const today = iso(ty, tm, td);
  let rest = text.replace(VACATION, " ");
  const r = RANGE.exec(rest);
  if (!r) return null;
  // A word after the second number that is not a month stays in the text («27 Анна»).
  rest = rest.replace(r[0], ` ${r[6] && !monthOf(r[6]) ? r[6] : ""} `);
  const d1 = Number(r[1]), d2 = Number(r[4]);
  const m1 = r[2] ? Number(r[2]) : monthOf(r[3]) ?? monthOf(r[6]) ?? tm;
  const m2 = r[5] ? Number(r[5]) : monthOf(r[6]) ?? m1;
  if (d1 < 1 || d1 > 31 || d2 < 1 || d2 > 31 || m1 < 1 || m1 > 12 || m2 < 1 || m2 > 12) return null;
  let y1 = ty, y2 = ty;
  if (m2 < m1) y2 = ty + 1;
  let from = iso(y1, m1, Math.min(d1, lastDay(y1, m1))), to = iso(y2, m2, Math.min(d2, lastDay(y2, m2)));
  // A range without a month that has already passed means the next month (28 Nov: «с 20 по 27» → 20–27 Dec).
  if (!r[2] && !r[3] && !r[5] && !r[6] && to < today) {
    const nm = m1 === 12 ? 1 : m1 + 1; const ny = m1 === 12 ? ty + 1 : ty;
    y1 = ny; y2 = ny;
    from = iso(y1, nm, Math.min(d1, lastDay(y1, nm))); to = iso(y2, nm, Math.min(d2, lastDay(y2, nm)));
  }
  if (to < from) return null;
  let limitCents: number | null = null;
  const l = LIMIT.exec(rest);
  if (l) {
    limitCents = Math.round(parseFloat(l[1].replace(/\s/g, "").replace(",", ".")) * 100);
    rest = rest.replace(l[0], " ");
  }
  const pauseOutbound = /пауз|без\s+рассыл|pause|pauz/i.test(rest);
  let delegate: QuickAddUser | null = null;
  for (const tok of rest.split(/[^\p{L}]+/u).filter(Boolean)) {
    delegate = matchUser(tok, ctx.users);
    if (delegate) break;
  }
  return {
    from, to, delegateId: delegate?.id ?? null, delegateName: delegate?.name ?? null,
    limitCents: delegate ? limitCents : null,
    // Without a delegate the only way to keep the clients safe is the pause of outbound messages.
    pauseOutbound: pauseOutbound || !delegate,
  };
}

export const ruDate = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;
