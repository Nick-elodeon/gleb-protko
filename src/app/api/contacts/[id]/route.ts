import { z } from "zod";
import { eq } from "drizzle-orm";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { normalizePhone, phoneProblem, findDuplicates } from "@/lib/crm/service";
import { NotFound, UserError } from "@/lib/crm/errors";
import { assertAnyBiz } from "@/lib/auth/biz-guard";
import { withTx, userActor } from "@/lib/mutate";
import { grantConsent, revokeConsent } from "@/lib/consent/service";
import { MARKETING_PURPOSE } from "@/lib/consent/purposes";
import { assertBiz } from "@/lib/auth/biz-guard";
import { syncContactIdentities, suggestDuplicatesFor } from "@/lib/crm/identity";

const Body = z.object({
  name: z.string().trim().min(1).max(120).optional(), phone: z.string().max(30).nullable().optional(), email: z.string().email().max(120).nullable().optional().or(z.literal("")),
  igUsername: z.string().max(60).nullable().optional(), address: z.string().max(300).nullable().optional(),
  note: z.string().max(4000).optional(), tags: z.array(z.string().min(1).max(40)).max(30).optional(), language: z.enum(["lv", "ru", "en"]).optional(),
  businesses: z.array(z.enum(["polar", "homestory"])).min(1).optional(),
  consent: z.object({ email: z.boolean(), whatsapp: z.boolean(), sms: z.boolean(), telegram: z.boolean() }).partial().optional(),
  /** Save even if another client has the same phone/email. */
  allowDuplicate: z.boolean().optional(),
});
type Ctx = { params: Promise<{ id: string }> };

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("editor");
  const id = uuidParam((await params).id, "Клиент");
  const b = await parseBody(req, Body);
  const [cur] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, id));
  if (!cur) throw new NotFound("Клиент не найден: возможно, его уже удалили.");
  if (s.role === "staff") throw new UserError("Клиентская база вам недоступна.", 403);
  assertAnyBiz(s, cur.businesses);
  // Добавить или убрать предприятие клиента можно только своё.
  if (b.businesses) for (const x of new Set([...b.businesses, ...cur.businesses])) if (b.businesses.includes(x) !== cur.businesses.includes(x)) assertBiz(s, x);
  const problem = b.phone ? phoneProblem(b.phone) : null;
  if (problem) throw new UserError(problem, 422);
  const phone = b.phone !== undefined ? normalizePhone(b.phone) : undefined;
  const email = b.email !== undefined ? (b.email ? b.email.trim().toLowerCase() : null) : undefined;
  if (!b.allowDuplicate && ((phone && phone !== cur.phone) || (email && email !== cur.email))) {
    const dups = await findDuplicates({ phone: phone && phone !== cur.phone ? phone : undefined, email: email && email !== cur.email ? email : undefined, excludeId: id });
    if (dups.length) throw new UserError(`Такой телефон или почта уже есть у клиента «${dups[0].name || "без имени"}». Откройте его карточку или подтвердите сохранение.`, 409, { duplicate: dups[0] });
  }
  const patch = {
    ...(b.name ? { name: b.name } : {}), ...(b.note !== undefined ? { note: b.note } : {}), ...(b.tags ? { tags: b.tags } : {}),
    ...(b.language ? { language: b.language } : {}), ...(phone !== undefined ? { phone } : {}),
    ...(email !== undefined ? { email } : {}),
    ...(b.igUsername !== undefined ? { igUsername: b.igUsername ? b.igUsername.replace(/^@/, "").trim() || null : null } : {}),
    ...(b.address !== undefined ? { address: b.address?.trim() || null } : {}),
    ...(b.businesses ? { businesses: b.businesses } : {}),
  };
  // A request with consents only has nothing to set on the contact row itself.
  const [c] = Object.keys(patch).length ? await db().update(schema.contacts).set(patch).where(eq(schema.contacts.id, id)).returning() : [cur];
  // a changed phone, e-mail or login joins the client's ways to reach (the old one stays: they may still write from it)
  if (phone !== undefined || email !== undefined || b.igUsername !== undefined) { await syncContactIdentities(id, { source: "staff" }).catch(() => undefined); await suggestDuplicatesFor(id); }
  // Consents go through the journal (D-47): `consent_records` + the `contacts.consent` cache in one transaction, with audit.
  // Only real changes are written: a checkbox that was off and stays off leaves no «withdrawn» row.
  const changes = Object.entries(b.consent ?? {}).filter(([k, v]) => v !== undefined && Boolean(cur.consent[k as keyof typeof cur.consent]) !== v);
  if (changes.length) {
    await withTx(async (tx) => {
      for (const [k, v] of changes) {
        const i = { purpose: MARKETING_PURPOSE[k], channel: k, source: "staff" as const, actor: userActor(s.userId) };
        if (v) await grantConsent(tx, id, i); else await revokeConsent(tx, id, i);
      }
    });
  }
  const [fresh] = await db().select().from(schema.contacts).where(eq(schema.contacts.id, id));
  return json({ contact: fresh ?? c });
});
