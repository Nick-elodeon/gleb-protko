import { z } from "zod";
import { asc } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { createUser, publicUser } from "@/lib/crm/team";

const Body = z.object({
  email: z.string().trim().toLowerCase().min(3, "Укажите логин или почту").max(120).regex(/^[^\s@]+@[^\s@]+$/, "Логин должен быть вида name@domain"),
  name: z.string().trim().min(1, "Укажите имя").max(80), role: z.enum(["owner", "manager", "staff", "viewer", "editor"]).default("manager"),
});

export const GET = route(async () => {
  await requireSession("owner");
  const users = await db().select().from(schema.users).orderBy(asc(schema.users.createdAt));
  return json({ users: users.map(publicUser) });
});

/** Create a team member with a one-time temporary password (shown once, change it in «Мой пароль»). */
export const POST = route(async (req: Request) => {
  await requireSession("owner");
  const b = await parseBody(req, Body);
  const { user, tempPassword } = await createUser(b);
  return json({ user: publicUser(user), tempPassword });
});

