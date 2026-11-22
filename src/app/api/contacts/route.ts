import { z } from "zod";
import { and, desc, or, sql } from "drizzle-orm";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { db, schema } from "@/lib/db";
import { findDuplicates } from "@/lib/crm/service";
import { MANUAL_CHANNELS, createContactChecked } from "@/lib/crm/manual";
import { once } from "@/lib/crm/claims";
import { foldLike, foldWords, digitsOnly } from "@/lib/crm/search";
import { getScope, scopeBiz } from "@/lib/scope";
import { assertBiz } from "@/lib/auth/biz-guard";

const Body = z.object({
  business: z.enum(["polar", "homestory"]), name: z.string().trim().min(1).max(120), phone: z.string().max(30).optional(),
  email: z.string().email().max(120).optional().or(z.literal("")), igUsername: z.string().max(60).optional(), language: z.enum(["lv", "ru", "en"]).default("lv"),
  source: z.enum(MANUAL_CHANNELS).nullish(), allowDuplicate: z.boolean().optional(), clientKey: z.string().max(80).optional(),
});

/**
 * Lookup for client pickers.
 *   ?q=text            — search by name / phone / email / Instagram (diacritics ignored), 8 results;
 *   ?phone=&email=&ig= — «такой клиент уже есть?» before creating a new one.
 */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  // The client base is not for staff (masters/SMM): D-42.
  if (s.role === "staff") throw new HttpError(403, "Клиентская база вам недоступна.");
  const u = new URL(req.url);
  const q = u.searchParams.get("q")?.trim() ?? "";
  if (q) {
    const c = schema.contacts;
    const digits = /^[\d\s+()-]+$/.test(q) ? digitsOnly(q) : "";
    const biz = scopeBiz(await getScope());
    const rows = await db().select({ id: c.id, name: c.name, phone: c.phone, email: c.email, igUsername: c.igUsername, businesses: c.businesses }).from(c)
      // По словам: «Глеб Лид» находит «Глеб Тестовый Лид», «Тестовый» — по второй части имени.
      .where(and(or(foldWords([c.name, c.email, c.igUsername, c.phone], q),
        digits.length >= 3 ? sql`regexp_replace(coalesce(${c.phone}, ''), '\D', '', 'g') like ${`%${digits}%`}` : undefined),
        sql`${c.businesses} ?| string_to_array(${biz.join(",")}, ',')`)).orderBy(desc(c.lastActivityAt)).limit(8);
    return json({ contacts: rows });
  }
  const dups = await findDuplicates({ phone: u.searchParams.get("phone") ?? undefined, email: u.searchParams.get("email") ?? undefined, igUsername: u.searchParams.get("ig") ?? undefined });
  return json({ duplicates: dups });
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("editor");
  const b = await parseBody(req, Body);
  assertBiz(s, b.business);
  const r = await once(b.clientKey ? `contact:${b.clientKey}` : null, async () => {
    const contact = await createContactChecked(b.business, {
      name: b.name, phone: b.phone, email: b.email || undefined, igUsername: b.igUsername?.replace(/^@/, ""), language: b.language,
      source: b.source ?? "phone", allowDuplicate: b.allowDuplicate,
    });
    return { contact };
  });
  return json(r);
});
