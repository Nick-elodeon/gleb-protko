import { asc } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { publicUser } from "@/lib/crm/team";
import { t } from "@/i18n";

/**
 * Список команды. Новых людей добавляет приглашение по ссылке (`POST /api/team/invites`): временный пароль в мессенджере
 * больше не выдаётся (03-spec S15).
 */
export const GET = route(async () => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerList"));
  const users = await db().select().from(schema.users).orderBy(asc(schema.users.createdAt));
  return json({ users: users.map(publicUser) });
});
