import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, uuidParam } from "@/lib/http";
import { createResetInvite } from "@/lib/team/invites";

type Ctx = { params: Promise<{ id: string }> };

/** Новая ссылка «Задать пароль» для человека, который уже в команде (вместо временного пароля в мессенджере). */
export const POST = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, "Менять доступ может только владелец.");
  const r = await createResetInvite(uuidParam((await params).id, "Сотрудник"), s.userId);
  return json({ id: r.invite.id, url: r.url, expiresAt: r.invite.expiresAt });
});
