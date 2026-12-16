import { randomInt } from "node:crypto";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db, schema } from "../db";
import { JOBS, type Business, type Job, type User } from "../db/schema";
import { hashPassword, normalizeRole, type Role } from "../auth";
import { env } from "../env";
import { mutate, userActor, withTx } from "../mutate";
import { deliverMany } from "../notify";
import { NotFound, UserError } from "./errors";
import { cleanSections, type UserSections } from "../auth/sections";
import { normalizeLocale } from "@/i18n/core";
import { EMPTY_WORK, notifyReceiver, raiseHandoverCard, resolveHandoverCard, transferWork, workOf, type Work } from "../team/handover";

const ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O, 1/l/I

/** 14 characters, shown once. The person changes it in Settings → «Мой пароль». */
export function tempPassword(len = 14): string {
  return Array.from({ length: len }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");
}

export const JOB_LABEL: Record<Job, string> = { owner: "Владелец", admin: "Администратор", manager: "Менеджер", master: "Мастер", smm: "SMM" };

/** Safe view of a user: never the hash. The legacy role `editor` is shown as `manager`. */
export const publicUser = (u: User) => ({
  id: u.id, email: u.email, name: u.name, role: normalizeRole(u.role), job: u.job, businesses: u.businesses, active: u.active, createdAt: u.createdAt,
  flags: { finance: u.canFinance, health: u.canHealth, export: u.canExport, approve: u.canApprove }, approveLimitCents: u.approveLimitCents,
  sections: u.sections ?? null, telegramLinked: !!u.telegramChatId, locale: normalizeLocale(u.locale), lastLoginAt: u.lastLoginAt, disabledAt: u.disabledAt,
});
export type PublicUser = ReturnType<typeof publicUser>;

/** Default job for a permission level (legacy form) and default permission level for a job (form «Добавить человека»). */
const jobFor = (role: Role): Job => (role === "owner" ? "owner" : role === "staff" ? "master" : "manager");
export const roleForJob = (job: Job): Role => (job === "owner" ? "owner" : job === "master" || job === "smm" ? "staff" : "manager");

const TRANSLIT: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t",
  у: "u", ф: "f", х: "h", ц: "c", ч: "ch", ш: "sh", щ: "sch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  ā: "a", č: "c", ē: "e", ģ: "g", ī: "i", ķ: "k", ļ: "l", ņ: "n", š: "s", ū: "u", ž: "z",
};
/** «Анна Берзиня» → «anna.berzinya@team»: a login when the owner gave no e-mail. Unique with a number suffix. */
export async function loginFromName(name: string): Promise<string> {
  const base = name.toLowerCase().split("").map((ch) => TRANSLIT[ch] ?? ch).join("").replace(/[^a-z0-9]+/g, ".").replace(/^\.+|\.+$/g, "").slice(0, 30) || "user";
  for (let i = 0; i < 50; i++) {
    const email = `${base}${i ? i + 1 : ""}@team`;
    const [dup] = await db().select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
    if (!dup) return email;
  }
  return `${base}.${randomInt(1000, 9999)}@team`;
}

export type CreateUserInput = {
  name: string;
  job?: Job;
  businesses?: Business[];
  /** Permission level; by default from the job. */
  role?: User["role"];
  email?: string | null;
  flags?: Partial<{ finance: boolean; health: boolean; export: boolean; approve: boolean }>;
  approveLimitCents?: number | null;
};

/** Ready-to-send invitation: link to the login page, login and temporary password. */
export function inviteText(p: { name: string; email: string; password: string }) {
  const url = `${env().APP_URL.replace(/\/$/, "")}/login`;
  return `${p.name}, вам открыт доступ к панели Gleb Protko.\nВход: ${url}\nЛогин: ${p.email}\nВременный пароль: ${p.password}\nПосле входа смените пароль и привяжите Telegram: Настройки → Профиль.`;
}

export async function createUser(p: CreateUserInput) {
  const job: Job = p.job && (JOBS as readonly string[]).includes(p.job) ? p.job : jobFor(normalizeRole(p.role ?? "manager"));
  const role = p.role ? normalizeRole(p.role) : roleForJob(job);
  const email = p.email?.trim() ? p.email.trim().toLowerCase() : await loginFromName(p.name);
  const [dup] = await db().select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email));
  if (dup) throw new UserError(`Пользователь «${email}» уже есть. Откройте его в списке: можно сбросить пароль или вернуть доступ.`, 409);
  const businesses: Business[] = p.businesses?.length ? [...new Set(p.businesses)] : ["polar", "homestory"];
  const owner = role === "owner";
  const pw = tempPassword();
  const [user] = await db().insert(schema.users).values({
    email, name: p.name.trim(), role, job, businesses,
    canFinance: owner || !!p.flags?.finance, canHealth: owner || !!p.flags?.health, canExport: owner || !!p.flags?.export, canApprove: owner || !!p.flags?.approve,
    approveLimitCents: p.approveLimitCents ?? null, passwordHash: await hashPassword(pw), active: true,
  }).returning();
  return { user, tempPassword: pw, invite: inviteText({ name: user.name, email, password: pw }) };
}

async function otherActiveOwners(exceptId: string) {
  const rows = await db().select({ id: schema.users.id }).from(schema.users)
    .where(and(eq(schema.users.role, "owner"), eq(schema.users.active, true), ne(schema.users.id, exceptId)));
  return rows.length;
}

export type UpdateUserInput = {
  role?: User["role"]; active?: boolean; name?: string; resetPassword?: boolean;
  job?: Job; businesses?: Business[]; flags?: Partial<{ finance: boolean; health: boolean; export: boolean; approve: boolean }>; approveLimitCents?: number | null;
  /** Язык интерфейса человека (RU/LV). */
  locale?: string;
  /** 0058: section toggles (`null` = no narrowing). */
  sections?: UserSections | null;
  /** Только при `active: false`: кому передать открытые дела. Без этого дела остаются, а владельцу приходит карточка «Передайте дела». */
  handover?: { to: string } | null;
};

/**
 * Change role / job / access / name / language, or reset the password (returns a new temporary password; all sessions of that user stop
 * working because the password fingerprint changes). The last active owner can be neither deactivated nor demoted, and nobody
 * can deactivate themselves.
 *
 * Отключение (`active: false`): входы сбрасываются сразу (`session_version`), привязка Telegram снимается, неиспользованные ссылки
 * «Задать пароль» отзываются. Открытые дела (задачи, сделки, переписки, заказы) передаются тому, кого выбрал владелец (`handover.to`);
 * иначе остаются на месте, а владельцам приходит карточка «Передайте дела» (см. team/handover.ts).
 */
export async function updateUser(id: string, p: UpdateUserInput, actorId: string) {
  const [cur] = await db().select().from(schema.users).where(eq(schema.users.id, id));
  if (!cur) throw new NotFound("Сотрудник не найден.");
  const nextRole = p.role ? normalizeRole(p.role) : p.job && p.job !== cur.job ? roleForJob(p.job) : undefined;
  const losesOwner = (p.active === false && cur.role === "owner") || (nextRole !== undefined && nextRole !== "owner" && cur.role === "owner");
  if (losesOwner && cur.active && (await otherActiveOwners(id)) === 0) {
    throw new UserError("Это единственный владелец: без него никто не сможет управлять доступом. Сначала назначьте другого владельца.", 409);
  }
  if (p.active === false && id === actorId) throw new UserError("Нельзя отключить собственный доступ. Попросите другого владельца.", 409);
  const closing = p.active === false && cur.active;
  const reopening = p.active === true && !cur.active;
  let target: User | undefined;
  if (closing && p.handover?.to) {
    if (p.handover.to === id) throw new UserError("Нельзя передать дела тому, кого отключаете.", 422);
    [target] = await db().select().from(schema.users).where(eq(schema.users.id, p.handover.to));
    if (!target || !target.active) throw new UserError("Передать дела можно только тому, у кого доступ открыт.", 422);
  }
  let pw: string | undefined;
  const set: Partial<typeof schema.users.$inferInsert> = {
    ...(nextRole ? { role: nextRole, ...(!p.job && nextRole !== normalizeRole(cur.role) ? { job: jobFor(nextRole) } : {}) } : {}),
    ...(p.job ? { job: p.job } : {}),
    ...(p.businesses?.length ? { businesses: [...new Set(p.businesses)] } : {}),
    ...(p.flags?.finance !== undefined ? { canFinance: p.flags.finance } : {}), ...(p.flags?.health !== undefined ? { canHealth: p.flags.health } : {}),
    ...(p.flags?.export !== undefined ? { canExport: p.flags.export } : {}), ...(p.flags?.approve !== undefined ? { canApprove: p.flags.approve } : {}),
    ...(p.approveLimitCents !== undefined ? { approveLimitCents: p.approveLimitCents } : {}),
    ...(p.active !== undefined ? { active: p.active } : {}), ...(p.name ? { name: p.name } : {}),
    ...(p.locale ? { locale: normalizeLocale(p.locale) } : {}),
    ...(p.sections !== undefined && cur.role !== "owner" ? { sections: cleanSections(p.sections) } : {}),
  };
  if (closing) Object.assign(set, { sessionVersion: cur.sessionVersion + 1, disabledAt: new Date(), disabledBy: actorId, telegramChatId: null, telegramLinkCode: null, telegramLinkExpires: null });
  if (reopening) Object.assign(set, { sessionVersion: cur.sessionVersion + 1, disabledAt: null, disabledBy: null });
  if (p.resetPassword) { pw = tempPassword(); set.passwordHash = await hashPassword(pw); }
  if (!Object.keys(set).length) return { user: cur, tempPassword: undefined, handedOver: 0, moved: EMPTY_WORK, left: EMPTY_WORK };
  let toDeliver: string[] = [];
  let moved: Work = EMPTY_WORK, left: Work = EMPTY_WORK;
  const user = await withTx(async (tx) => {
    const [user] = await tx.update(schema.users).set(set).where(eq(schema.users.id, id)).returning();
    const quiet = new Set(["passwordHash", "sessionVersion", "telegramChatId", "telegramLinkCode", "telegramLinkExpires", "disabledAt", "disabledBy"]);
    const changes: Record<string, [unknown, unknown]> = {};
    for (const k of Object.keys(set)) if (!quiet.has(k)) changes[k] = [(cur as Record<string, unknown>)[k] ?? null, (user as Record<string, unknown>)[k] ?? null];
    if (p.resetPassword) changes.password = ["", "reset"];
    if (closing && cur.telegramChatId) changes.telegram = ["linked", null];
    await mutate(tx, { entityType: "user", entityId: id, actor: userActor(actorId), action: p.role || p.job ? "role_change" : "update", changes });
    if (closing) {
      const i = schema.teamInvites;
      await tx.update(i).set({ revokedAt: new Date(), revokedBy: actorId }).where(and(eq(i.userId, id), eq(i.kind, "reset"), isNull(i.acceptedAt), isNull(i.revokedAt)));
      if (target) {
        const r = await transferWork(tx, cur, target, actorId);
        moved = r.moved; left = r.left;
        toDeliver = await notifyReceiver(tx, cur, target, moved, actorId);
      } else left = await workOf(id, tx as never);
      if (left.total) toDeliver = [...toDeliver, ...(await raiseHandoverCard(tx, cur, left))];
      else await resolveHandoverCard(tx, id);
    }
    return user;
  });
  void deliverMany(toDeliver);
  return { user, tempPassword: pw, handedOver: moved.total, moved, left };
}

/** Что меняет доступ человека: роль, должность, бизнесы, права-флаги, лимит утверждения. Имя, пароль и закрытие доступа — нет. */
export const changesAccess = (b: { role?: unknown; job?: unknown; businesses?: unknown; flags?: unknown; approveLimitEur?: unknown; sections?: unknown }) =>
  b.sections !== undefined || b.role !== undefined || b.job !== undefined || b.businesses !== undefined || b.flags !== undefined || b.approveLimitEur !== undefined;
