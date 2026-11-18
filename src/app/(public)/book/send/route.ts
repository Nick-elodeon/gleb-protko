import { createHash } from "node:crypto";
import { and, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import { schema } from "@/lib/db";
import { formBool, formOptional, publicPost } from "@/lib/links";
import { grantConsent } from "@/lib/consent/service";
import { createTask } from "@/lib/crm/tasks";
import { normalizePhone } from "@/lib/crm/service";
import { fmt } from "@/lib/format";
import { emit } from "@/lib/mutate";
import { BOOK_PARTS, BOOK_TEXT, BOOK_TEXT_VERSION } from "../text";
import { captureFrom, hasSource } from "@/lib/tracking/capture";
import { grantAdMatchingFromForm } from "@/lib/tracking/consent";
import { recordTouch } from "@/lib/tracking/touch";
import { resolveLead } from "@/lib/tracking/resolve";

class Invalid extends Error {
  httpStatus = 400;
}

/**
 * POST /book/send — a request, not a booking (D-45): contact (found or created) + data-processing consent (mandatory) +
 * a task for the admin «Записать в Altegio» + event `booking.requested`, all in one transaction. No link: rate limit by ip.
 */
const post = publicPost({
  purpose: null, action: "request",
  schema: z.object({
    service: z.string().trim().min(1).max(80),
    date: formOptional(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
    part: z.enum(["any", "morning", "day", "evening"]).default("any"),
    guests: z.preprocess((v) => (v === "" || v === undefined ? 1 : Number(v)), z.number().int().min(1).max(10)),
    name: z.string().trim().min(2).max(120),
    phone: formOptional(z.string().trim().max(40)),
    email: formOptional(z.string().trim().toLowerCase().email().max(120)),
    note: formOptional(z.string().trim().max(500)),
    consent: formBool.refine((x) => x === true, "Нужно согласие на обработку данных"),
    // M0-6 / M6: the visit source (server-read from the /book URL) and the optional, unticked `ad_matching` consent
    src: formOptional(z.string().max(1500)),
    ad_matching: formBool.optional(),
  }),
  handle: async (tx, { data, ipHash, actor }) => {
    const phone = normalizePhone(data.phone ?? null);
    const email = data.email ?? null;
    if (!phone && !email) throw new Invalid(BOOK_TEXT.needContact);
    const c = schema.contacts;
    // Two requests at once (double tap, reload): the second waits here, then finds the contact and the task of the first one
    // (no second contact, no 500 on the unique task key).
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`book:${phone ?? email}`}))`);
    const [found] = await tx.select().from(c).where(or(phone ? eq(c.phone, phone) : undefined, email ? eq(c.email, email) : undefined)).limit(1);
    let contact = found;
    if (!contact) {
      [contact] = await tx.insert(c).values({ name: data.name, phone, email, language: "ru", businesses: ["polar"], source: "web" }).returning();
      await tx.insert(schema.activities).values({ contactId: contact.id, kind: "contact", text: "Новый контакт: заявка на запись", business: "polar", actor: "system" });
    } else if (!contact.businesses.includes("polar")) {
      await tx.update(c).set({ businesses: [...contact.businesses, "polar"] }).where(eq(c.id, contact.id));
    }
    await grantConsent(tx, contact.id, { purpose: "data_processing", channel: "web", source: "form", textVersion: BOOK_TEXT_VERSION, evidence: { ipHash }, actor });

    const part = BOOK_PARTS.find((p) => p.key === data.part)?.label ?? "Любое";
    const when = `${data.date ? fmt(new Date(`${data.date}T12:00:00Z`), "d MMMM") : "дата не указана"}, ${part.toLowerCase()}`;
    // one request per contact + wish + hour: a double tap or a reload of the POST makes one task
    const bucket = new Date().toISOString().slice(0, 13);
    const refKey = `book:${contact.id}:${createHash("sha1").update(`${data.service}|${data.date ?? ""}|${data.part}|${bucket}`).digest("hex").slice(0, 12)}`;
    const [dup] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.refKey, refKey));
    if (dup) return;
    const [admin] = await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.active, true), eq(schema.users.job, "admin"))).limit(1);
    const task = await createTask(tx, {
      title: `Записать в Altegio: ${contact.name || data.name}, ${data.service}, ${when}`.slice(0, 300), business: "polar", contactId: contact.id,
      assigneeId: admin?.id ?? null, dueAt: new Date(Date.now() + 2 * 3_600_000), priority: "high", refKey,
      description: [`Услуга: ${data.service}`, `Желаемое время: ${when}`, `Гостей: ${data.guests}`, `Связь: ${[phone, email].filter(Boolean).join(", ")}`, data.note ? `Пожелания: ${data.note}` : ""].filter(Boolean).join("\n"),
      data: { source: "book", form: "book" },
    }, actor);
    // M6 (G.3): touch from the URL of /book + lead attribution; click ids are kept only with `ad_matching` (no banner here)
    if (data.ad_matching) await grantAdMatchingFromForm(tx, contact.id, { ipHash }, actor);
    const src = captureFrom(new URLSearchParams(data.src ?? ""), { landing: "/book" });
    if (hasSource(src)) await recordTouch(tx, { business: "polar", kind: "book", source: src, consent: {}, contactId: contact.id, keepClickIds: Boolean(data.ad_matching), dedupeKey: `book:${refKey}` });
    await resolveLead(tx, { business: "polar", contactId: contact.id, leadKind: "book", sourceRef: `book:${refKey}`, leadAt: new Date() });
    await emit(tx, "booking.requested", { data: { contactId: contact.id, taskId: task.id }, entity: { type: "contact", id: contact.id }, business: "polar", actor, dedupeKey: `booking.requested:${refKey}` });
    return { entity: { type: "contact", id: contact.id } };
  },
});

/** A wrapper keeps the route's own signature (Next validates the second argument of a handler without a dynamic segment). */
export async function POST(req: Request): Promise<Response> {
  return post(req);
}
