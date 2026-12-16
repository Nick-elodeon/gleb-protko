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

/** «День N из M» пока переезд идёт (от старта до дня выключения Битрикса включительно); иначе null. */
export function migrationDay(plan: MigrationPlan, today: string): { day: number; total: number } | null {
  const total = dayNum(plan.offDay) - dayNum(plan.startDay) + 1;
  const day = dayNum(today) - dayNum(plan.startDay) + 1;
  if (total < 1 || day < 1 || day > total) return null;
  return { day, total };
}

export type StepId = "firstExport" | "mail" | "meta" | "parallel" | "whatsapp" | "finalExport" | "off";
export type StepStatus = "done" | "now" | "wait" | "next";
export type PlanStep = { id: StepId; date: string | null; dateEnd?: string | null; status: StepStatus };
export type PlanFacts = { fullRunDone: boolean; finalRunDone: boolean; mailReady: boolean; metaReady: boolean; checklistDone: boolean };

/** Шаги плана и их состояние по датам и фактам (выгрузка сделана, почта подключена, Meta прошла). */
export function planSteps(plan: MigrationPlan, today: string, f: PlanFacts): PlanStep[] {
  const t = dayNum(today);
  const on = (d: string) => t === dayNum(d), past = (d: string) => t > dayNum(d), before = (d: string) => t < dayNum(d);
  return [
    { id: "firstExport", date: plan.startDay, status: f.fullRunDone ? "done" : before(plan.startDay) ? "next" : "now" },
    { id: "mail", date: null, status: f.mailReady ? "done" : "wait" },
    { id: "meta", date: null, status: f.metaReady ? "done" : "wait" },
    { id: "parallel", date: plan.startDay, dateEnd: plan.offDay, status: past(plan.offDay) ? "done" : before(plan.startDay) ? "next" : "now" },
    { id: "whatsapp", date: plan.whatsappDay, status: f.checklistDone ? "done" : on(plan.whatsappDay) ? "now" : past(plan.whatsappDay) ? "now" : "next" },
    { id: "finalExport", date: plan.finalDay, status: f.finalRunDone ? "done" : on(plan.finalDay) || past(plan.finalDay) ? "now" : "next" },
    { id: "off", date: plan.offDay, status: past(plan.offDay) ? "done" : on(plan.offDay) ? "now" : "next" },
  ];
}

/** Порядок и «кто» пунктов чек-листа дня WhatsApp (как в макете). */
export const CHECKLIST = [
  { id: "backup", who: "owner" },
  { id: "lastExport", who: "system" },
  { id: "unlink", who: "owner" },
  { id: "connect", who: "owner" },
  { id: "test", who: "manager" },
  { id: "bothWays", who: "manager" },
  { id: "templates", who: "system" },
] as const;
export type ChecklistId = (typeof CHECKLIST)[number]["id"];
export const CHECKLIST_IDS = CHECKLIST.map((c) => c.id) as unknown as [ChecklistId, ...ChecklistId[]];

/** Даты плана: старт ≤ день WhatsApp ≤ финальная выгрузка ≤ выключение; иначе текст ошибки (ключ словаря). */
export function planError(p: MigrationPlan): string | null {
  const ok = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`));
  if (![p.startDay, p.whatsappDay, p.finalDay, p.offDay].every(ok)) return "migration.err.planDate";
  if (!(dayNum(p.startDay) <= dayNum(p.whatsappDay) && dayNum(p.whatsappDay) <= dayNum(p.finalDay) && dayNum(p.finalDay) <= dayNum(p.offDay))) return "migration.err.planOrder";
  if (dayNum(p.offDay) - dayNum(p.startDay) > 120) return "migration.err.planLong";
  return null;
}

export async function getPlan(): Promise<MigrationPlan> { return getSetting("migration.plan"); }
export async function savePlan(p: MigrationPlan): Promise<void> { await setSetting("migration.plan", p); }

export async function setChecklist(id: ChecklistId, done: boolean, who: { userId: string; name: string | null }): Promise<void> {
  const cur = await getSetting("migration.checklist");
  const next = { done: { ...cur.done } };
  if (done) next.done[id] = { by: who.userId, byName: who.name, at: new Date().toISOString() };
  else delete next.done[id];
  await setSetting("migration.checklist", next);
}

/** Для сайдбара: «день N/M», пока переезд идёт. Только владелец. */
export async function navMigration(): Promise<{ day: number; total: number } | null> {
  try { return migrationDay(await getPlan(), isoDay(new Date())); } catch { return null; }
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
/** Статические факты Контакт-центра Битрикса и куда это переезжает; статус «живой», если канал уже подключён в панели. */
export const ROUTES: { id: RouteId; status: RouteStatus }[] = [
  { id: "whatsapp", status: "day" }, { id: "instagram", status: "meta" }, { id: "facebook", status: "meta" },
  { id: "form", status: "done" }, { id: "widget", status: "done" }, { id: "chat", status: "later" },
];

export type LiveChannels = { mail: boolean; whatsapp: boolean; instagram: boolean; facebook: boolean };

/**
 * Что уже подключено в панели. Источник — «Каналы» (`channel_accounts` + то, что настроено на сервере, `lib/channels/accounts`):
 * WhatsApp / Instagram — «готово», когда номер / аккаунт подключён у обоих бизнесов; Facebook — подключена страница Messenger;
 * почта — подключённый ящик. Прежние признаки (ключ ящика, «Войти через Meta») остаются запасными; env учитывается через
 * `envAccounts`. Ошибка чтения — «не знаем».
 */
export async function liveChannels(): Promise<LiveChannels> {
  const out: LiveChannels = { mail: false, whatsapp: false, instagram: false, facebook: false };
  try {
    const { listAccounts, envAccounts } = await import("../../channels/accounts");
    const rows = [...(await listAccounts()), ...envAccounts()].filter((a) => a.status === "connected");
    const both = (ch: string) => (["homestory", "polar"] as const).every((b) => rows.some((a) => a.channel === ch && a.business === b));
    out.whatsapp = both("whatsapp");
    out.instagram = both("instagram");
    out.facebook = rows.some((a) => a.channel === "messenger");
    out.mail = rows.some((a) => a.channel === "email");
  } catch { /* не знаем */ }
  try {
    const mail = await db().select({ id: schema.integrationCredentials.id }).from(schema.integrationCredentials).where(and(eq(schema.integrationCredentials.provider, "mail_box"), eq(schema.integrationCredentials.status, "active"))).limit(1);
    out.mail = out.mail || mail.length > 0;
  } catch { /* не знаем */ }
  try {
    const soc = await db().select({ channel: schema.socialConnections.channel }).from(schema.socialConnections).where(and(eq(schema.socialConnections.status, "active"), inArray(schema.socialConnections.channel, ["instagram", "facebook"])));
    out.instagram = out.instagram || soc.some((s) => s.channel === "instagram");
    out.facebook = out.facebook || soc.some((s) => s.channel === "facebook");
  } catch { /* не знаем */ }
  return out;
}

/** Статус строки таблицы «куда переезжает»: подключено в панели — «готово», иначе статический. */
export function routeStatus(id: RouteId, base: RouteStatus, live: LiveChannels): RouteStatus {
  if (id === "whatsapp" && live.whatsapp) return "done";
  if (id === "instagram" && live.instagram) return "done";
  if (id === "facebook" && live.facebook) return "done";
  return base;
}

// ------------------------------------------------------------------ всё для страницы

export type MigrationState = {
  plan: MigrationPlan; today: string; day: { day: number; total: number } | null;
  steps: PlanStep[]; moved: Moved; live: LiveChannels;
  routes: { id: RouteId; status: RouteStatus }[];
  checklist: { id: ChecklistId; who: "owner" | "system" | "manager"; by: string | null; byName: string | null; at: string | null; auto: boolean }[];
  lastExportAt: string | null; lastFullAt: string | null;
};

export async function migrationState(now = new Date()): Promise<MigrationState> {
  const [plan, cl, live, moved, last] = await Promise.all([getPlan(), getSetting("migration.checklist"), liveChannels(), movedCounts(), lastDoneRun()]);
  const today = isoDay(now);
  const R = schema.bitrixExportRuns;
  const [full] = await db().select({ at: R.finishedAt }).from(R).where(and(eq(R.status, "done"), eq(R.mode, "full"))).orderBy(sql`${R.finishedAt} desc`).limit(1);
  const lastDay = last?.finishedAt ? isoDay(last.finishedAt) : null;
  // «Последняя выгрузка чатов» ставит система: прогон с открытыми линиями закончился в день WhatsApp или позже
  const lastChats = !!last && !!lastDay && dayNum(lastDay) >= dayNum(plan.whatsappDay) && !!last.counts?.olChats;
  const checklist = CHECKLIST.map((c) => {
    const d = cl.done[c.id];
    const auto = c.id === "lastExport" && lastChats && !d;
    return { id: c.id, who: c.who, by: d?.by ?? (auto ? "system" : null), byName: d?.byName ?? (auto ? null : null), at: d?.at ?? (auto ? last!.finishedAt!.toISOString() : null), auto };
  });
  const checklistDone = checklist.every((c) => c.at);
  const finalRunDone = !!last && !!lastDay && dayNum(lastDay) >= dayNum(plan.finalDay);
  const steps = planSteps(plan, today, { fullRunDone: !!full, finalRunDone, mailReady: live.mail, metaReady: live.instagram && live.facebook, checklistDone });
  return {
    plan, today, day: migrationDay(plan, today), steps, moved, live,
    routes: ROUTES.map((r) => ({ id: r.id, status: routeStatus(r.id, r.status, live) })),
    checklist, lastExportAt: last?.finishedAt?.toISOString() ?? null, lastFullAt: full?.at?.toISOString() ?? null,
  };
}
