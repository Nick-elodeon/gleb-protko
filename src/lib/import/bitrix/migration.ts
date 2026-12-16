/**
 * Страница «Переезд из Битрикса» (0059): план на две недели с датами, состояние шагов, что подключено и куда переезжает,
 * сколько уже перенесено, чек-лист дня WhatsApp. Даты и отметки лежат в настройках (`migration.plan`, `migration.checklist`).
 * Чистые функции (`migrationDay`, `planSteps`) отделены от чтения базы: их проверяют тесты.
 */
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSetting, setSetting } from "@/lib/settings";
import type { MigrationPlan } from "@/lib/settings-defaults";
import { BITRIX_SYSTEM as SYS } from "./protocol";
import { lastDoneRun } from "./export";

export const DAY_MS = 86_400_000;
export const dayNum = (day: string) => Math.floor(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
export const isoDay = (d: Date, tz = "Europe/Riga") => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

const has = (d: string | null | undefined): d is string => !!d;

/** «День N из M» пока переезд идёт (от старта; total — до дня выключения Битрикса включительно, если он назначен); иначе null. */
export function migrationDay(plan: MigrationPlan, today: string): { day: number; total: number | null } | null {
  if (!has(plan.startDay)) return null;
  const day = dayNum(today) - dayNum(plan.startDay) + 1;
  if (day < 1) return null;
  if (!has(plan.offDay)) return { day, total: null };
  const total = dayNum(plan.offDay) - dayNum(plan.startDay) + 1;
  if (total < 1 || day > total) return null;
  return { day, total };
}

export type StepId = "firstExport" | "mail" | "meta" | "parallel" | "whatsapp" | "finalExport" | "off";
export type StepStatus = "done" | "now" | "wait" | "next" | "failed";
export type PlanStep = { id: StepId; date: string | null; dateEnd?: string | null; status: StepStatus };
export type RunFact = "none" | "queued" | "running" | "done" | "failed" | "cancelled";
export type PlanFacts = { firstRun: RunFact; finalRunDone: boolean; mailReady: boolean; metaReady: boolean; checklistDone: boolean };

/** Шаги плана и их состояние только по фактам (прогон, подключённый ящик, каналы Meta, отметки) и назначенным датам. */
export function planSteps(plan: MigrationPlan, today: string, f: PlanFacts): PlanStep[] {
  const t = dayNum(today);
  const set = (d: string) => has(d);
  const on = (d: string) => set(d) && t === dayNum(d), past = (d: string) => set(d) && t > dayNum(d), before = (d: string) => set(d) && t < dayNum(d);
  const firstExport: StepStatus = f.firstRun === "done" ? "done" : f.firstRun === "failed" ? "failed" : f.firstRun === "queued" || f.firstRun === "running" ? "now" : "next";
  return [
    { id: "firstExport", date: plan.startDay || null, status: firstExport },
    { id: "mail", date: null, status: f.mailReady ? "done" : "wait" },
    { id: "meta", date: null, status: f.metaReady ? "done" : "wait" },
    { id: "parallel", date: plan.startDay || null, dateEnd: plan.offDay || null, status: !set(plan.startDay) || before(plan.startDay) ? "next" : past(plan.offDay) ? "done" : "now" },
    { id: "whatsapp", date: plan.whatsappDay || null, status: f.checklistDone ? "done" : !set(plan.whatsappDay) ? "wait" : on(plan.whatsappDay) || past(plan.whatsappDay) ? "now" : "next" },
    { id: "finalExport", date: plan.finalDay || null, status: f.finalRunDone ? "done" : !set(plan.finalDay) ? "wait" : on(plan.finalDay) || past(plan.finalDay) ? "now" : "next" },
    { id: "off", date: plan.offDay || null, status: !set(plan.offDay) ? "wait" : past(plan.offDay) ? "done" : on(plan.offDay) ? "now" : "next" },
  ];
}

/** Порядок пунктов чек-листа дня WhatsApp. Кто и когда отметил — только из сохранённых отметок. */
export const CHECKLIST = ["backup", "lastExport", "unlink", "connect", "test", "bothWays", "templates"] as const;
export type ChecklistId = (typeof CHECKLIST)[number];
export const CHECKLIST_IDS = [...CHECKLIST] as unknown as [ChecklistId, ...ChecklistId[]];

/** Даты плана: назначенные идут по порядку старт ≤ день WhatsApp ≤ финальная выгрузка ≤ выключение (пустая — не назначена); иначе ключ ошибки. */
export function planError(p: MigrationPlan): string | null {
  const ok = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && isoOf(d) === d;
  const given = [p.startDay, p.whatsappDay, p.finalDay, p.offDay].filter(has);
  if (!given.every(ok)) return "migration.err.planDate";
  const nums = given.map(dayNum);
  if (nums.some((n, i) => i > 0 && n < nums[i - 1])) return "migration.err.planOrder";
  if (has(p.startDay) && has(p.offDay) && dayNum(p.offDay) - dayNum(p.startDay) > 120) return "migration.err.planLong";
  return null;
}
const isoOf = (d: string) => new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10);

/** Сохранённый план; без сохранённого старта он берётся из первого прогона выгрузки (иначе сегодня). Остальные даты — пусто, пока владелец не назначит. */
export async function getPlan(): Promise<MigrationPlan> { return (await planWithSource()).plan; }
export async function planWithSource(now = new Date()): Promise<{ plan: MigrationPlan; startFrom: "saved" | "run" | "today" }> {
  const saved = await getSetting("migration.plan");
  if (has(saved.startDay)) return { plan: saved, startFrom: "saved" };
  const R = schema.bitrixExportRuns;
  const [first] = await db().select({ at: R.createdAt }).from(R).orderBy(sql`${R.createdAt} asc`).limit(1);
  if (first) return { plan: { ...saved, startDay: isoDay(first.at) }, startFrom: "run" };
  return { plan: { ...saved, startDay: isoDay(now) }, startFrom: "today" };
}
export async function savePlan(p: MigrationPlan): Promise<void> { await setSetting("migration.plan", p); }

export async function setChecklist(id: ChecklistId, done: boolean, who: { userId: string; name: string | null }): Promise<void> {
  const cur = await getSetting("migration.checklist");
  const next = { done: { ...cur.done } };
  if (done) next.done[id] = { by: who.userId, byName: who.name, at: new Date().toISOString() };
  else delete next.done[id];
  await setSetting("migration.checklist", next);
}

/** Для сайдбара: «день N/M», пока переезд идёт. Только владелец. */
export async function navMigration(): Promise<{ day: number; total: number | null } | null> {
  try { const { plan, startFrom } = await planWithSource(); return startFrom === "today" ? null : migrationDay(plan, isoDay(new Date())); } catch { return null; }
}

// ------------------------------------------------------------------ перенесено

export type Moved = { contacts: number; companies: number; deals: number; stages: number; chats: number; files: number; fileBytes: number; notes: number };

export async function movedCounts(): Promise<Moved> {
  const R = schema.externalRefs;
  const rows = await db().select({ kind: R.kind, n: sql<number>`count(*)::int` }).from(R)
    .where(and(eq(R.system, SYS), inArray(R.kind, ["contact", "company", "deal", "lead", "olChat", "file", "comment", "activity"]))).groupBy(R.kind);
  const stages = await db().select({ n: sql<number>`count(*)::int` }).from(R).where(and(eq(R.system, SYS), eq(R.kind, "status"), like(R.externalId, "DEAL_STAGE%")));
  const [bytes] = await db().select({ b: sql<string>`coalesce(sum(${schema.assets.bytes}), 0)::text` }).from(schema.assets).where(eq(schema.assets.source, SYS));
  const n = (k: string) => rows.find((r) => r.kind === k)?.n ?? 0;
  return { contacts: n("contact"), companies: n("company"), deals: n("deal") + n("lead"), stages: stages[0]?.n ?? 0, chats: n("olChat"), files: n("file"), fileBytes: Number(bytes?.b ?? 0), notes: n("comment") + n("activity") };
}

// ------------------------------------------------------------------ что подключено → куда

export type RouteId = "whatsapp" | "instagram" | "facebook" | "form" | "widget" | "chat";
export type RouteStatus = "done" | "day" | "meta" | "later";
/** Куда переезжает каждая вещь Контакт-центра Битрикса; статус «Готово» ставят только факты (`routeStatus`), иначе — «впереди / ждём». */
export const ROUTES: { id: RouteId; status: RouteStatus }[] = [
  { id: "whatsapp", status: "day" }, { id: "instagram", status: "meta" }, { id: "facebook", status: "meta" },
  { id: "form", status: "later" }, { id: "widget", status: "later" }, { id: "chat", status: "later" },
];

export type LiveChannels = { mail: boolean; whatsapp: boolean; instagram: boolean; facebook: boolean; forms: boolean };

/**
 * Что уже работает в панели — только по данным «Каналов». Подключённый и НЕ помеченный «Пока в Битриксе» аккаунт (`channel_accounts`
 * + настроенное на сервере, `envAccounts`): WhatsApp / Instagram — у обоих бизнесов, Messenger — страница. Ящик — подключённый
 * `mail_box`. Формы — заведён хотя бы один сайт (как карточка «Формы сайта»). Ошибка чтения — «не знаем» (false).
 */
export async function liveChannels(): Promise<LiveChannels> {
  const out: LiveChannels = { mail: false, whatsapp: false, instagram: false, facebook: false, forms: false };
  try {
    const { listAccounts, envAccounts } = await import("../../channels/accounts");
    const rows = [...(await listAccounts()), ...envAccounts()].filter((a) => a.status === "connected" && !a.inBitrix);
    const both = (ch: string) => (["homestory", "polar"] as const).every((b) => rows.some((a) => a.channel === ch && a.business === b));
    out.whatsapp = both("whatsapp");
    out.instagram = both("instagram");
    out.facebook = rows.some((a) => a.channel === "messenger");
  } catch { /* не знаем */ }
  try {
    const mail = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials).where(and(eq(schema.integrationCredentials.provider, "mail_box"), eq(schema.integrationCredentials.status, "active"))).limit(1);
    out.mail = mail.length > 0;
  } catch { /* не знаем */ }
  try {
    const sites = await db().select({ n: sql<number>`count(*)::int` }).from(schema.trackingSites);
    out.forms = (sites[0]?.n ?? 0) > 0;
  } catch { /* не знаем */ }
  return out;
}

/** Статус строки таблицы «куда переезжает»: «Готово» только если это реально подключено в панели. */
export function routeStatus(id: RouteId, base: RouteStatus, live: LiveChannels): RouteStatus {
  if (id === "whatsapp" && live.whatsapp) return "done";
  if (id === "instagram" && live.instagram) return "done";
  if (id === "facebook" && live.facebook) return "done";
  if ((id === "form" || id === "widget") && live.forms) return "done";
  return base;
}

// ------------------------------------------------------------------ всё для страницы

export type MigrationState = {
  plan: MigrationPlan; startFrom: "saved" | "run" | "today"; today: string; day: { day: number; total: number | null } | null;
  steps: PlanStep[]; moved: Moved; live: LiveChannels;
  routes: { id: RouteId; status: RouteStatus }[];
  checklist: { id: ChecklistId; by: string | null; byName: string | null; at: string | null; auto: boolean }[];
  lastExportAt: string | null; lastFullAt: string | null;
  /** Последний прогон (любой): пока нет законченного, страница показывает его, а не «выгрузок не было». */
  lastRun: { status: RunFact; mode: "full" | "delta"; at: string } | null;
};

export async function migrationState(now = new Date()): Promise<MigrationState> {
  const [{ plan, startFrom }, cl, live, moved, last] = await Promise.all([planWithSource(now), getSetting("migration.checklist"), liveChannels(), movedCounts(), lastDoneRun()]);
  const today = isoDay(now);
  const R = schema.bitrixExportRuns;
  const [full] = await db().select({ at: R.finishedAt }).from(R).where(and(eq(R.status, "done"), eq(R.mode, "full"))).orderBy(sql`${R.finishedAt} desc`).limit(1);
  const [latest] = await db().select({ status: R.status, mode: R.mode, at: R.createdAt }).from(R).orderBy(sql`${R.createdAt} desc`).limit(1);
  const [firstFull] = await db().select({ status: R.status }).from(R).where(eq(R.mode, "full")).orderBy(sql`${R.createdAt} desc`).limit(1);
  const lastDay = last?.finishedAt ? isoDay(last.finishedAt) : null;
  // «Последняя выгрузка чатов» ставит система: прогон с открытыми линиями закончился в день WhatsApp или позже
  const lastChats = !!last && !!lastDay && has(plan.whatsappDay) && dayNum(lastDay) >= dayNum(plan.whatsappDay) && !!last.counts?.olChats;
  const checklist = CHECKLIST.map((id) => {
    const d = cl.done[id];
    const auto = id === "lastExport" && lastChats && !d;
    return { id, by: d?.by ?? (auto ? "system" : null), byName: d?.byName ?? null, at: d?.at ?? (auto ? last!.finishedAt!.toISOString() : null), auto };
  });
  const checklistDone = checklist.every((c) => c.at);
  const finalRunDone = !!last && !!lastDay && has(plan.finalDay) && dayNum(lastDay) >= dayNum(plan.finalDay);
  const firstRun: RunFact = full ? "done" : ((firstFull?.status ?? "none") as RunFact);
  const steps = planSteps(plan, today, { firstRun, finalRunDone, mailReady: live.mail, metaReady: live.instagram && live.facebook, checklistDone });
  return {
    plan, startFrom, today, day: startFrom === "today" ? null : migrationDay(plan, today), steps, moved, live,
    routes: ROUTES.map((r) => ({ id: r.id, status: routeStatus(r.id, r.status, live) })),
    checklist, lastExportAt: last?.finishedAt?.toISOString() ?? null, lastFullAt: full?.at?.toISOString() ?? null,
    lastRun: latest ? { status: latest.status as RunFact, mode: latest.mode, at: latest.at.toISOString() } : null,
  };
}
