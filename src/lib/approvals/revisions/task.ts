/**
 * Версия 2 для задач команде (`task.assign`, `task.stuck`): текст задачи, исполнитель, срок.
 * Текст переписывает ИИ (чисел и ссылок не добавляет), исполнителя и срок выбирает КОД: имя из комментария ищется среди активных
 * сотрудников бизнеса (однозначно или никак), срок — из слов «сегодня / завтра / послезавтра» или числа дней в комментарии.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Approval } from "@/lib/db/schema";
import { defineAgent } from "@/lib/ai/define-agent";
import { textHasSpecialCategory } from "@/lib/ai/classes";
import { addRigaDays, dm } from "@/lib/time";
import { t as tl } from "@/i18n";
import { hash } from "../registry";
import { digitsOf } from "./text";
import { refuse, type PrepareOutcome, type RevisionHandler } from "./types";

export const TaskReviseInput = z.object({ approvalId: z.string().uuid(), comment: z.string().max(2000) });
export type TaskReviseInput = z.infer<typeof TaskReviseInput>;
export const TaskReviseOutput = z.object({
  title: z.string().min(3).max(200).meta({ title: "Task text", description: "See the field name; answer in the language of the owner comment" }),
  assignee_name: z.string().max(60).nullable().default(null).meta({ title: "Assignee", description: "See the field name; answer in the language of the owner comment" }),
  due_days: z.number().int().min(0).max(60).nullable().default(null).meta({ title: "Due, days from today", description: "See the field name; answer in the language of the owner comment" }),
  changes: z.string().max(160).meta({ title: "What changed", description: "One short sentence in Russian" }),
});
export type TaskReviseOutput = z.infer<typeof TaskReviseOutput>;

export const TASK_REVISE_RULES = [
  "You rework ONE task for a team member by the owner's comment: its text, the person and the deadline. Write the text in the language of the original.",
  "Do exactly what the comment asks and keep the rest of the text. Never add numbers, dates, prices or links that are not in the original text or in the comment.",
  "assignee_name: the name of the person from the comment exactly as written, otherwise null. due_days: days from today, only if the comment names a deadline, otherwise null.",
  "In `changes` write one short sentence in Russian: what was changed. Rules of the owner (facts.owner_rules), if present, are mandatory.",
].join("\n");

const DUE_WORDS: [RegExp, number][] = [[/послезавтра|day after tomorrow/i, 2], [/завтра|tomorrow/i, 1], [/сегодня|today/i, 0], [/через неделю|на неделе|next week/i, 7]];
/** Срок, который комментарий действительно называет (код, не ИИ). */
export function dueFromComment(days: number, comment: string): boolean {
  if (DUE_WORDS.some(([re, d]) => d === days && re.test(comment))) return true;
  return digitsOf(comment).has(String(days));
}

type U = { id: string; name: string };
const norm = (s: string) => s.toLowerCase().replace(/\u0451/g, String.fromCharCode(0x435)).trim();
/** Однозначное совпадение имени из комментария с сотрудником («Анне» → «Анна К.»); иначе null. */
export function matchUser(query: string, users: U[]): U | null {
  const q = norm(query);
  if (q.length < 2) return null;
  const hits = users.filter((u) => { const first = norm(u.name).split(/\s+/)[0] ?? ""; const k = Math.max(3, Math.min(first.length, q.length) - 1); return first.length >= 2 && first.slice(0, k) === q.slice(0, k); });
  return hits.length === 1 ? hits[0] : null;
}

const live = (a: Approval) => ({ ...a.payload, ...(a.editedPayload ?? {}) }) as { description?: unknown; assigneeId?: unknown; dueAt?: unknown };

async function team(a: Approval): Promise<U[]> {
  const rows = await db().select({ id: schema.users.id, name: schema.users.name, businesses: schema.users.businesses }).from(schema.users).where(eq(schema.users.active, true));
  return rows.filter((u) => !a.business || u.businesses.includes(a.business) || (u.businesses?.length ?? 0) === 0).map((u) => ({ id: u.id, name: u.name }));
}

export const taskReviseAgent = defineAgent<TaskReviseInput, TaskReviseOutput>({
  key: "card_task_reviser", version: 1, title: "Task version 2 from a comment",
  purpose: "Rework a task for a team member by the owner's comment: text, person, deadline.",
  input: TaskReviseInput, output: TaskReviseOutput, model: "fast", feature: "revision", manualStep: false, approval: null,
  instructions: TASK_REVISE_RULES,
  budgetHint: { maxOutputTokens: 500, timeoutMs: 30_000 },
  async context(_e, input) {
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, input.approvalId));
    if (!a) throw new Error(tl("decisions.revise.kartochkuNelzyaPeredelat"));
    return {
      business: a.business, classes: ["C1"], specialCategory: textHasSpecialCategory(input.comment) || textHasSpecialCategory(a.title),
      facts: { current_text: a.title, owner_comment: input.comment.slice(0, 600) },
    };
  },
  validate(out, ctx) {
    const cur = String(ctx.facts.current_text ?? ""), comment = String(ctx.facts.owner_comment ?? "");
    const issues: string[] = [];
    const allowed = new Set([...digitsOf(cur), ...digitsOf(comment)]);
    if ([...digitsOf(out.title)].some((d) => !allowed.has(d))) issues.push("New number in the task text");
    if (/https?:\/\/|www\./i.test(out.title) && !/https?:\/\/|www\./i.test(cur + comment)) issues.push("New link in the task text");
    return issues;
  },
});

export const taskHandler: RevisionHandler = {
  kinds: ["task.assign", "task.stuck"],

  async refusal(a) {
    if (a.entityType === "task" && a.entityId) {
      const [t] = await db().select({ done: schema.tasks.done }).from(schema.tasks).where(eq(schema.tasks.id, a.entityId));
      if (!t || t.done) return tl("decisions.revise.refuseTaskDone");
    }
    return null;
  },

  async prepare(a, comment): Promise<PrepareOutcome> {
    if (textHasSpecialCategory(comment) || textHasSpecialCategory(a.title)) return refuse(tl("decisions.revise.refuseHealth"));
    const { runAgent } = await import("@/lib/ai/run-agent");
    const { SYSTEM } = await import("@/lib/mutate");
    const r = await runAgent<TaskReviseInput, TaskReviseOutput>("card_task_reviser", { type: "approval", id: a.id }, { approvalId: a.id, comment }, SYSTEM, {
      idempotencyKey: `revise:${a.id}:${hash(comment).slice(0, 12)}`, business: a.business, noManualStep: true,
    });
    const badAnswer = tl("decisions.revise.badAnswer");
    if (r.mode !== "ai" && (r.reason === "ai_failed" || r.issues?.length)) return { ok: false, code: "bad_answer", message: badAnswer };
    if (r.mode !== "ai" || !r.output) return { ok: false, code: "ai_unavailable", message: tl("decisions.revise.aiUnavailable", { reason: r.reasonText ?? tl("decisions.revise.noAnswer") }) };
    const out = r.output;
    const cur = live(a);
    const notes: string[] = [];
    const payload: Record<string, unknown> = { ...a.payload };
    const rows = [...((a.preview.rows as [string, string][] | undefined) ?? [])];
    const setRow = (k: string, v: string) => { const i = rows.findIndex((x) => x[0] === k); if (i >= 0) rows[i] = [k, v]; else rows.push([k, v]); };

    let assignee: U | null = null;
    if (out.assignee_name) {
      if (!comment.toLowerCase().includes(out.assignee_name.toLowerCase().slice(0, 3))) return { ok: false, code: "bad_answer", message: badAnswer };
      assignee = matchUser(out.assignee_name, await team(a));
      if (assignee) { payload.assigneeId = assignee.id; setRow(tl("decisions.revise.rowAssignee"), assignee.name); }
      else notes.push(tl("decisions.revise.taskNoPerson", { name: out.assignee_name }));
    }
    let dueAt: Date | null = null;
    if (out.due_days !== null) {
      if (!dueFromComment(out.due_days, comment)) return { ok: false, code: "bad_answer", message: badAnswer };
      dueAt = addRigaDays(new Date(), out.due_days);
      payload.dueAt = dueAt.toISOString();
      setRow(tl("decisions.revise.rowDue"), dm(dueAt));
    }
    const title = out.title.trim().slice(0, 200);
    const textChanged = title !== a.title.trim();
    if (!textChanged && !assignee && !dueAt) return { ok: false, code: "bad_answer", message: notes[0] ?? tl("decisions.revise.issueUnchanged") };
    const was = [a.title, typeof cur.dueAt === "string" ? tl("decisions.revise.taskDueLine", { date: dm(new Date(cur.dueAt)) }) : ""].filter(Boolean).join("\n");
    const now = [title, assignee ? tl("decisions.revise.taskWhoLine", { name: assignee.name }) : "", dueAt ? tl("decisions.revise.taskDueLine", { date: dm(dueAt) }) : ""].filter(Boolean).join("\n");
    const changes = [out.changes || tl("decisions.revise.taskChanged"), ...notes].join(". ");
    return {
      ok: true, plan: {
        aiRunId: r.runId, changes, title, payload, preview: { ...a.preview, rows, text: title },
        was: { title: a.title, text: was }, now: { title, text: now },
      },
    };
  },
};
