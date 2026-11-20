import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { JOBS } from "@/lib/db/schema";
import { changesAccess, inviteText, publicUser, updateUser } from "@/lib/crm/team";

const Body = z.object({
  role: z.enum(["owner", "manager", "staff", "viewer", "editor"]).optional(), active: z.boolean().optional(), name: z.string().trim().min(1).max(80).optional(),
  resetPassword: z.boolean().optional(), job: z.enum(JOBS).optional(), businesses: z.array(z.enum(["polar", "homestory"])).min(1).optional(),
  flags: z.object({ finance: z.boolean(), health: z.boolean(), export: z.boolean(), approve: z.boolean() }).partial().optional(),
  approveLimitEur: z.number().min(0).max(1_000_000).nullable().optional(),
  /** Код из приложения: подтверждение смены доступа (или откройте окно кода заранее: `POST /api/auth/step-up`). */
  code: z.string().trim().max(20).optional(),
});

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, "Менять доступ может только владелец.");
  const id = uuidParam((await params).id, "Сотрудник");
  const { approveLimitEur, code, ...b } = await parseBody(req, Body);
  // S1 (03-spec §8): смена ролей и прав — под кодом. Без включённого 2FA: 403 `need_2fa` («Включите двухфакторный вход»).
  if (changesAccess({ ...b, approveLimitEur })) await requireStepUp(s, { code, require2fa: true });
  const r = await updateUser(id, { ...b, ...(approveLimitEur !== undefined ? { approveLimitCents: approveLimitEur == null ? null : Math.round(approveLimitEur * 100) } : {}) }, s.userId);
  return json({
    user: publicUser(r.user), tempPassword: r.tempPassword ?? null, handedOver: r.handedOver,
    invite: r.tempPassword ? inviteText({ name: r.user.name, email: r.user.email, password: r.tempPassword }) : null,
  });
});
