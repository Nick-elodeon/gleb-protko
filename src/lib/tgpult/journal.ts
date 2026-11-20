/**
 * `/journal` в боте: последние действия ИИ и правил с кнопкой [Отменить] ТОЛЬКО там, где отмена реальна — окно отмены уровня 4
 * (`undoUntil`, S4) ещё открыто. Источник — единый журнал панели (`journalUnion`): те же строки и те же метки «ИИ / Правило».
 * Клиентов и их текстов здесь нет: у Polar заголовок общий (S7), ошибки исполнителей не пересказываются.
 */
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import type { Session } from "../auth";
import { sessionFromUser } from "../auth";
import type { User } from "../db/schema";
import { can } from "../auth/can";
import { journalUnion, type UnionEntry } from "../autopilot/journal-union";
import { answer, clearKeyboard, esc, linkLine, row, say, urlButton, type Keyboard } from "./io";
import { clip, safeTexts } from "./pii";
import { localeOf, tr } from "./strings";
import { telegramTransport } from "../notify/telegram";
import type { TgCallback } from "./types";

const HOURS = 72;
const MAX_LINES = 8;
const TZ = "Europe/Riga";
const hm = (d: Date) => new Intl.DateTimeFormat("ru-RU", { timeZone: TZ, hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" }).format(d).replace(",", "");

/** Слова состояния без подробностей ошибок (в них бывают имена и тексты). */
const STATE_WORD: Record<string, string> = {
  undo_window: "ждёт, можно отменить", scheduled: "запланировано", done: "сделано", done_irreversible: "сделано, вернуть нельзя", failed: "не удалось, ничего не выполнено",
  cancelled: "отменено, ничего не ушло", needs_manual: "нужен ваш шаг", rejected: "отклонено", expired: "истекло", stale: "устарело",
};

/** Права на журнал: владелец (раздел «Что сделал ИИ»). */
export const canSeeJournal = (s: Session) => can(s, "nav.ai") || can(s, "nav.autopilot");
/** Права на отмену: как у маршрута `/api/autopilot/undo`. */
export const canUndo = (s: Session) => can(s, "approval.decide") || can(s, "rule.level.change");

type Line = { entry: UnionEntry; title: string };

async function safeTitles(entries: UnionEntry[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const propIds = entries.filter((e) => e.id.startsWith("proposal:")).map((e) => e.id.slice(9));
  if (propIds.length) {
    const rows = await db().select({ id: schema.aiProposals.id, business: schema.aiProposals.business, fn: schema.aiProposals.fn }).from(schema.aiProposals).where(inArray(schema.aiProposals.id, propIds));
    for (const r of rows) {
      const e = entries.find((x) => x.id === `proposal:${r.id}`)!;
      out.set(e.id, safeTexts({ business: r.business, kind: r.fn, title: e.title }).title);
    }
  }
  return out;
}

export async function journalLines(now = new Date()): Promise<Line[]> {
  const all = await journalUnion({ from: new Date(now.getTime() - HOURS * 3_600_000), to: new Date(now.getTime() + 1000), limit: 120 }, now);
  // What AI and rules did by themselves: no decisions of people, no bare model calls (they are «prepared», not done)
  const mine = all.filter((e) => e.source !== "human" && e.origin !== "approval" && (e.origin !== "ai_run" || e.id.startsWith("proposal:"))).slice(0, MAX_LINES);
  const titles = await safeTitles(mine);
  return mine.map((entry) => ({ entry, title: clip(titles.get(entry.id) ?? entry.title, 70) }));
}

export function renderJournal(lines: Line[], locale: "ru" | "lv" = "ru"): { html: string; keyboard: Keyboard } {
  const head = `<b>${esc(tr(locale, "journal.title"))}</b>`;
  if (!lines.length) return { html: `${head}\n${esc(tr(locale, "journal.empty"))}${linkLine("/autopilot?tab=journal")}`, keyboard: [row(urlButton(tr(locale, "btn.open"), "/autopilot?tab=journal"))] };
  const body = lines.map(({ entry, title }) => {
    const src = tr(locale, `src.${entry.source}`);
    const state = entry.exec ? (entry.exec.state === "undo_window" || entry.exec.state === "scheduled" ? esc(entry.exec.text) : esc(STATE_WORD[entry.exec.state] ?? entry.exec.text)) : "";
    return `${esc(hm(entry.at))} · ${esc(src)} · ${esc(title)}${state ? ` — ${state}` : ""}`;
  });
  // [Отменить] only for rows whose undo window is open (the union sets `undo` only then)
  const undo = lines.filter((l) => l.entry.undo).slice(0, 5).map((l) => {
    const u = l.entry.undo!;
    const data = "runId" in u ? `jr:r:${u.runId}` : `jr:p:${u.proposalId}`;
    return row({ text: `${tr(locale, "btn.undo")} · ${clip(l.title, 28)}`, callback_data: data });
  });
  return { html: [head, ...body].join("\n") + linkLine("/autopilot?tab=journal"), keyboard: [...undo, row(urlButton(tr(locale, "btn.open"), "/autopilot?tab=journal"))] };
}

export async function handleJournal(chatId: string, user: User, now = new Date()): Promise<void> {
  const s = await sessionFromUser(user);
  const L = localeOf(user);
  if (!canSeeJournal(s)) return void await say(chatId, esc(tr(L, "journal.noaccess")));
  const m = renderJournal(await journalLines(now), L);
  await say(chatId, m.html, m.keyboard);
}

/** Снять автоотправки запуска правила: задачи из шагов и сама задача (как `/api/autopilot/undo`). */
async function undoRun(runId: string, by: string): Promise<boolean> {
  const { cancelScheduledSend } = await import("../engine/actions");
  const [run] = await db().select({ steps: schema.automationRuns.steps, entityType: schema.automationRuns.entityType, entityId: schema.automationRuns.entityId })
    .from(schema.automationRuns).where(eq(schema.automationRuns.id, runId));
  if (!run) return false;
  const ids: string[] = [];
  for (const st of run.steps) { const o = st.output as { taskId?: unknown } | undefined; if (o && typeof o.taskId === "string") ids.push(o.taskId); }
  if (run.entityType === "task" && run.entityId) ids.push(run.entityId);
  let n = 0;
  for (const id of new Set(ids)) if (await cancelScheduledSend(id, by)) n++;
  return n > 0;
}

/** `jr:list` — the journal; `jr:r:<runId>` / `jr:p:<proposalId>` — «Отменить» in the window. */
export async function handleJournalCallback(q: TgCallback, chatId: string, user: User, session: Session, step: string, id?: string) {
  const L = localeOf(user);
  if (!canSeeJournal(session)) return void await answer(q.id, tr(L, "journal.noaccess"));
  if (step === "list") { await answer(q.id); return void await handleJournal(chatId, user); }
  if ((step !== "r" && step !== "p") || !id || !/^[0-9a-f-]{36}$/i.test(id)) return void await answer(q.id);
  if (!canUndo(session)) return void await answer(q.id, "Отменить может владелец или тот, кто утверждает решения.");
  let ok = false;
  try {
    if (step === "p") { const { cancelProposal } = await import("../ai/loop/proposals"); ok = await cancelProposal(id, session.userId); }
    else ok = await undoRun(id, session.userId);
  } catch (e) { console.error("[pult:journal]", (e as Error).message); }
  if (!ok) return void await answer(q.id, tr(L, "journal.undo.late"));
  await answer(q.id, tr(L, "journal.undo.ok"));
  // the button goes, the other rows of the message stay
  const mid = q.message?.message_id;
  const kb = q.message?.reply_markup?.inline_keyboard;
  const t = telegramTransport();
  if (mid != null && kb && t?.editKeyboard) {
    const next = kb.map((r) => r.filter((b) => b.callback_data !== q.data)).filter((r) => r.length);
    return void await t.editKeyboard(chatId, mid, next).catch(() => undefined);
  }
  await clearKeyboard(chatId, mid);
}
