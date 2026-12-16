/**
 * «Что увидит и сможет этот человек» понятными словами (аудит B9: предпросмотр доступа до выдачи).
 * Считается тем же `can()` и теми же правилами меню, что и в панели: описание не может разойтись с поведением.
 */
import { sessionFromUser, type Session } from "../auth";
import { can, type CanSession } from "../auth/can";
import type { Business, Job, User } from "../db/schema";
import { visibleNav, type NavItemId } from "../nav-role";
import { roleForJob } from "../crm/team";
import { intlLocale, t } from "@/i18n";

export type AccessInput = {
  job: Job;
  /** Права-уровень; по умолчанию из должности. */
  role?: User["role"];
  businesses: Business[];
  flags: { finance: boolean; health: boolean; export: boolean; approve: boolean };
  approveLimitCents: number | null;
  /** 0058: section toggles (null = the role decides alone). */
  sections?: { allow: string[]; grant?: string[] } | null;
};

export type AccessLine = { id: string; on: boolean; text: string };
export type AccessView = { lines: AccessLine[]; menu: string[] };

const eur = (cents: number) => (cents / 100).toLocaleString(intlLocale(), { maximumFractionDigits: 2 });

function menuLabel(id: NavItemId): string {
  switch (id) {
    case "today": return t("team.menu.today");
    case "decisions": return t("team.menu.decisions");
    case "inbox": return t("team.menu.inbox");
    case "tasks": return t("team.menu.tasks");
    case "clients": return t("team.menu.clients");
    case "orders": return t("team.menu.orders");
    case "bookings": return t("team.menu.bookings");
    case "money": return t("team.menu.money");
    case "marketing": return t("team.menu.marketing");
    case "lab": return t("team.menu.lab");
    case "autopilot": return t("team.menu.autopilot");
    case "settings": return t("team.menu.settings");
    case "ai": return t("team.menu.ai");
    case "content": return t("team.menu.content");
    case "ads": return t("team.menu.ads");
  }
}

/** Сессия «как будто это он» из набора полей, без записи в базу. */
export async function sessionFromAccess(a: AccessInput): Promise<Session> {
  const role = a.role ?? roleForJob(a.job);
  const fake = {
    id: "00000000-0000-0000-0000-000000000000", email: "preview@team", name: "", passwordHash: "", role, job: a.job, businesses: a.businesses,
    canFinance: a.flags.finance, canHealth: a.flags.health, canExport: a.flags.export, canApprove: a.flags.approve, approveLimitCents: a.approveLimitCents,
    sections: a.sections ?? null, locale: "ru",
  } as unknown as User;
  return sessionFromUser(fake);
}

export async function describeAccess(a: AccessInput): Promise<AccessView> {
  const s = (await sessionFromAccess(a)) as CanSession;
  const owner = s.role === "owner";
  const lines: AccessLine[] = [];
  const biz = s.businesses.length >= 2 ? t("team.biz.both") : s.businesses[0] === "polar" ? t("team.biz.polar") : t("team.biz.homestory");
  lines.push({ id: "businesses", on: true, text: t("team.access.businesses", { biz }) });
  const money = can(s, "nav.money");
  lines.push({ id: "money", on: money, text: money ? t("team.access.moneyOn") : t("team.access.moneyOff") });
  const reply = can(s, "nav.inbox");
  lines.push({ id: "reply", on: reply, text: reply ? t("team.access.replyOn") : t("team.access.replyOff") });
  const approve = owner || s.flags.approve;
  lines.push({
    id: "approve", on: approve,
    text: !approve ? t("team.access.approveOff") : owner ? t("team.access.approveAll") : s.approveLimitCents == null ? t("team.access.approveNoSum") : t("team.access.approveUpTo", { eur: eur(s.approveLimitCents) }),
  });
  lines.push({ id: "health", on: owner || s.flags.health, text: owner || s.flags.health ? t("team.access.healthOn") : t("team.access.healthOff") });
  lines.push({ id: "export", on: owner || s.flags.export, text: owner || s.flags.export ? t("team.access.exportOn") : t("team.access.exportOff") });
  const scope = s.role === "staff" ? t("team.access.scopeOwn") : s.role === "viewer" ? t("team.access.scopeView") : t("team.access.scopeAll");
  lines.push({ id: "scope", on: true, text: scope });
  const content = can(s, "content.write");
  lines.push({ id: "content", on: content, text: content ? t("team.access.contentOn") : t("team.access.contentOff") });
  return { lines, menu: visibleNav(s).map(menuLabel) };
}
