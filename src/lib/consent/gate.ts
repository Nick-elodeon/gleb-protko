/**
 * Consent gate of the engine's `message.send` step (D-47, ROADMAP 4C).
 *
 *   marketing → needs a marketing consent for the channel (journal, with the legacy cache as a fallback), else the message is
 *               not sent and the run journal shows why;
 *   service   → (booking, reminder, order status, waiver link) always passes: a withdrawn marketing consent (STOP) does not
 *               stop a message the client needs.
 *
 * Called from `src/lib/engine/actions.ts` (`gateMessage`) by `sendDraftTask` and by `deliverHit`.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import { fmt } from "../format";
import { CHANNEL_WORD, MARKETING_PURPOSE } from "./purposes";
import { consentState, hasConsent } from "./service";
import { isUnsubscribed, unsubBlockReason } from "./unsubscribe";

export type SendCheck = { ok: true } | { ok: false; code: "no_consent" | "withdrawn" | "no_channel" | "no_contact" | "unsubscribed"; reason: string };

/** `auto`: the message is sent by a rule, the engine or an auto-reply (no person typed it). Only these are stopped by «клиент попросил не писать» (S14). */
export type SendIntent = { contactId: string; channel: string | null | undefined; marketing: boolean; auto?: boolean };

export async function checkSend(p: SendIntent): Promise<SendCheck> {
  // S14: the client asked not to be written to — nothing automatic goes out (service messages included); a person may still write by hand.
  if (p.auto && (await isUnsubscribed(p.contactId))) return { ok: false, code: "unsubscribed", reason: unsubBlockReason() };
  if (!p.marketing) return { ok: true };
  const word = CHANNEL_WORD[p.channel ?? ""] ?? p.channel ?? "канал";
  const purpose = MARKETING_PURPOSE[p.channel ?? ""];
  if (!purpose) return { ok: false, code: "no_channel", reason: `Рассылка в канал «${word}» невозможна: нет цели согласия для этого канала` };
  const [c] = await db().select({ id: schema.contacts.id }).from(schema.contacts).where(eq(schema.contacts.id, p.contactId));
  if (!c) return { ok: false, code: "no_contact", reason: "Клиент не найден" };
  if (await hasConsent(p.contactId, purpose)) return { ok: true };
  const rec = (await consentState(p.contactId)).get(purpose);
  if (rec?.status === "withdrawn") return { ok: false, code: "withdrawn", reason: `Клиент отозвал согласие на рассылки (${word}, ${fmt(rec.createdAt, "d MMM")}): сообщение не отправлено` };
  return { ok: false, code: "no_consent", reason: `Нет согласия на рассылки (${word}): сообщение не отправлено` };
}
