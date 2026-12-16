/**
 * Inbound mail of the connected boxes (worker, every 2 minutes): IMAP INBOX by UID → the shared handler of inbound letters
 * (`ingestEmail`, the same as Postmark) → «Переписка» of the client by the sender address.
 *
 * - cursor per box: the last UID read + UIDVALIDITY (`meta`); a new UIDVALIDITY means the box was rebuilt: the last 30 days are read again
 *   (dedupe by Message-ID keeps every letter once);
 * - first connection: the letters of the last 30 days come in QUIETLY (history: no «ждёт ответа», no tasks, no events — so no AI and no
 *   automatic replies), later letters are live;
 * - our own letters (from a connected box, our Message-ID) and robots are skipped; newsletters go only to a client we already know;
 * - nothing is ever sent from here.
 */
import { and, eq } from "drizzle-orm";
import { simpleParser, type ParsedMail } from "mailparser";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { IntegrationCredential } from "@/lib/db/schema/mkt";
import { env } from "@/lib/env";
import { t } from "@/i18n";
import { ingestEmail, mailKind } from "@/lib/crm/webhooks";
import { emailMedia } from "@/lib/channels/inbound";
import { activeMailboxRows, mailAuthOf, mailboxMeta, normAddress, ownMailAddresses, patchMailboxMeta, setMailboxHealth, type MailboxMeta } from "./creds";
import { mailErrorCode, mailErrorText, openImap, type ImapLike } from "./transport";

export const BACKFILL_DAYS = 30;
/** Letters per box per run: a big first import continues on the next run (every 2 minutes). */
export const MAX_PER_RUN = 150;
/** A letter that fails this many times in a row is passed over (it must not block the box forever). */
const MAX_TRIES = 3;
/** Message-ID of the letters the panel sends (`<gp.…@domain>`): a copy of them is never a client letter. */
export const OWN_ID_PREFIX = "gp.";

export const THREAD_PROVIDER = "mail-thread";
export type MailThread = { mailboxId: string; messageId: string; references: string[]; subject: string };
const threadKey = (business: Business, email: string) => `${business}:${email.toLowerCase()}`;

/** The thread of a client (the box they wrote to, their last Message-ID, the subject): replies go in the same thread. */
export async function mailThread(business: Business, email: string): Promise<MailThread | null> {
  const [row] = await db().select({ payload: schema.webhookEvents.payload }).from(schema.webhookEvents)
    .where(and(eq(schema.webhookEvents.provider, THREAD_PROVIDER), eq(schema.webhookEvents.dedupeKey, threadKey(business, email))));
  return (row?.payload as MailThread | undefined) ?? null;
}
export async function saveMailThread(business: Business, email: string, th: MailThread) {
  await db().insert(schema.webhookEvents).values({ provider: THREAD_PROVIDER, dedupeKey: threadKey(business, email), payload: th as unknown as Record<string, unknown>, processedAt: new Date() })
    .onConflictDoUpdate({ target: [schema.webhookEvents.provider, schema.webhookEvents.dedupeKey], set: { payload: th as unknown as Record<string, unknown>, processedAt: new Date() } });
}

const bracket = (id: string) => (id.startsWith("<") ? id : `<${id}>`);
const bare = (id: string) => id.trim().replace(/^<|>$/g, "");

/** The reply without the quoted history below it (Gmail «On … wrote:», Outlook separators, «>» lines). */
export function stripQuoted(text: string): string {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const wrote = /(wrote|schrieb|пишет|написал|написала|написал\(а\)|rakstīja):\s*$/i;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (wrote.test(l) || (l && i + 1 < lines.length && wrote.test(`${l} ${lines[i + 1].trim()}`) && /^(on|в|am|le)\b|\d/i.test(l))) break;
    if (/^-{2,}\s*(original message|forwarded message|исходное сообщение|пересылаемое сообщение)/i.test(l) || /^_{10,}$/.test(l)) break;
    if (l.startsWith(">")) continue;
    out.push(lines[i]);
  }
  const s = out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return s || text.trim();
}

const refsOf = (v: ParsedMail["references"]): string[] => (Array.isArray(v) ? v : v ? String(v).split(/\s+/) : []).map(bare).filter(Boolean);

/** One parsed letter of a box → the dialog of the client. Exported for the tests. */
export async function processParsed(box: { id: string; business: Business; address: string }, parsed: ParsedMail, o: { quiet: boolean; own: Set<string>; fallbackId: string; receivedAt?: Date | null }) {
  const sender = parsed.from?.value?.find((v) => v.address)?.address ?? "";
  const from = normAddress(sender);
  const id = bare(parsed.messageId ?? "") || o.fallbackId;
  if (!from) return { stored: false as const, reason: "skip" as const };
  if (id.startsWith(OWN_ID_PREFIX) || from === normAddress(box.address)) return { stored: false as const, reason: "own" as const };
  // raw header lines: mailparser folds List-* into one structured value, the raw lines keep every header as it came
  const headers = (parsed.headerLines ?? []).map((h) => ({ Name: h.key, Value: h.line.slice(h.line.indexOf(":") + 1).trim() }));
  const kind = mailKind({ from, headers, own: o.own });
  const files = (parsed.attachments ?? []).filter((a) => a.contentDisposition !== "inline" && !a.related).map((a) => a.filename || a.contentType).filter(Boolean);
  const body = stripQuoted(parsed.text ?? "");
  const text = [parsed.subject ? t("mail.in.subject", { subject: parsed.subject }) : "", body, files.length ? t("mail.in.attachments", { list: files.slice(0, 10).join(", ") }) : ""].filter(Boolean).join("\n\n");
  const at = parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date : o.receivedAt ?? undefined;
  // 0056: the files themselves go into the dialog (inline pictures of the signature are not files)
  const media = emailMedia((parsed.attachments ?? []).map((a) => ({ name: a.filename ?? null, mime: a.contentType, content: a.content, inline: a.contentDisposition === "inline" || Boolean(a.related) })));
  const r = await ingestEmail({ business: box.business, from, fromName: parsed.from?.value?.[0]?.name || null, text: text || t("mail.in.empty"), messageId: id, at, kind, quiet: o.quiet, files: media });
  if (r.stored) {
    // References of the letter; a client program that sends none still continues the thread we know
    let refs = refsOf(parsed.references);
    if (!refs.length && parsed.inReplyTo) refs = refsOf(parsed.inReplyTo);
    if (!refs.length) refs = ((await mailThread(box.business, from))?.references ?? []).map(bare);
    await saveMailThread(box.business, from, { mailboxId: box.id, messageId: bracket(id), references: [...refs.filter((x) => x !== id), id].slice(-10).map(bracket), subject: (parsed.subject ?? "").slice(0, 300) });
  }
  return r;
}

export type PollResult = { address: string; stored: number; skipped: number; failed: number; error?: string; done: boolean };

/** Own addresses: the connected boxes and the Postmark sender addresses. */
async function ownAddresses(): Promise<Set<string>> {
  const own = await ownMailAddresses();
  const e = env();
  for (const v of [e.EMAIL_FROM_HOMESTORY, e.EMAIL_FROM_POLAR]) { const a = v?.toLowerCase().match(/[^<\s]+@[^>\s]+/)?.[0]; if (a) own.add(a); }
  return own;
}

/** Read one box. Never throws: a problem is written to the box (`lastError`, «войдите заново» when Google refuses the password). */
export async function pollMailbox(row: IntegrationCredential, own: Set<string>, now = new Date()): Promise<PollResult> {
  const m = mailboxMeta(row);
  const res: PollResult = { address: m.address, stored: 0, skipped: 0, failed: 0, done: false };
  let imap: ImapLike | null = null;
  const fail = async (e: unknown) => {
    const code = mailErrorCode(e);
    res.error = mailErrorText(code, "imap");
    if (code === "auth" || code === "app_password" || code === "imap_off") await setMailboxHealth(row.id, "broken");
    await patchMailboxMeta(row.id, { lastError: res.error, lastPollAt: now.toISOString() });
    return res;
  };
  try {
    imap = await openImap(await mailAuthOf(row));
    await imap.connect();
  } catch (e) {
    await imap?.logout().catch(() => imap?.close?.());
    return fail(e);
  }
  const patch: Partial<MailboxMeta> = {};
  try {
    const lock = await imap.getMailboxLock("INBOX");
    try {
      const mb = imap.mailbox;
      const uv = mb ? String(mb.uidValidity) : "";
      let lastUid = m.lastUid ?? null;
      let until = m.backfillUntilUid ?? null;
      let uids: number[];
      if (lastUid == null || (m.uidValidity && m.uidValidity !== uv)) {
        // first run (or the box was rebuilt): the last 30 days, quietly
        uids = ((await imap.search({ since: new Date(now.getTime() - BACKFILL_DAYS * 86_400_000) }, { uid: true })) || []).slice().sort((a, b) => a - b);
        until = uids.length ? uids[uids.length - 1] : Math.max(0, (mb && mb.uidNext ? mb.uidNext : 1) - 1);
        lastUid = uids.length ? uids[0] - 1 : until;
        Object.assign(patch, { uidValidity: uv, backfillUntilUid: until, lastUid, firstSyncDone: false });
      } else {
        uids = ((await imap.search({ uid: `${lastUid + 1}:*` }, { uid: true })) || []).filter((u) => u > lastUid!).sort((a, b) => a - b);
      }
      let failUid = m.failUid ?? null, failTries = m.failTries ?? 0;
      for (const uid of uids.slice(0, MAX_PER_RUN)) {
        try {
          const msg = await imap.fetchOne(String(uid), { source: true, uid: true, internalDate: true }, { uid: true });
          if (msg && msg.source) {
            const parsed = await simpleParser(msg.source, { skipImageLinks: true, maxHtmlLengthToParse: 2_000_000 });
            const r = await processParsed({ id: row.id, business: m.business, address: m.address }, parsed, {
              quiet: until != null && uid <= until, own, fallbackId: `imap.${m.address}.${uv}.${uid}`,
              receivedAt: msg.internalDate ? new Date(msg.internalDate) : null,
            });
            if (r.stored) res.stored++; else res.skipped++;
          } else res.skipped++;
          lastUid = uid; failUid = null; failTries = 0;
        } catch (e) {
          // a database or parsing problem: stop here and retry this letter next time; after MAX_TRIES it is passed over
          console.error("[mail] letter failed", (e as Error).name);
          res.failed++;
          failTries = failUid === uid ? failTries + 1 : 1;
          failUid = uid;
          if (failTries >= MAX_TRIES) { lastUid = uid; failUid = null; failTries = 0; continue; }
          break;
        }
      }
      Object.assign(patch, { failUid, failTries });
      patch.lastUid = lastUid;
      res.done = until == null || (lastUid ?? 0) >= until;
      if (res.done) patch.firstSyncDone = true;
    } finally {
      lock.release();
    }
  } catch (e) {
    await imap.logout().catch(() => imap?.close?.());
    if (Object.keys(patch).length) await patchMailboxMeta(row.id, patch);
    return fail(e);
  }
  await imap.logout().catch(() => imap?.close?.());
  await patchMailboxMeta(row.id, { ...patch, lastPollAt: now.toISOString(), lastError: null, received: (m.received ?? 0) + res.stored });
  if (row.health !== "ok") await setMailboxHealth(row.id, "ok");
  return res;
}

/** The worker job: every working box, one after another. */
export async function pollMailboxes(now = new Date()): Promise<{ boxes: number; stored: number; failed: number; errors: number }> {
  const rows = await activeMailboxRows();
  if (!rows.length) return { boxes: 0, stored: 0, failed: 0, errors: 0 };
  const own = await ownAddresses();
  let stored = 0, failed = 0, errors = 0;
  for (const r of rows) {
    const x = await pollMailbox(r, own, now);
    stored += x.stored; failed += x.failed; if (x.error) errors++;
  }
  return { boxes: rows.length, stored, failed, errors };
}
