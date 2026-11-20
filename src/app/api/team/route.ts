import { z } from "zod";
import { asc } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { JOBS } from "@/lib/db/schema";
import { createUser, publicUser } from "@/lib/crm/team";

const Flags = z.object({ finance: z.boolean(), health: z.boolean(), export: z.boolean(), approve: z.boolean() }).partial();
/** «Добавить человека»: 3 поля (имя, должность, бизнес) + «Подробнее» (роль прав, флаги, лимит апрува, e-mail). */
const Body = z.object({
  name: z.string().trim().min(1, "Укажите имя").max(80),
  job: z.enum(JOBS).optional(),
  businesses: z.array(z.enum(["polar", "homestory"])).min(1, "Выберите бизнес").optional(),
  role: z.enum(["owner", "manager", "staff", "viewer", "editor"]).optional(),
  email: z.union([z.literal(""), z.string().trim().toLowerCase().min(3).max(120).regex(/^[^\s@]+@[^\s@]+$/, "Логин должен быть вида name@domain")]).optional().nullable(),
  flags: Flags.optional(),
  approveLimitEur: z.number().min(0).max(1_000_000).nullable().optional(),
  code: z.string().trim().max(20).optional(),
});

export const GET = route(async () => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, "Список команды видит только владелец.");
  const users = await db().select().from(schema.users).orderBy(asc(schema.users.createdAt));
  return json({ users: users.map(publicUser) });
});

/** Create a team member with a one-time temporary password and a ready invitation text (link + login + password). */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, "Добавлять людей может только владелец.");
  const b = await parseBody(req, Body);
  // Роль «Владелец», права-флаги и лимит утверждения при создании — те же доступы, что и смена роли (кто включил 2FA, подтверждает кодом).
  const grants = b.role !== undefined || b.job === "owner" || (b.flags && Object.values(b.flags).some(Boolean)) || (b.approveLimitEur != null && b.approveLimitEur > 0);
  if (grants) await requireStepUp(s, { code: b.code });
  const { user, tempPassword, invite } = await createUser({
    name: b.name, job: b.job, businesses: b.businesses, role: b.role, email: b.email || null, flags: b.flags,
    approveLimitCents: b.approveLimitEur == null ? null : Math.round(b.approveLimitEur * 100),
  });
  return json({ user: publicUser(user), tempPassword, invite });
});
