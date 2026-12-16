import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { requireStepUp } from "@/lib/auth/totp";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { JOBS } from "@/lib/db/schema";
import { changesAccess, publicUser, updateUser } from "@/lib/crm/team";
import { workLine } from "@/lib/team/handover";
import { saveShift } from "@/lib/team/shift";
import { t } from "@/i18n";

const Body = z.object({
  role: z.enum(["owner", "manager", "staff", "viewer", "editor"]).optional(), active: z.boolean().optional(), name: z.string().trim().min(1).max(80).optional(),
  job: z.enum(JOBS).optional(), businesses: z.array(z.enum(["polar", "homestory"])).min(1).optional(), locale: z.enum(["ru", "lv"]).optional(),
  flags: z.object({ finance: z.boolean(), health: z.boolean(), export: z.boolean(), approve: z.boolean() }).partial().optional(),
  approveLimitEur: z.number().min(0).max(1_000_000).nullable().optional(),
  /** Только при `active: false`: кому передать открытые дела. `null` или без поля: дела остаются, владельцу придёт карточка. */
  handover: z.object({ to: z.string().uuid() }).nullable().optional(),
  /** Код из приложения: подтверждение смены доступа (или откройте окно кода заранее: `POST /api/auth/step-up`). */
  code: z.string().trim().max(20).optional(),
  /** 0058: section toggles (null = no narrowing) and working hours / vacation. */
  sections: z.object({ allow: z.array(z.string().max(30)).max(30), grant: z.array(z.string().max(30)).max(30).optional() }).nullable().optional(),
  shift: z.object({ mode: z.enum(["business", "own"]).optional(), week: z.record(z.string(), z.unknown()).optional(), vacations: z.array(z.object({ from: z.string(), to: z.string() })).max(40).optional() }).optional(),
});

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  assertCan(s, "user.manage", {}, t("team.api.onlyOwnerAccess"));
  const id = uuidParam((await params).id, t("team.api.employee"));
  const { approveLimitEur, code, shift, ...b } = await parseBody(req, Body);
  // Смена ролей и прав: кто сам включил 2FA, подтверждает кодом; остальным ничего не требуется (решение владельца 20.11).
  if (changesAccess({ ...b, approveLimitEur })) await requireStepUp(s, { code });
  const r = await updateUser(id, { ...b, ...(approveLimitEur !== undefined ? { approveLimitCents: approveLimitEur == null ? null : Math.round(approveLimitEur * 100) } : {}) }, s.userId);
  if (shift) await saveShift(id, shift);
  return json({ user: publicUser(r.user), handedOver: r.handedOver, moved: r.moved, left: r.left, leftLine: workLine(r.left) });
});
