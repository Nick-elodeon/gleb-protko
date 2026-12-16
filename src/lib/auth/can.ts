/**
 * One permission function (SPEC §9.1, D-42, D-43). Server-side; the middleware only verifies the JWT.
 *
 *   can(session, "entity.write", { type: "task", business: "homestory", ownerIds: { assigneeId } })
 *   can(session, "nav.orders")
 *
 * Every action has a row for every role in MATRIX (tests/wave0.test.ts fails on a new action without a row).
 */
import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { schema } from "../db";
import type { Business } from "../db/schema";
import { HttpError, type Role, type Session } from "../auth";
import { sectionsVerdict } from "./sections";

export const NAV_ITEMS = [
  "today", "decisions", "inbox", "tasks", "clients", "orders", "bookings", "money", "marketing", "lab", "autopilot", "settings",
  // 03-spec §3.2 (`ui.owner_v2`): заменяют `autopilot` и `marketing` в новом меню
  "ai", "content", "ads",
] as const;
export type NavItem = (typeof NAV_ITEMS)[number];
/**
 * 03-spec §3.2: ключи меню `ui.owner_v2`. Заменяют `nav.autopilot`/`nav.marketing`; старые живут, пока их читают страницы-стражи.
 * Не в `NAV_ITEMS`: тот список питает старое меню (`nav-role.ts`, `NavItemId` П2); П2 переведёт меню на эти ключи.
 */
export const NAV_V2_ACTIONS = ["nav.ai", "nav.content", "nav.ads"] as const;

export const ACTIONS = [
  "entity.read", "entity.write", "comment.create", "attachment.read",
  "finance.read", "finance.write", "health.badge.read", "health.details.read",
  "approval.decide", "rule.level.change", "automation.pause",
  "ai.settings", "integration.manage", "user.manage", "role.change",
  "data.export", "client.delete", "audit.read",
  // wave 5 (package A, SOCIAL-ASSIST-PORT §4.7): content, ads, SEO. Packages append new actions at the end of this group.
  "content.write", "content.publish", "content.lesson", "content.connect", "ads.read", "ads.analyze", "seo.run",
  // wave 5 (package E): «Данные клиента» (export, erasure, retention, request journal).
  "data.manage",
  // wave 6 (package 6B): close / reopen a month. Owner only; reading reports and downloading the package is `finance.read`.
  "finance.close",
  // M0-3 (MARKETING-PLAN §2.4): marketing v2 — business scope, pool, ad cabinets, keywords, competitors, assistant, targets.
  "marketing.view_all", "pool.read", "pool.write", "pool.ai_allow", "pool.consent",
  "ads.creative.read", "ads.propose", "ads.killswitch.set", "ads.killswitch.release", "ads.protect.configure", "ads.binding",
  "kw.write", "competitors.run", "competitors.read", "marketing.assistant.chat", "marketing.targets.read", "marketing.targets.write",
  // M6 (MARKETING-PLAN G, §7 M6): tracking sites, conversion destinations, the outbound pause, marking leads / calls.
  "tracking.manage", "conversions.manage", "conversions.pause", "tracking.mark",
  ...NAV_ITEMS.map((n) => `nav.${n}` as const),
] as const;
export type Action = (typeof ACTIONS)[number];

export type Resource = {
  /** Entity type from src/lib/entities.ts (task, order, contact, booking, post…). */
  type?: string;
  business?: Business | null;
  /** People the object belongs to: assignee, creator, deal owner, installer… Staff may act only on their own. */
  ownerIds?: Record<string, string | null | undefined>;
  /** Author of the thing being approved: nobody approves their own request. */
  authorId?: string | null;
  amountCents?: number | null;
  dataClass?: "C0" | "C1" | "C2" | "C3" | "C4";
};

/** Optional step-up (password/TOTP re-entry in the last 5 minutes, wave 4). */
export type CanSession = Session & { stepUpUntil?: number };

type Rule = boolean | ((s: CanSession, r: Resource) => boolean);

const own = (s: Session, r: Resource) => Object.values(r.ownerIds ?? {}).some((id) => id && id === s.userId);
const smm = (s: Session) => s.job === "smm";
/** Content objects an SMM works with. */
const MARKETING_TYPES = new Set([
  "post", "campaign", "asset", "lab_item", "feedback",
  // Review 5A: wave 5 content cards an SMM works with (content.write / seo.run include SMM). Not: social_connection
  // (tokens, owner), ads_analysis_run (money, ads.read).
  "content_idea", "post_version", "design_lesson", "trend_card", "plan_run", "knowledge_entry", "publication_delivery", "seo_audit_run",
]);
const stepUp = (s: CanSession) => (s.stepUpUntil ?? 0) > Date.now();
const hasBiz = (s: Session, b: Business) => s.businesses.includes(b);
const feature = (key: string) => (s: Session) => s.features?.[key] === true;
const staffRead = (s: Session, r: Resource) => own(s, r) || (smm(s) && MARKETING_TYPES.has(r.type ?? ""));
/** Wave 5C: invoices and expenses are money — only those who see finance (owner, a manager/viewer with the finance flag); staff never. */
const MONEY_TYPES = new Set(["invoice", "expense", "bank_statement", "bank_line", "month_close"]);
const moneyType = (r: Resource) => MONEY_TYPES.has(r.type ?? "");
/** Row rule for the generic entity actions (history, comments, files): money types need the finance flag. */
const generic = (role: "manager" | "viewer", write: boolean) => (s: CanSession, r: Resource): boolean =>
  moneyType(r) ? (role === "manager" ? s.flags.finance : write ? false : s.flags.finance) : role === "manager" ? true : !write;

/** role → rule. Matches SPEC §9.1 and the sidebar table of §1.2. */
export const MATRIX: Record<Action, Record<Role, Rule>> = {
  "entity.read": { owner: true, manager: generic("manager", false), staff: (s, r) => !moneyType(r) && staffRead(s, r), viewer: generic("viewer", false) },
  "entity.write": { owner: true, manager: generic("manager", true), staff: (s, r) => !moneyType(r) && staffRead(s, r), viewer: false },
  "comment.create": { owner: true, manager: generic("manager", true), staff: (s, r) => !moneyType(r) && staffRead(s, r), viewer: false },
  "attachment.read": { owner: true, manager: generic("manager", false), staff: (s, r) => !moneyType(r) && staffRead(s, r), viewer: false },
  "finance.read": { owner: true, manager: (s, r) => s.flags.finance || own(s, r), staff: false, viewer: (s) => s.flags.finance },
  "finance.write": { owner: true, manager: (s) => s.flags.finance, staff: false, viewer: false },
  "health.badge.read": { owner: true, manager: (s) => hasBiz(s, "polar"), staff: (s, r) => r.business === "polar" && hasBiz(s, "polar"), viewer: false },
  "health.details.read": { owner: (s) => stepUp(s), manager: (s) => s.flags.health && stepUp(s), staff: false, viewer: false },
  "approval.decide": {
    owner: (s, r) => r.authorId !== s.userId,
    manager: (s, r) => s.flags.approve && r.authorId !== s.userId && (r.amountCents == null || (s.approveLimitCents != null && r.amountCents <= s.approveLimitCents)),
    staff: false, viewer: false,
  },
  "rule.level.change": { owner: true, manager: false, staff: false, viewer: false },
  "automation.pause": { owner: true, manager: false, staff: false, viewer: false },
  "ai.settings": { owner: true, manager: false, staff: false, viewer: false },
  "integration.manage": { owner: true, manager: false, staff: false, viewer: false },
  "user.manage": { owner: true, manager: false, staff: false, viewer: false },
  "role.change": { owner: true, manager: false, staff: false, viewer: false },
  "data.export": { owner: true, manager: (s) => s.flags.export, staff: false, viewer: false },
  "client.delete": { owner: true, manager: false, staff: false, viewer: false },
  "audit.read": { owner: true, manager: true, staff: false, viewer: false },
  // ---- wave 5: content (posts, versions, plan, library, brand kit, trends), publishing, lessons, connections, ads, SEO
  /** Create/edit content drafts, ideas, tags, brand knowledge; run content agents. SMM — yes. */
  "content.write": { owner: true, manager: true, staff: smm, viewer: false },
  /** Publish past the «Решения» card / retry an `unknown` delivery / manual export as published. Owner only. */
  "content.publish": { owner: true, manager: false, staff: false, viewer: false },
  /** Activate / archive design and ads lessons (`content.lesson`). Owner only. */
  "content.lesson": { owner: true, manager: false, staff: false, viewer: false },
  /** Connect / revoke social accounts (tokens, C4). Owner only, step-up in the action. */
  "content.connect": { owner: true, manager: false, staff: false, viewer: false },
  /** Ads reports (money): owner and managers. */
  "ads.read": { owner: true, manager: true, staff: false, viewer: false },
  /** Start an ads analysis (spends AI budget). */
  "ads.analyze": { owner: true, manager: true, staff: false, viewer: false },
  /** Start an SEO audit (fetches the site through safeFetch). */
  "seo.run": { owner: true, manager: true, staff: smm, viewer: false },
  /** «Данные клиента»: export, erasure wizard, request journal, retention rules. Owner only (the matrix has no flag for managers). */
  "data.manage": { owner: true, manager: false, staff: false, viewer: false },
  /** «Закрыть месяц» (approval `month.close`) and «Открыть заново». Owner only: no flag for managers. */
  "finance.close": { owner: true, manager: false, staff: false, viewer: false },
  // ---- M0-3 marketing v2. «Оба» — only the owner (a manager with both businesses switches between them, never sees the sum).
  "marketing.view_all": { owner: true, manager: false, staff: false, viewer: false },
  /**
   * See materials of the pool (thumbs, previews) of one's businesses; «Общее» (no business) for everyone with the right.
   * The original of a material with people / unchecked people is C2: a viewer does not get it (`dataClass: "C2"`).
   */
  "pool.read": { owner: true, manager: true, staff: smm, viewer: (_s, r) => r.dataClass !== "C2" && r.dataClass !== "C3" && r.dataClass !== "C4" },
  "pool.write": { owner: true, manager: true, staff: smm, viewer: false },
  "pool.ai_allow": { owner: (s) => stepUp(s), manager: false, staff: false, viewer: false },
  "pool.consent": { owner: true, manager: true, staff: false, viewer: false },
  "ads.creative.read": { owner: true, manager: true, staff: (s) => smm(s) && feature("ads.smm_creative")(s), viewer: (s) => s.flags.finance },
  "ads.propose": { owner: true, manager: true, staff: false, viewer: false },
  "ads.killswitch.set": { owner: true, manager: true, staff: false, viewer: false },
  "ads.killswitch.release": { owner: (s) => stepUp(s), manager: false, staff: false, viewer: false },
  "ads.protect.configure": { owner: (s) => stepUp(s), manager: false, staff: false, viewer: false },
  "ads.binding": { owner: (s) => stepUp(s), manager: false, staff: false, viewer: false },
  "kw.write": { owner: true, manager: true, staff: smm, viewer: false },
  "competitors.run": { owner: true, manager: true, staff: false, viewer: false },
  /** M5: the feed and the list of competitors; the SMM sees them without money (provider costs and CPC stay hidden). */
  "competitors.read": { owner: true, manager: true, staff: smm, viewer: false },
  "marketing.assistant.chat": { owner: true, manager: true, staff: smm, viewer: false },
  /** M6: tracking sites (site key, origins, on/off). Owner only: switching collection on follows the legal package. */
  "tracking.manage": { owner: true, manager: false, staff: false, viewer: false },
  /** M6: conversion destinations (dataset / account, token), test → live, resuming the outbound conversions. Owner with a fresh step-up. */
  "conversions.manage": { owner: (s) => stepUp(s), manager: false, staff: false, viewer: false },
  /** M6: «пауза всех исходящих конверсий» — the safe direction: the owner and managers. */
  "conversions.pause": { owner: true, manager: true, staff: false, viewer: false },
  /** M6: mark a lead (source, spam), record a call. Business-scoped. */
  "tracking.mark": { owner: true, manager: true, staff: false, viewer: false },
  /** Goals and unit-economics assumptions of a business (money): the owner and managers read, the owner writes. */
  "marketing.targets.read": { owner: true, manager: true, staff: false, viewer: false },
  "marketing.targets.write": { owner: true, manager: false, staff: false, viewer: false },
  // ---- menu (SPEC §1.2); business-specific items disappear in single-business mode
  "nav.today": { owner: true, manager: true, staff: true, viewer: true },
  "nav.decisions": { owner: feature("nav.decisions"), manager: feature("nav.decisions"), staff: feature("nav.decisions"), viewer: feature("nav.decisions") },
  "nav.inbox": { owner: true, manager: true, staff: smm, viewer: false },
  "nav.tasks": { owner: true, manager: true, staff: true, viewer: true },
  "nav.clients": { owner: true, manager: true, staff: false, viewer: true },
  "nav.orders": { owner: (s) => hasBiz(s, "homestory"), manager: (s) => hasBiz(s, "homestory"), staff: (s) => !smm(s) && hasBiz(s, "homestory"), viewer: (s) => hasBiz(s, "homestory") },
  "nav.bookings": { owner: (s) => hasBiz(s, "polar"), manager: (s) => hasBiz(s, "polar"), staff: false, viewer: (s) => hasBiz(s, "polar") },
  "nav.money": { owner: true, manager: (s) => s.flags.finance, staff: false, viewer: (s) => s.flags.finance },
  "nav.marketing": { owner: true, manager: true, staff: smm, viewer: true },
  "nav.lab": { owner: true, manager: true, staff: smm, viewer: true },
  "nav.autopilot": { owner: feature("nav.autopilot"), manager: feature("nav.autopilot"), staff: false, viewer: false },
  "nav.settings": { owner: true, manager: true, staff: true, viewer: true },
  // ---- 03-spec §3.2 (`ui.owner_v2`). ИИ: владелец (и исполнитель, он тоже owner); остальным в меню не нужен.
  "nav.ai": { owner: feature("nav.autopilot"), manager: false, staff: false, viewer: false },
  /** Контент: владелец и SMM (менеджеру/админу/мастеру в меню не нужен, права на контент остаются в `content.*`). */
  "nav.content": { owner: true, manager: false, staff: smm, viewer: false },
  /** Реклама: владелец и SMM; деньги рекламы по-прежнему закрыты `ads.read` внутри экранов. */
  "nav.ads": { owner: true, manager: false, staff: smm, viewer: false },
};

/** Actions where the resource's business must be one of the user's businesses. Global ones skip the check. */
const GLOBAL = new Set<Action>(["rule.level.change", "automation.pause", "ai.settings", "integration.manage", "user.manage", "role.change", "marketing.view_all", "tracking.manage", "conversions.manage", "conversions.pause"]);

/**
 * Critic P0-2: a marketing object that explicitly belongs to no business (`business: null` — «Не распределено», a shared
 * budget, an account-level object) may touch the money of both businesses: for these actions only the owner handles it.
 * `undefined` (no business given: menus, «all» views) is not affected. Approvals: marketing kinds with `business=null` are
 * the owner's in `canDecide` (approvals/policy.ts) — other approval kinds keep their rules.
 */
const OWNER_ONLY_WHEN_UNASSIGNED = new Set<Action>(["ads.read", "ads.analyze", "content.publish", "content.connect"]);

export function can(session: CanSession | null | undefined, action: Action, resource: Resource = {}): boolean {
  if (!session) return false;
  const row = MATRIX[action];
  if (!row) throw new Error(`can(): unknown action ${action}`);
  if (!GLOBAL.has(action) && resource.business && !session.businesses.includes(resource.business)) return false;
  if (resource.business === null && session.role !== "owner" && OWNER_ONLY_WHEN_UNASSIGNED.has(action)) return false;
  const rule = row[session.role];
  const base = typeof rule === "function" ? rule(session, resource) : rule === true;
  // 0058: section toggles of the person narrow the menu (and grant only the short safe list), the owner is never touched.
  return action.startsWith("nav.") && session.sections ? sectionsVerdict(session, action.slice(4), base) : base;
}

/** Throw 403 with a clear Russian message. */
export function assertCan(session: CanSession | null | undefined, action: Action, resource: Resource = {}, message = "Недостаточно прав для этого действия."): void {
  if (!session) throw new HttpError(401, "Нужно войти");
  if (!can(session, action, resource)) throw new HttpError(403, message);
}

/**
 * Row filter for lists: business restriction for everyone, «only mine» for staff.
 * Use as an extra `and(...)` condition: `where(and(cond, scopeQuery(session, "task")))`.
 */
export function scopeQuery(session: Session, type: "task" | "order"): SQL | undefined {
  if (type === "task") {
    const t = schema.tasks;
    const biz = session.businesses.length >= 2 ? undefined : or(isNull(t.business), inArray(t.business, session.businesses));
    if (session.role !== "staff") return biz;
    return and(biz, or(eq(t.assigneeId, session.userId), eq(t.createdBy, session.userId)));
  }
  const o = schema.orders;
  // Orders belong to HomeStory only.
  const biz = session.businesses.includes("homestory") ? undefined : sql`false`;
  if (session.role !== "staff") return biz;
  return and(biz, eq(o.assigneeId, session.userId));
}

/**
 * Amounts (order total/paid/debt, payments, money in the history) are hidden from staff (master, SMM): D-42 «мастер не видит
 * деньги». Managers see the money of orders/deals they work with; the «Деньги» section itself is `nav.money` / `finance.read`.
 */
export function seesMoney(session: Pick<Session, "role"> | null | undefined): boolean {
  return !!session && session.role !== "staff";
}

/**
 * Totals of money across many clients, deals or visits (a client's lifetime sum, the sum of a pipeline, a week's takings): only for those who
 * see finance (owner, a manager or viewer with the finance flag). A manager still sees the amount of the order or deal he works with.
 */
export function seesTotals(session: CanSession | null | undefined): boolean {
  return !!session && can(session, "finance.read");
}
