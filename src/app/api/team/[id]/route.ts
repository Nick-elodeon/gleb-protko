import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { publicUser, updateUser } from "@/lib/crm/team";

const Body = z.object({
  role: z.enum(["owner", "manager", "staff", "viewer", "editor"]).optional(), active: z.boolean().optional(), name: z.string().trim().min(1).max(80).optional(),
  resetPassword: z.boolean().optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("owner");
  const id = uuidParam((await params).id, "Сотрудник");
  const b = await parseBody(req, Body);
  const r = await updateUser(id, b, s.userId);
  return json({ user: publicUser(r.user), tempPassword: r.tempPassword ?? null });
});
