import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business } from "../db/schema";

/** Timeline entry of a contact (shown on the contact page and in the deal history). */
export async function logActivity(contactId: string, kind: string, text: string, opts: { business?: Business | null; ref?: string; actor?: string } = {}) {
  await db().insert(schema.activities).values({ contactId, kind, text, business: opts.business ?? null, ref: opts.ref ?? null, actor: opts.actor ?? "system" });
  await db().update(schema.contacts).set({ lastActivityAt: new Date() }).where(eq(schema.contacts.id, contactId));
}
