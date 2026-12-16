/**
 * Приглашение по ссылке (03-spec S15): владелец создаёт одноразовую ссылку на 72 часа, человек сам задаёт имя и пароль.
 * В базе только sha256 токена: ссылку видно один раз, при создании. Почта наружу не уходит, ссылку копирует владелец.
 * Два вида: `join` (новый человек: после приёма появляется пользователь) и `reset` (новая ссылка «Задать пароль» существующему).
 */
import { createHash, randomBytes } from "node:crypto";
import { and, desc, eq, gt, inArray, isNull } from "drizzle-orm";
import { db, schema } from "../db";
import { JOBS, type Business, type Job, type TeamInvite, type User } from "../db/schema";
import { hashPassword, normalizeRole } from "../auth";
import { env } from "../env";
import { mutate, userActor, withTx } from "../mutate";
import { NotFound, UserError } from "../crm/errors";
import { loginFromName, roleForJob } from "../crm/team";
import { cleanSections, type UserSections } from "../auth/sections";
import { normalizeVacations, normalizeWeek } from "./shift";
import { presetOf } from "./presets";
import { normalizeLocale, type Locale } from "@/i18n/core";
import { t } from "@/i18n";

export const INVITE_TTL_MS = 72 * 3600_000;
export const MIN_PASSWORD = 10;

export type InviteStatus = "pending" | "accepted" | "revoked" | "expired";

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
export const inviteUrl = (token: string) => `${env().APP_URL.replace(/\/$/, "")}/invite/${token}`;

export function inviteStatus(i: Pick<TeamInvite, "acceptedAt" | "revokedAt" | "expiresAt">, now = new Date()): InviteStatus {
  if (i.acceptedAt) return "accepted";
  if (i.revokedAt) return "revoked";
  return i.expiresAt.getTime() <= now.getTime() ? "expired" : "pending";
}

export type InviteFlags = Partial<{ finance: boolean; health: boolean; export: boolean; approve: boolean }>;
export type CreateInviteInput = {
  actorId: string;
  nameHint?: string;
  job: Job;
  businesses: Business[];
  locale?: string | null;
  flags?: InviteFlags;
  approveLimitCents?: number | null;
  /** 0058: how the system sends the link; `link` = the owner copies it. */
  channel?: "link" | "email" | "whatsapp";
  contact?: string;
  preset?: string | null;
  sections?: UserSections | null;
  /** Own hours of the person (applied when the link is accepted). */
  shift?: { mode?: "business" | "own"; week?: unknown; vacations?: unknown } | null;
  now?: Date;
};

/** Новый человек: ссылка на приём. Роль «Владелец» приглашением не выдаётся (это отдельное решение в карточке человека). */
export async function createInvite(p: CreateInviteInput): Promise<{ invite: TeamInvite; token: string; url: string }> {
  if (!(JOBS as readonly string[]).includes(p.job)) throw new UserError(t("team.err.badJob"), 422);
  if (p.job === "owner") throw new UserError(t("team.err.noOwnerInvite"), 422);
  const businesses = [...new Set(p.businesses)];
  if (!businesses.length) throw new UserError(t("team.err.pickBusiness"), 422);
  const now = p.now ?? new Date();
  const token = newToken();
  const f = p.flags ?? {};
  const invite = await withTx(async (tx) => {
    const [row] = await tx.insert(schema.teamInvites).values({
      tokenHash: hashToken(token), kind: "join", nameHint: (p.nameHint ?? "").trim().slice(0, 80), job: p.job, role: roleForJob(p.job), businesses,
      locale: normalizeLocale(p.locale), canFinance: !!f.finance, canHealth: !!f.health, canExport: !!f.export, canApprove: !!f.approve,
      approveLimitCents: f.approve ? p.approveLimitCents ?? null : null, createdBy: p.actorId, createdAt: now, expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
      channel: p.channel ?? "link", contact: (p.contact ?? "").trim().slice(0, 120), preset: presetOf(p.preset)?.id ?? null, sections: cleanSections(p.sections),
      shift: p.shift ? { mode: p.shift.mode === "own" ? "own" : "business", week: normalizeWeek(p.shift.week), vacations: normalizeVacations(p.shift.vacations) } : null,
    }).returning();
    await mutate(tx, { entityType: "user_invite", entityId: row.id, actor: userActor(p.actorId), action: "create", changes: { job: [null, p.job], businesses: [null, businesses.join(",")], expiresAt: [null, row.expiresAt.toISOString()] } });
    return row;
  });
  return { invite, token, url: inviteUrl(token) };
}

/** Новая ссылка «Задать пароль» для существующего человека. Прежние неиспользованные ссылки для него отзываются. */
export async function createResetInvite(userId: string, actorId: string, now = new Date()): Promise<{ invite: TeamInvite; token: string; url: string }> {
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u) throw new NotFound(t("team.err.notFound"));
  if (!u.active) throw new UserError(t("team.err.resetClosed"), 409);
  const token = newToken();
  const invite = await withTx(async (tx) => {
    const i = schema.teamInvites;
    await tx.update(i).set({ revokedAt: now, revokedBy: actorId }).where(and(eq(i.kind, "reset"), eq(i.userId, userId), isNull(i.acceptedAt), isNull(i.revokedAt)));
    const [row] = await tx.insert(i).values({
      tokenHash: hashToken(token), kind: "reset", userId, nameHint: u.name, job: u.job, role: u.role, businesses: u.businesses, locale: normalizeLocale(u.locale),
      createdBy: actorId, createdAt: now, expiresAt: new Date(now.getTime() + INVITE_TTL_MS),
    }).returning();
    await mutate(tx, { entityType: "user_invite", entityId: row.id, actor: userActor(actorId), action: "create", changes: { kind: [null, "reset"], user: [null, userId] } });
    return row;
  });
  return { invite, token, url: inviteUrl(token) };
}

export type InvitePreview =
  | { status: "pending"; invite: TeamInvite; locale: Locale }
  | { status: "accepted" | "revoked" | "expired" | "unknown"; invite?: undefined; locale?: undefined };

/** Что показать по ссылке. Неизвестный токен и закрытая ссылка не различаются для постороннего (страница отвечает одинаково). */
export async function previewInvite(token: string, now = new Date()): Promise<InvitePreview> {
  if (!/^[A-Za-z0-9_-]{32,64}$/.test(token)) return { status: "unknown" };
  const [row] = await db().select().from(schema.teamInvites).where(eq(schema.teamInvites.tokenHash, hashToken(token)));
  if (!row) return { status: "unknown" };
  const st = inviteStatus(row, now);
  return st === "pending" ? { status: "pending", invite: row, locale: normalizeLocale(row.locale) } : { status: st };
}

export type AcceptInput = { name?: string; password: string; email?: string | null };

/**
 * Приём ссылки одним действием: ссылка «занимается» условным UPDATE (двое по одной ссылке не пройдут), затем создаётся человек
 * (join) или меняется пароль (reset). Любой сбой откатывает и «занятие» ссылки.
 */
export async function acceptInvite(token: string, a: AcceptInput, now = new Date()): Promise<{ user: User; kind: TeamInvite["kind"]; locale: Locale }> {
  const pre = await previewInvite(token, now);
  if (pre.status !== "pending") throw new UserError(t("team.err.linkDead"), 409);
  if ((a.password ?? "").length < MIN_PASSWORD) throw new UserError(t("team.err.shortPassword", { n: MIN_PASSWORD }), 422);
  const inv = pre.invite;
  const name = (a.name ?? "").trim();
  if (inv.kind === "join" && !name) throw new UserError(t("team.err.needName"), 422);
  const email = a.email?.trim().toLowerCase() || null;
  if (email && !/^[^\s@]+@[^\s@]+$/.test(email)) throw new UserError(t("team.err.badLogin"), 422);
  const passwordHash = await hashPassword(a.password);
  const out = await withTx(async (tx) => {
    const i = schema.teamInvites;
    const [claimed] = await tx.update(i).set({ acceptedAt: now })
      .where(and(eq(i.id, inv.id), isNull(i.acceptedAt), isNull(i.revokedAt), gt(i.expiresAt, now))).returning();
    if (!claimed) throw new UserError(t("team.err.linkDead"), 409);
    if (inv.kind === "reset") {
      const [u] = await tx.select().from(schema.users).where(eq(schema.users.id, inv.userId!)).for("update");
      if (!u || !u.active) throw new UserError(t("team.err.resetClosed"), 409);
      const [user] = await tx.update(schema.users).set({ passwordHash }).where(eq(schema.users.id, u.id)).returning();
      await mutate(tx, { entityType: "user", entityId: u.id, actor: userActor(u.id), changes: { password: ["", "reset_by_link"] } });
      await mutate(tx, { entityType: "user_invite", entityId: inv.id, actor: userActor(u.id), changes: { acceptedAt: [null, now.toISOString()] } });
      return user;
    }
    const login = email ?? (await loginFromName(name));
    const [dup] = await tx.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, login));
    if (dup) throw new UserError(t("team.err.loginTaken"), 409);
    const owner = normalizeRole(inv.role) === "owner";
    const [user] = await tx.insert(schema.users).values({
      email: login, name, role: inv.role, job: inv.job as Job, businesses: inv.businesses, locale: inv.locale,
      canFinance: owner || inv.canFinance, canHealth: owner || inv.canHealth, canExport: owner || inv.canExport, canApprove: owner || inv.canApprove,
      approveLimitCents: inv.approveLimitCents, passwordHash, active: true, lastLoginAt: now, sections: owner ? null : inv.sections ?? null,
    }).returning();
    const sh = inv.shift as { mode?: "business" | "own"; week?: unknown; vacations?: unknown } | null;
    if (sh) await tx.insert(schema.userShift).values({ userId: user.id, mode: sh.mode === "own" ? "own" : "business", week: normalizeWeek(sh.week), vacations: normalizeVacations(sh.vacations) }).onConflictDoNothing();
    await tx.update(i).set({ userId: user.id }).where(eq(i.id, inv.id));
    await mutate(tx, { entityType: "user", entityId: user.id, actor: userActor(user.id), action: "create", changes: { invite: [null, inv.id], job: [null, inv.job] } });
    await mutate(tx, { entityType: "user_invite", entityId: inv.id, actor: userActor(user.id), changes: { acceptedAt: [null, now.toISOString()], user: [null, user.id] } });
    return user;
  });
  return { user: out, kind: inv.kind, locale: normalizeLocale(out.locale) };
}

/** Отозвать ссылку: пока её не приняли, она перестаёт работать. */
export async function revokeInvite(id: string, actorId: string, now = new Date()): Promise<TeamInvite> {
  return withTx(async (tx) => {
    const i = schema.teamInvites;
    const [row] = await tx.update(i).set({ revokedAt: now, revokedBy: actorId })
      .where(and(eq(i.id, id), isNull(i.acceptedAt), isNull(i.revokedAt))).returning();
    if (!row) {
      const [cur] = await tx.select().from(i).where(eq(i.id, id));
      if (!cur) throw new NotFound(t("team.err.inviteNotFound"));
      throw new UserError(cur.acceptedAt ? t("team.err.inviteAccepted") : t("team.err.inviteAlreadyRevoked"), 409);
    }
    await mutate(tx, { entityType: "user_invite", entityId: id, actor: userActor(actorId), changes: { status: ["pending", "revoked"] } });
    return row;
  });
}

export type InviteRow = {
  id: string; kind: TeamInvite["kind"]; status: InviteStatus; nameHint: string; job: string; businesses: Business[]; locale: string;
  createdAt: Date; expiresAt: Date; acceptedAt: Date | null; revokedAt: Date | null;
  createdByName: string | null; acceptedUserName: string | null; revokedByName: string | null;
  channel: string; contact: string; sentAt: Date | null; sendCount: number; sendError: string | null; preset: string | null;
};

/** Журнал приглашений: кто пригласил, когда принято, кем. Последние 100. */
export async function listInvites(now = new Date()): Promise<InviteRow[]> {
  const i = schema.teamInvites, u = schema.users;
  const rows = await db().select().from(i).orderBy(desc(i.createdAt)).limit(100);
  const ids = [...new Set(rows.flatMap((r) => [r.createdBy, r.userId, r.revokedBy]).filter((x): x is string => !!x))];
  const names = new Map((ids.length ? await db().select({ id: u.id, name: u.name, email: u.email }).from(u).where(inArray(u.id, ids)) : []).map((x) => [x.id, x.name || x.email]));
  return rows.map((r) => ({
    id: r.id, kind: r.kind, status: inviteStatus(r, now), nameHint: r.nameHint, job: r.job, businesses: r.businesses, locale: r.locale,
    createdAt: r.createdAt, expiresAt: r.expiresAt, acceptedAt: r.acceptedAt, revokedAt: r.revokedAt,
    channel: r.channel, contact: r.contact, sentAt: r.sentAt, sendCount: r.sendCount, sendError: r.sendError, preset: r.preset,
    createdByName: names.get(r.createdBy) ?? null, acceptedUserName: r.userId ? names.get(r.userId) ?? null : null, revokedByName: r.revokedBy ? names.get(r.revokedBy) ?? null : null,
  }));
}
