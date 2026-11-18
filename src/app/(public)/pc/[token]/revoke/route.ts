import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema } from "@/lib/db";
import { LinkGone, publicPost } from "@/lib/links";
import { revokePersonalConsentTx } from "@/lib/pool/consent";

/**
 * POST /pc/<token>/revoke — withdrawal by the same link (as easy as giving it): the journal gets «withdrawn», every material of this person
 * goes to `hold`, the owner gets tasks to take posts down and pause ads (3 working days).
 */
const post = publicPost({
  purpose: "photo_consent", action: "revoke",
  schema: z.object({}),
  handle: async (tx, { link, actor }) => {
    const [row] = await tx.select().from(schema.clientLinks).where(eq(schema.clientLinks.id, link!.id)).for("update");
    if (!row?.contactId) throw new LinkGone();
    await revokePersonalConsentTx(tx, row.contactId, "photo_paid_ads", actor, "Отзыв по ссылке клиента");
  },
});

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return post(req, ctx);
}
