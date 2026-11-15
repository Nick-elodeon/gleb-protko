import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema } from "@/lib/db";
import { LinkGone, formBool, publicPost } from "@/lib/links";
import { signWaiver } from "@/lib/health/service";
import { WAIVER_STRINGS, WAIVER_VERSION } from "@/lib/health/waiver-text";

const toList = (v: unknown) => (Array.isArray(v) ? v : typeof v === "string" && v ? [v] : []);

class Stale extends Error {
  httpStatus = 409;
}
class NeedItems extends Error {
  httpStatus = 422;
}

/** POST /w/<token>/sign — one transaction: waiver (answers encrypted), health consent, audit, `waiver.signed`, link spent. */
const post = publicPost({
  purpose: "waiver", action: "sign",
  schema: z.object({
    v: z.string().max(40),
    answer: z.enum(["none", "some"]),
    items: z.preprocess(toList, z.array(z.string().max(40)).max(40)),
    note: z.preprocess((v) => (typeof v === "string" && v.trim() ? v.trim() : undefined), z.string().max(500).optional()),
    name: z.string().trim().min(2).max(120),
    agree: formBool.refine((x) => x === true, "Нужно подтвердить анкету"),
  }),
  handle: async (tx, { link, data, ipHash, actor }) => {
    const [row] = await tx.select().from(schema.clientLinks).where(eq(schema.clientLinks.id, link!.id)).for("update");
    if (!row?.contactId) throw new LinkGone();
    // A double tap or a reload of the POST: the first one won, the second changes nothing and lands on the same thank-you page.
    if ((row.data as { signedWaiverId?: string }).signedWaiverId) return;
    if (data.v !== WAIVER_VERSION) throw new Stale("Текст анкеты обновился. Вернитесь на страницу, обновите её и заполните ещё раз.");
    const items = data.answer === "some" ? data.items : [];
    if (data.answer === "some" && !items.length && !data.note) throw new NeedItems(WAIVER_STRINGS.needSome.ru);
    const { waiver } = await signWaiver(tx, {
      contactId: row.contactId, bookingId: row.refType === "booking" ? row.refId : null, items, note: data.answer === "some" ? data.note ?? null : null,
      signedName: data.name, ipHash, actor,
    });
    // The link is spent: it lives two more hours (the thank-you page), then it is a 410 like any other dead link.
    const soon = new Date(Date.now() + 2 * 3_600_000);
    await tx.update(schema.clientLinks).set({ data: { ...(row.data as object), signedWaiverId: waiver.id }, expiresAt: row.expiresAt && row.expiresAt < soon ? row.expiresAt : soon }).where(eq(schema.clientLinks.id, row.id));
  },
});

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return post(req, ctx);
}
