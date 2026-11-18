import { eq } from "drizzle-orm";
import { z } from "zod";
import { schema } from "@/lib/db";
import { LinkGone, formBool, publicPost } from "@/lib/links";
import { grantPersonalConsentTx } from "@/lib/pool/consent";
import { PAID_ADS_VERSION } from "@/lib/pool/consent-text";

class Stale extends Error {
  httpStatus = 409;
}

/**
 * POST /pc/<token>/sign — a person's own consent for paid ads (online checkbox, versioned text): the consent journal row, a
 * `material_consents` row for every material of the shoot, audit. A second tap changes nothing.
 */
const post = publicPost({
  purpose: "photo_consent", action: "sign",
  schema: z.object({ v: z.string().max(40), name: z.string().trim().min(2).max(120), agree: formBool.refine((x) => x === true, "Нужно подтвердить согласие"), guardian: formBool.optional() }),
  handle: async (tx, { link, data, ipHash, actor }) => {
    const [row] = await tx.select().from(schema.clientLinks).where(eq(schema.clientLinks.id, link!.id)).for("update");
    if (!row?.contactId) throw new LinkGone();
    if (data.v !== PAID_ADS_VERSION) throw new Stale("Текст согласия обновился. Обновите страницу и подтвердите ещё раз.");
    const d = row.data as { collectionId?: string };
    await grantPersonalConsentTx(tx, {
      contactId: row.contactId, scope: "photo_paid_ads", basis: "online_checkbox", collectionId: d.collectionId ?? null, textVersion: PAID_ADS_VERSION,
      source: "link", guardian: data.guardian === true, actor, evidence: { signedName: data.name, ipHash },
    });
  },
});

export async function POST(req: Request, ctx: { params: Promise<{ token: string }> }) {
  return post(req, ctx);
}
