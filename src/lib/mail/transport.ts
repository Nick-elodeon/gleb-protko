/**
 * Direct connection of a mailbox (Gmail / Google Workspace): IMAP for the inbox, SMTP for the replies. Login = the address of the box,
 * password = an «app password» of Google (16 letters) the owner types into «Настройки → Почта».
 *
 * The password lives only inside these calls: both libraries run with logging off, and every error that leaves this file is replaced
 * by a fixed text of the dictionary (`mailErrorText`), so neither a log nor the browser ever sees what the server answered.
 * Tests replace the two factories (`setImapFactory`, `setSmtpFactory`): nothing goes to the network.
 */
import { t } from "@/i18n";

export const GMAIL = { imapHost: "imap.gmail.com", imapPort: 993, smtpHost: "smtp.gmail.com", smtpPort: 465 } as const;

export type MailAuth = { address: string; password: string };

/** The part of imapflow the panel uses (the real client satisfies it). */
export type ImapLike = {
  connect(): Promise<void>;
  logout(): Promise<void>;
  close?(): void;
  mailbox: false | { uidValidity: bigint | number; uidNext?: number; exists?: number };
  getMailboxLock(path: string): Promise<{ release(): void }>;
  search(query: Record<string, unknown>, options?: { uid?: boolean }): Promise<number[] | false | undefined>;
  fetchOne(seq: string, query: { source?: boolean; uid?: boolean; internalDate?: boolean }, options?: { uid?: boolean }): Promise<false | { uid: number; source?: Buffer; internalDate?: Date | string }>;
};
export type SmtpMessage = {
  from: { name: string; address: string }; to: string; subject: string; text: string;
  inReplyTo?: string; references?: string[]; messageId?: string;
  /** 0056: files of the reply (photos, PDF) from «Входящие». */
  attachments?: { filename: string; content: Buffer; contentType: string }[];
};
export type SmtpLike = {
  verify(): Promise<unknown>;
  sendMail(m: SmtpMessage): Promise<{ messageId?: string; accepted?: unknown[] }>;
  close?(): void;
};

async function realImap(a: MailAuth): Promise<ImapLike> {
  const { ImapFlow } = await import("imapflow");
  return new ImapFlow({
    host: GMAIL.imapHost, port: GMAIL.imapPort, secure: true, auth: { user: a.address, pass: a.password },
    logger: false, emitLogs: false, socketTimeout: 60_000, greetingTimeout: 20_000, connectionTimeout: 20_000,
  } as ConstructorParameters<typeof ImapFlow>[0]) as unknown as ImapLike;
}
async function realSmtp(a: MailAuth): Promise<SmtpLike> {
  const nodemailer = (await import("nodemailer")).default;
  return nodemailer.createTransport({
    host: GMAIL.smtpHost, port: GMAIL.smtpPort, secure: true, auth: { user: a.address, pass: a.password },
    logger: false, debug: false, connectionTimeout: 20_000, greetingTimeout: 20_000, socketTimeout: 60_000,
  }) as unknown as SmtpLike;
}

let imapFactory: (a: MailAuth) => Promise<ImapLike> = realImap;
let smtpFactory: (a: MailAuth) => Promise<SmtpLike> = realSmtp;
/** Tests: a fake IMAP server (null = the real one). */
export function setImapFactory(f: ((a: MailAuth) => Promise<ImapLike>) | null) { imapFactory = f ?? realImap; }
/** Tests: a fake SMTP server (null = the real one). */
export function setSmtpFactory(f: ((a: MailAuth) => Promise<SmtpLike>) | null) { smtpFactory = f ?? realSmtp; }
export const openImap = (a: MailAuth) => imapFactory(a);
export const openSmtp = (a: MailAuth) => smtpFactory(a);

export type MailErrorCode = "auth" | "app_password" | "imap_off" | "network" | "unknown";

/** What went wrong, from the error of imapflow / nodemailer. Reads codes and server words only; the text itself is never passed on. */
export function mailErrorCode(e: unknown): MailErrorCode {
  const x = (e ?? {}) as { code?: string; responseCode?: number; authenticationFailed?: boolean; responseText?: string; response?: string; serverResponseCode?: string; message?: string };
  const words = `${x.responseText ?? ""} ${x.response ?? ""} ${x.serverResponseCode ?? ""} ${x.message ?? ""}`;
  if (/application-specific password|app password|534-5\.7\.9/i.test(words)) return "app_password";
  if (/not enabled for IMAP|IMAP access is disabled|IMAP use/i.test(words)) return "imap_off";
  if (x.authenticationFailed || x.code === "EAUTH" || x.responseCode === 535 || x.responseCode === 534 || /AUTHENTICATIONFAILED|Invalid credentials|Username and Password not accepted|BadCredentials/i.test(words)) return "auth";
  if (["ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "ESOCKET", "ECONNECTION", "ETIMEOUT", "EHOSTUNREACH", "NoConnection"].includes(String(x.code ?? ""))) return "network";
  return "unknown";
}

/** The text for the owner (Russian / Latvian dictionary). `where` tells which half failed: reading (IMAP) or sending (SMTP). */
export function mailErrorText(code: MailErrorCode, where: "imap" | "smtp"): string {
  switch (code) {
    case "auth": return t("mail.err.auth");
    case "app_password": return t("mail.err.appPassword");
    case "imap_off": return t("mail.err.imapOff");
    case "network": return t("mail.err.network");
    default: return where === "imap" ? t("mail.err.imapOther") : t("mail.err.smtpOther");
  }
}

/** A real login to IMAP (opens INBOX) and to SMTP. Null when both work, else the text of the first problem. */
export async function probeMailbox(a: MailAuth): Promise<{ ok: true } | { ok: false; code: MailErrorCode; text: string }> {
  let imap: ImapLike | null = null;
  try {
    imap = await openImap(a);
    await imap.connect();
    const lock = await imap.getMailboxLock("INBOX");
    lock.release();
  } catch (e) {
    const code = mailErrorCode(e);
    return { ok: false, code, text: mailErrorText(code, "imap") };
  } finally {
    await imap?.logout().catch(() => imap?.close?.());
  }
  let smtp: SmtpLike | null = null;
  try {
    smtp = await openSmtp(a);
    await smtp.verify();
  } catch (e) {
    const code = mailErrorCode(e);
    return { ok: false, code, text: mailErrorText(code, "smtp") };
  } finally {
    smtp?.close?.();
  }
  return { ok: true };
}
