import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { diff, mutate, userActor, withTx } from "@/lib/mutate";
import { telegramConfigured } from "@/lib/notify/telegram";
import { setLocaleCookie, normalizeLocale } from "@/lib/locale";

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Время в формате ЧЧ:ММ");
const Body = z.object({
  name: z.string().trim().min(1, "Укажите имя").max(80).optional(),
  locale: z.enum(["ru", "lv", "en"]).optional(),
  notifyMode: z.enum(["instant", "important", "hourly"]).optional(),
  quietHours: z.object({ from: HHMM, to: HHMM }).nullable().optional(),
});

const view = (u: typeof schema.users.$inferSelect) => ({
  id: u.id, name: u.name, email: u.email, locale: u.locale, notifyMode: u.notifyMode, quietHours: u.quietHours,
  telegramLinked: !!u.telegramChatId, telegramConfigured: telegramConfigured(),
});

export const GET = route(async () => {
  const s = await requireSession("viewer");
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, s.userId));
  return json({ me: view(u) });
});

/** Профиль: имя, язык, режим уведомлений, тихие часы. */
export const PATCH = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const b = await parseBody(req, Body);
  if (!Object.keys(b).length) {
    // Nothing editable in the body (unknown keys such as `role` are stripped): no-op instead of an empty UPDATE (500).
    const [cur] = await db().select().from(schema.users).where(eq(schema.users.id, s.userId));
    return json({ me: view(cur) });
  }
  const u = await withTx(async (tx) => {
    const [cur] = await tx.select().from(schema.users).where(eq(schema.users.id, s.userId));
    const [row] = await tx.update(schema.users).set(b).where(eq(schema.users.id, s.userId)).returning();
    await mutate(tx, { entityType: "user", entityId: s.userId, actor: userActor(s.userId), changes: diff(cur, row, Object.keys(b)) });
    return row;
  });
  if (b.locale) await setLocaleCookie(normalizeLocale(b.locale));
  return json({ me: view(u) });
});
