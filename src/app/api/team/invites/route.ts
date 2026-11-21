import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody } from "@/lib/http";
import { JOBS } from "@/lib/db/schema";
import { createInvite, listInvites } from "@/lib/team/invites";
import { t } from "@/i18n";

const Body = z.object({
  nameHint: z.string().trim().max(80).optional(),
  job: z.enum(JOBS),
  businesses: z.array(z.enum(["polar", "homestory"])).min(1, { error: () => t("team.api.pickBusiness") }),
  locale: z.enum(["ru", "lv"]).optional(),
  flags: z.object({ finance: z.boolean(), health: z.boolean(), export: z.boolean(), approve: z.boolean() }).partial().optional(),
  approveLimitEur: z.number().min(0).max(1_000_000).nullable().optional(),
  code: z.string().trim().max(20).optional(),
});

export const GET = route(async () => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerInvitesView"));
  return json({ invites: await listInvites() });
});

/** Создать приглашение. Ссылка в ответе показывается один раз: в базе остаётся только её отпечаток. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerInvite"));
  const b = await parseBody(req, Body);
  // Права-флаги и лимит утверждения — те же доступы, что и смена прав: кто включил 2FA, подтверждает кодом.
  const grants = (b.flags && Object.values(b.flags).some(Boolean)) || (b.approveLimitEur != null && b.approveLimitEur > 0);
  if (grants) await requireStepUp(s, { code: b.code });
  const r = await createInvite({
    actorId: s.userId, nameHint: b.nameHint, job: b.job, businesses: b.businesses, locale: b.locale, flags: b.flags,
    approveLimitCents: b.approveLimitEur == null ? null : Math.round(b.approveLimitEur * 100),
  });
  return json({ id: r.invite.id, url: r.url, expiresAt: r.invite.expiresAt });
});
