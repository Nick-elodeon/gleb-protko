import { and, desc, eq, ilike, or } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { normalizePhone } from "@/lib/crm/service";
import { usablePasses } from "@/lib/crm/passes";

/** Contact lookup for the booking form: by name / phone / @instagram, with the passes they can book with. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  if (s.role === "staff") throw new HttpError(403, "Клиентская база вам недоступна.");
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 60);
  const id = url.searchParams.get("id");
  const c = schema.contacts;
  const where = id && /^[0-9a-f-]{36}$/i.test(id) ? eq(c.id, id) : q.length >= 2
    ? or(ilike(c.name, `%${q.replace(/[%_\\]/g, "\\$&")}%`), ilike(c.phone, `%${q.replace(/[^\d+]/g, "") || "~~~"}%`), ilike(c.igUsername, `%${q.replace(/^@/, "").replace(/[%_\\]/g, "\\$&")}%`))
    : null;
  if (!where) return json({ contacts: [] });
  const rows = await db().select({ id: c.id, name: c.name, phone: c.phone, igUsername: c.igUsername, visits: c.visits })
    .from(c).where(and(where)).orderBy(desc(c.lastActivityAt)).limit(8);
  const phone = normalizePhone(q);
  const exact = phone && q.replace(/\D/g, "").length >= 8 ? rows.find((r) => r.phone === phone)?.id ?? null : null;
  const withPasses = await Promise.all(rows.map(async (r) => ({ ...r, passes: (await usablePasses(r.id)).map((p) => ({ id: p.id, title: p.title, remaining: p.remaining, validUntil: p.validUntil, status: p.status })) })));
  return json({ contacts: withPasses, exactPhoneMatch: exact });
});
