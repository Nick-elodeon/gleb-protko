import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { resendInvite } from "@/lib/team/invite-send";
import { t } from "@/i18n";

type Ctx = { params: Promise<{ id: string }> };

/** «Отправить снова»: новая ссылка на те же 72 часа (прежняя перестаёт работать) и отправка тем же или другим способом. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerInvite"));
  const b = await parseBody(req, z.object({ channel: z.enum(["link", "email", "whatsapp"]).optional(), contact: z.string().trim().max(120).optional() }));
  const r = await resendInvite(uuidParam((await params).id, t("team.api.invite")), s.userId, b);
  return json({ id: r.invite.id, url: r.url, expiresAt: r.invite.expiresAt, outcome: r.outcome });
});
