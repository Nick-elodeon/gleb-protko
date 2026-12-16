/**
 * A reply by e-mail through a connected box (SMTP of Gmail, smtp.gmail.com:465) from its own address. The reply stays in the thread of
 * the client: In-Reply-To / References of their last letter, «Re: <subject>». Called only by `sendOut` (a person pressed «Отправить»,
 * or an automatic message the owner turned on); nothing here decides to write to a client by itself.
 */
import { randomUUID } from "node:crypto";
import type { Business, Contact, Conversation } from "@/lib/db/schema";
import { t } from "@/i18n";
import { mailAuthOf, mailboxForSend, setMailboxHealth, patchMailboxMeta } from "./creds";
import { mailThread, OWN_ID_PREFIX } from "./inbound";
import { mailErrorCode, mailErrorText, openSmtp, type MailAuth } from "./transport";

export class MailSendError extends Error {
  constructor(message: string) { super(message); this.name = "MailSendError"; }
}

const BRAND: Record<Business, string> = { homestory: "HomeStory", polar: "Polar Recovery Club" };
const replySubject = (s: string) => (/^\s*(re|aw|ответ|atb)\s*:/i.test(s) ? s : `Re: ${s}`);

/** Null when the business has no working box (the caller falls back to Postmark). Otherwise the Message-ID of the sent letter. */
export async function sendViaMailbox(conv: Pick<Conversation, "business" | "externalId">, contact: Pick<Contact, "email">, text: string, files: { name: string; buf: Buffer; mime: string }[] = []): Promise<string | null> {
  const thread = conv.externalId ? await mailThread(conv.business, conv.externalId).catch(() => null) : null;
  const box = await mailboxForSend(conv.business, thread?.mailboxId);
  if (!box) return null;
  if (!contact.email) throw new MailSendError(t("mail.err.noClientEmail"));
  let auth: MailAuth;
  try { auth = await mailAuthOf(box); } catch { throw new MailSendError(t("mail.err.unreadable")); }
  const domain = auth.address.split("@")[1] ?? "localhost";
  const messageId = `<${OWN_ID_PREFIX}${randomUUID()}@${domain}>`;
  const subject = thread?.subject ? replySubject(thread.subject) : BRAND[conv.business];
  const smtp = await openSmtp(auth);
  try {
    const info = await smtp.sendMail({
      from: { name: BRAND[conv.business], address: auth.address }, to: contact.email, subject, text, messageId,
      ...(files.length ? { attachments: files.map((f) => ({ filename: f.name, content: f.buf, contentType: f.mime })) } : {}),
      ...(thread ? { inReplyTo: thread.messageId, references: thread.references } : {}),
    });
    return (info.messageId ?? messageId).replace(/^<|>$/g, "");
  } catch (e) {
    const code = mailErrorCode(e);
    if (code === "auth" || code === "app_password") {
      await setMailboxHealth(box.id, "broken");
      await patchMailboxMeta(box.id, { lastError: mailErrorText(code, "smtp") });
    }
    throw new MailSendError(mailErrorText(code, "smtp"));
  } finally {
    smtp.close?.();
  }
}

/**
 * A letter that starts no thread (the invitation of a colleague): from the business box, subject and text as given. Null when the business has no
 * working box (the caller offers «скопировать ссылку»). Otherwise the Message-ID.
 */
export async function sendPlainMail(business: Business, to: string, subject: string, text: string): Promise<string | null> {
  const box = await mailboxForSend(business);
  if (!box) return null;
  let auth: MailAuth;
  try { auth = await mailAuthOf(box); } catch { throw new MailSendError(t("mail.err.unreadable")); }
  const domain = auth.address.split("@")[1] ?? "localhost";
  const messageId = `<${OWN_ID_PREFIX}${randomUUID()}@${domain}>`;
  const smtp = await openSmtp(auth);
  try {
    const info = await smtp.sendMail({ from: { name: BRAND[business], address: auth.address }, to, subject, text, messageId });
    return (info.messageId ?? messageId).replace(/^<|>$/g, "");
  } catch (e) {
    const code = mailErrorCode(e);
    if (code === "auth" || code === "app_password") {
      await setMailboxHealth(box.id, "broken");
      await patchMailboxMeta(box.id, { lastError: mailErrorText(code, "smtp") });
    }
    throw new MailSendError(mailErrorText(code, "smtp"));
  } finally {
    smtp.close?.();
  }
}
