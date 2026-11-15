/** Read side of the lab: the board (Цикл), knowledge (Знания), «похоже на…», the card of one item. */
import { and, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { Approval, LabItem, LabMeasurement, LabReport, Task } from "../db/schema";
import type { Session } from "../auth";
import { pendingApprovalsFor } from "../approvals";
import { aiStepOf } from "../ai/manual";
import type { AiStepPayload } from "../ai/run-agent";
import { bindingsOf } from "../metrics/index";
import { NotFound } from "../crm/errors";
import { ymd } from "../time";
import { expData, getItem, ideaBody, L, mayWrite } from "./core";
import { evaluate, measurementsOf } from "./measure";
import { labMetric } from "./metrics";
import { reportsOf } from "./reports";
import { BOARD_COLUMNS, LAB_APPROVAL, columnOf, labCode, type BoardColumn } from "./types";
import { dayDiff, plural, type VerdictResult } from "./verdict";

export type BoardCard = {
  id: string; number: number; code: string; kind: LabItem["kind"]; title: string; step: LabItem["step"]; column: BoardColumn | null;
  business: LabItem["business"]; ownerId: string | null; ownerName: string | null; verdict: LabItem["verdict"];
  /** «ждёт апрува», «шаг у вас в Решениях», «ИИ готовит…»: derived from open approvals and manual steps. */
  note: string; noteKind: "approval" | "step" | "idea" | null;
  progress: { day: number; of: number } | null;
  /** One line of the live verdict for running and finished tests. */
  verdictLine: { word: string; reason: string } | null;
  ai: boolean; snippet: string; createdAt: string;
};

const APPROVAL_NOTE: Record<string, string> = {
  [LAB_APPROVAL.hypotheses]: "ждёт апрува", [LAB_APPROVAL.launch]: "запуск ждёт апрува", [LAB_APPROVAL.report]: "итог ждёт решения", [LAB_APPROVAL.decision]: "решение ждёт апрува",
};
const STEP_NOTE: Record<string, string> = {
  hypothesis_generator: "гипотезы: шаг у вас в «Решениях»", experiment_designer: "план: шаг у вас в «Решениях»", results_analyst: "итог: шаг у вас в «Решениях»", conclusion_author: "решение: шаг у вас в «Решениях»",
};

const bizScope = (s: Session): SQL | undefined => (s.businesses.length >= 2 ? undefined : or(isNull(L.business), inArray(L.business, s.businesses)));

async function ownerNames(ids: (string | null)[]): Promise<Map<string, string>> {
  const u = [...new Set(ids.filter((x): x is string => !!x))];
  if (!u.length) return new Map();
  const rows = await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, u));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function openNotes(ids: string[]): Promise<{ appr: Map<string, Approval>; steps: Map<string, Task> }> {
  if (!ids.length) return { appr: new Map(), steps: new Map() };
  const A = schema.approvals;
  const appr = await db().select().from(A).where(and(eq(A.status, "pending"), eq(A.entityType, "lab_item"), inArray(A.entityId, ids)));
  const steps = await db().select().from(schema.tasks).where(and(eq(schema.tasks.kind, "ai_step"), eq(schema.tasks.subjectType, "lab_item"), inArray(schema.tasks.subjectId, ids), eq(schema.tasks.done, false)));
  return { appr: new Map(appr.map((a) => [a.entityId!, a])), steps: new Map(steps.map((t) => [t.subjectId!, t])) };
}

export async function toCards(items: LabItem[], now = new Date()): Promise<BoardCard[]> {
  const names = await ownerNames(items.map((i) => i.ownerId));
  const { appr, steps } = await openNotes(items.map((i) => i.id));
  const out: BoardCard[] = [];
  for (const it of items) {
    const d = it.kind === "experiment" ? expData(it) : null;
    const a = appr.get(it.id), t = steps.get(it.id);
    const live = it.kind === "experiment" && ["running", "result", "decision", "closed"].includes(it.step) ? await evaluate(it, now) : null;
    const progress = it.step === "running" && it.startedAt && d?.duration_days ? { day: Math.min(d.duration_days, Math.max(1, dayDiff(ymd(it.startedAt), ymd(now)) + 1)), of: d.duration_days } : null;
    const stepAgent = t ? String((t.data as { aiStep?: { agentKey?: string } }).aiStep?.agentKey ?? "") : "";
    out.push({
      id: it.id, number: it.number, code: labCode(it.number), kind: it.kind, title: it.title, step: it.step, column: columnOf(it), business: it.business,
      ownerId: it.ownerId, ownerName: it.ownerId ? names.get(it.ownerId) ?? null : null, verdict: it.verdict,
      note: a ? APPROVAL_NOTE[a.kind] ?? "ждёт апрува" : t ? STEP_NOTE[stepAgent] ?? "шаг у вас в «Решениях»" : it.statusNote,
      noteKind: a ? "approval" : t ? "step" : null, progress,
      verdictLine: live ? { word: live.word, reason: live.reason } : null,
      ai: !!d && d.authored_by === "ai", snippet: it.kind === "idea" ? ideaBody(it).slice(0, 140) : d ? [d.if && (/^если\s/i.test(d.if) ? d.if : `Если ${d.if}`), d.then && `то ${d.then}`].filter(Boolean).join(", ").slice(0, 160) : "",
      createdAt: it.createdAt.toISOString(),
    });
  }
  return out;
}

export type WaitingChip = { kind: string; label: string; count: number; href: string };
export type Board = { columns: Record<BoardColumn, BoardCard[]>; waiting: WaitingChip[]; counts: { ideas: number; learnings: number; closedHidden: number } };

export async function loadBoard(s: Session, opts: { business?: string; now?: Date } = {}): Promise<Board> {
  const now = opts.now ?? new Date();
  const biz = opts.business === "polar" || opts.business === "homestory" ? or(isNull(L.business), eq(L.business, opts.business)) : undefined;
  const live = and(bizScope(s), biz, sql`((${L.kind} = 'idea' and ${L.step} in ('new','triaged')) or (${L.kind} = 'experiment' and (${L.step} in ('hypothesis','plan','running','result','decision') or (${L.step} = 'closed' and ${L.updatedAt} > now() - interval '30 days'))))`);
  const items = await db().select().from(L).where(live).orderBy(desc(L.updatedAt)).limit(300);
  const cards = await toCards(items, now);
  const columns = Object.fromEntries(BOARD_COLUMNS.map((c) => [c.id, [] as BoardCard[]])) as Record<BoardColumn, BoardCard[]>;
  for (const c of cards) if (c.column) columns[c.column].push(c);
  const [{ n: learnings }] = await db().select({ n: sql<number>`count(*)::int` }).from(L).where(and(eq(L.kind, "learning"), bizScope(s)));
  const waiting: WaitingChip[] = [];
  for (const [kind, label] of [[LAB_APPROVAL.hypotheses, "гипотез на апрув"], [LAB_APPROVAL.launch, "запусков на апрув"], [LAB_APPROVAL.report, "итогов на решение"], [LAB_APPROVAL.decision, "решений на апрув"]] as const) {
    const n = (await pendingApprovalsFor(s, { kind })).length;
    if (n) waiting.push({ kind, label, count: n, href: `/decisions?kind=${kind}` });
  }
  const steps = await db().select({ id: schema.tasks.id }).from(schema.tasks).where(and(eq(schema.tasks.kind, "ai_step"), eq(schema.tasks.subjectType, "lab_item"), eq(schema.tasks.done, false), or(eq(schema.tasks.assigneeId, s.userId), isNull(schema.tasks.assigneeId))));
  if (steps.length) waiting.push({ kind: "ai_step", label: "шагов ждут вас", count: steps.length, href: "/tasks" });
  return { columns, waiting, counts: { ideas: columns.ideas.length, learnings, closedHidden: 0 } };
}

// ------------------------------------------------------------------ knowledge

export type LearningCard = { id: string; code: string; statement: string; verdict: LabItem["verdict"]; business: LabItem["business"]; experimentId: string | null; experimentCode: string | null; experimentTitle: string | null; createdAt: string; scope: string };

export async function loadLearnings(s: Session, q = ""): Promise<LearningCard[]> {
  const rows = await db().select().from(L).where(and(eq(L.kind, "learning"), bizScope(s))).orderBy(desc(L.createdAt)).limit(200);
  const needle = q.trim().toLowerCase();
  const exps = await db().select().from(L).where(inArray(L.id, rows.map((r) => r.parentId).filter((x): x is string => !!x)));
  const byId = new Map(exps.map((e) => [e.id, e]));
  return rows.filter((r) => !needle || `${r.title} ${JSON.stringify(r.data)}`.toLowerCase().includes(needle)).map((r) => {
    const e = r.parentId ? byId.get(r.parentId) : null;
    const d = r.data as { statement?: string; scope?: string };
    return { id: r.id, code: labCode(r.number), statement: d.statement ?? r.title, verdict: r.verdict, business: r.business, experimentId: e?.id ?? null, experimentCode: e ? labCode(e.number) : null, experimentTitle: e?.title ?? null, createdAt: r.createdAt.toISOString(), scope: d.scope ?? "" };
  });
}

// ------------------------------------------------------------------ «похоже на…»

const stems = (text: string): Set<string> => new Set(
  (text.toLowerCase().match(/[a-zа-яёāčēģīķļņšūž]{4,}/gi) ?? []).map((w) => w.slice(0, 5)),
);
const VERDICT_WORDS: Record<string, string> = { works: "сработал", doesnt: "не сработал", unclear: "результат неясен", no_data: "данных не было" };

function ago(d: Date, now: Date): string {
  const days = Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  if (days < 1) return "сегодня";
  if (days < 14) return `${days} ${plural(days, ["день", "дня", "дней"])} назад`;
  const m = Math.floor(days / 30);
  if (m < 1) return `${Math.floor(days / 7)} нед назад`;
  return `${m} ${plural(m, ["месяц", "месяца", "месяцев"])} назад`;
}

export type Similar = { id: string; code: string; title: string; kind: LabItem["kind"]; step: string; verdict: LabItem["verdict"]; label: string };

/** Deterministic, by words (no model): ideas, tests and knowledge that talk about the same thing. */
export async function similarTo(s: Session, text: string, opts: { business?: LabItem["business"]; excludeId?: string; now?: Date } = {}): Promise<Similar[]> {
  const q = stems(text);
  if (q.size === 0) return [];
  const now = opts.now ?? new Date();
  const rows = await db().select().from(L).where(and(bizScope(s), sql`not (${L.kind} = 'idea' and ${L.step} in ('merged','rejected'))`)).orderBy(desc(L.updatedAt)).limit(400);
  const scored = rows.filter((r) => r.id !== opts.excludeId).map((r) => {
    const d = r.data as Record<string, unknown>;
    const body = `${r.title} ${d.body ?? ""} ${d.if ?? ""} ${d.then ?? ""} ${d.statement ?? ""}`;
    const st = stems(body);
    let shared = 0;
    for (const w of q) if (st.has(w)) shared++;
    return { r, shared };
  }).filter((x) => x.shared >= 2 || (q.size <= 2 && x.shared >= 1)).sort((a, b) => b.shared - a.shared || b.r.updatedAt.getTime() - a.r.updatedAt.getTime()).slice(0, 3);
  return scored.map(({ r }) => {
    const what = r.kind === "learning" ? `знание${r.verdict ? `, ${VERDICT_WORDS[r.verdict]}` : ""}` : r.kind === "idea" ? "идея" : r.step === "closed" || r.step === "decision" || r.step === "result" ? (r.verdict ? VERDICT_WORDS[r.verdict] : "закрыт") : r.step === "cancelled" ? "отменён" : "в работе";
    return { id: r.id, code: labCode(r.number), title: r.title, kind: r.kind, step: r.step, verdict: r.verdict, label: `Похоже на ${labCode(r.number)} «${r.title}» (${what}, ${ago(r.createdAt, now)})` };
  });
}

// ------------------------------------------------------------------ one card

export type StepInfo = { taskId: string; agentKey: string; title: string; step: Pick<AiStepPayload, "title" | "form" | "prefill" | "hint" | "reason" | "reasonText" | "step" | "aiDraft">; dueAt: string | null; assigneeId: string | null; assigneeName: string | null };
export type ItemCard = {
  item: LabItem; code: string; parent: { id: string; code: string; title: string; kind: string } | null;
  children: { id: string; code: string; title: string; step: string; verdict: LabItem["verdict"] }[];
  learning: { id: string; code: string; statement: string } | null;
  metric: ReturnType<typeof labMetric>; verdict: VerdictResult | null; measurements: LabMeasurement[]; reports: LabReport[];
  approvals: { id: string; kind: string; title: string; status: string; createdAt: string }[];
  steps: StepInfo[]; links: { posts: number; campaigns: number; deals: number; tasks: number; byVariant: Record<string, number> };
  ownerName: string | null; canWrite: boolean; similar: Similar[];
};

export async function itemCard(s: Session, id: string, now = new Date()): Promise<ItemCard> {
  const item = await getItem(id);
  if (s.businesses.length < 2 && item.business && !s.businesses.includes(item.business)) throw new NotFound("Карточка не найдена: возможно, её уже убрали.");
  const [parent] = item.parentId ? await db().select().from(L).where(eq(L.id, item.parentId)) : [];
  const kids = await db().select().from(L).where(eq(L.parentId, id)).orderBy(L.number);
  const measurements = item.kind === "experiment" ? await measurementsOf(id) : [];
  const verdict = item.kind === "experiment" ? await evaluate(item, now, measurements) : null;
  const A = schema.approvals;
  const aps = await db().select().from(A).where(and(eq(A.entityType, "lab_item"), eq(A.entityId, id))).orderBy(desc(A.createdAt)).limit(20);
  const tasks = await db().select().from(schema.tasks).where(and(eq(schema.tasks.subjectType, "lab_item"), eq(schema.tasks.subjectId, id)));
  const stepNames = await ownerNames(tasks.map((t) => t.assigneeId));
  const steps: StepInfo[] = [];
  for (const t of tasks) {
    const a = aiStepOf(t);
    if (!a || t.done) continue;
    steps.push({ taskId: t.id, agentKey: a.agentKey, title: a.title, step: { title: a.title, form: a.form, prefill: a.prefill, hint: a.hint, reason: a.reason, reasonText: a.reasonText, step: a.step, aiDraft: a.aiDraft }, dueAt: t.dueAt?.toISOString() ?? null, assigneeId: t.assigneeId, assigneeName: t.assigneeId ? stepNames.get(t.assigneeId) ?? null : null });
  }
  const binds = await bindingsOf(id).catch(() => []);
  const byVariant: Record<string, number> = {};
  for (const b of binds) byVariant[b.variant] = (byVariant[b.variant] ?? 0) + 1;
  const names = await ownerNames([item.ownerId]);
  const learning = kids.find((k) => k.kind === "learning");
  return {
    item, code: labCode(item.number), parent: parent ? { id: parent.id, code: labCode(parent.number), title: parent.title, kind: parent.kind } : null,
    children: kids.filter((k) => k.kind !== "learning").map((k) => ({ id: k.id, code: labCode(k.number), title: k.title, step: k.step, verdict: k.verdict })),
    learning: learning ? { id: learning.id, code: labCode(learning.number), statement: String((learning.data as { statement?: string }).statement ?? learning.title) } : null,
    metric: item.kind === "experiment" ? labMetric(expData(item).metric_key) : null, verdict, measurements, reports: item.kind === "experiment" ? await reportsOf(id) : [],
    approvals: aps.map((a) => ({ id: a.id, kind: a.kind, title: a.title, status: a.status, createdAt: a.createdAt.toISOString() })), steps,
    links: { posts: binds.filter((b) => b.entityType === "post").length, campaigns: binds.filter((b) => b.entityType === "campaign").length, deals: binds.filter((b) => b.entityType === "deal").length, tasks: tasks.filter((t) => t.kind !== "ai_step").length, byVariant },
    ownerName: item.ownerId ? names.get(item.ownerId) ?? null : null, canWrite: mayWrite(s, item),
    similar: item.kind === "idea" ? await similarTo(s, `${item.title} ${ideaBody(item)}`, { excludeId: id, now }) : [],
  };
}
