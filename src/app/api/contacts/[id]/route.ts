import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { logActivity, normalizePhone } from "@/lib/crm/service";

const Body = z.object({
  name: z.string().min(1).max(120).optional(), phone: z.string().max(30).nullable().optional(), email: z.string().email().nullable().optional().or(z.literal("")),
  note: z.string().max(4000).optional(), tags: z.array(z.string().min(1).max(40)).max(30).optional(), language: z.enum(["lv", "ru", "en"]).optional(),
  consent: z.object({ email: z.boolean(), whatsapp: z.boolean(), sms: z.boolean(), telegram: z.boolean() }).partial().optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const { id } = await params;
  const b = Body.parse(await req.json());
  const [cur] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, id));
  if (!cur) return json({ error: "Не найден" }, 404);
  let consent = cur.consent;
  if (b.consent) {
    consent = { ...cur.consent };
    for (const [k, v] of Object.entries(b.consent)) {
      if (v && !consent[k as keyof typeof consent]) consent[k as keyof typeof consent] = new Date().toISOString();
      if (!v) delete consent[k as keyof typeof consent];
    }
    await logActivity(id, "consent", `Согласия обновлены: ${Object.keys(consent).join(", ") || "нет"}`, { actor: s.name });
  }
  const [c] = await db().update(schema.contacts).set({
    ...(b.name ? { name: b.name } : {}), ...(b.note !== undefined ? { note: b.note } : {}), ...(b.tags ? { tags: b.tags } : {}),
    ...(b.language ? { language: b.language } : {}), ...(b.phone !== undefined ? { phone: normalizePhone(b.phone) } : {}),
    ...(b.email !== undefined ? { email: b.email ? b.email.trim().toLowerCase() : null } : {}), consent,
  }).where(eq(schema.contacts.id, id)).returning();
  return json({ contact: c });
});
