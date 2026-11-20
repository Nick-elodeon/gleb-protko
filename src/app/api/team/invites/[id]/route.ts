import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, uuidParam } from "@/lib/http";
import { revokeInvite } from "@/lib/team/invites";

type Ctx = { params: Promise<{ id: string }> };

/** Отозвать приглашение: ссылка перестаёт работать сразу. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, "Отзывать приглашения может только владелец.");
  await revokeInvite(uuidParam((await params).id, "Приглашение"), s.userId);
  return json({ ok: true });
});
