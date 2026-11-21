import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, uuidParam } from "@/lib/http";
import { revokeInvite } from "@/lib/team/invites";
import { t } from "@/i18n";

type Ctx = { params: Promise<{ id: string }> };

/** Отозвать приглашение: ссылка перестаёт работать сразу. */
export const DELETE = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerRevoke"));
  await revokeInvite(uuidParam((await params).id, t("team.api.invite")), s.userId);
  return json({ ok: true });
});
