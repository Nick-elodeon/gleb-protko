/**
 * Mailboxes of the businesses connected directly (Gmail / Google Workspace, no Postmark). The OWNER enters in «Настройки → Подключения →
 * Почта» the address, the Google app password and the business. Several boxes per business are allowed (HomeStory has two).
 *
 * Same approach as Altegio (`lib/altegio/creds.ts`): `integration_credentials`, provider `mail_box`, the app password encrypted
 * (`secret_cipher`), never returned to the browser (only `toView`), never logged. `meta` holds only non-secret facts: the address, the
 * business, the reading cursor (last UID of INBOX) and the last problem in words of the dictionary.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { IntegrationCredential } from "@/lib/db/schema/mkt";
import { readSecret, revokeCredential, saveCredential } from "@/lib/integrations/credentials";
import { ConnectError } from "@/lib/integrations/meta/connect";
import type { Actor } from "@/lib/mutate";
import { t } from "@/i18n";
import { probeMailbox, type MailAuth } from "./transport";

export const MAIL_PROVIDER = "mail_box" as const;

export type MailboxMeta = {
  address: string; business: Business;
  /** INBOX cursor: the last UID read, and the UIDVALIDITY it belongs to (a new value = the box was rebuilt, read it again). */
  lastUid?: number | null; uidValidity?: string | null;
  /** First connection: letters with UID up to this one are history (last 30 days), they come in quietly. */
  backfillUntilUid?: number | null; firstSyncDone?: boolean;
  lastPollAt?: string | null; lastError?: string | null; received?: number;
  /** A letter that failed to be read (retried next run, passed over after a few tries). */
  failUid?: number | null; failTries?: number;
};

export type MailboxView = {
  id: string; address: string; business: Business; status: string; health: string;
  checkedAt: string | null; lastPollAt: string | null; lastError: string | null; received: number; firstSyncDone: boolean;
};

const C = () => schema.integrationCredentials;
const metaOf = (r: Pick<IntegrationCredential, "meta">) => r.meta as unknown as MailboxMeta;

export const normAddress = (v: string) => v.trim().toLowerCase();
const ADDRESS = /^[^\s@<>()",;]+@[^\s@<>()",;]+\.[a-z]{2,}$/i;
/** Google shows the app password as «abcd efgh ijkl mnop»: spaces do not matter. */
export const normAppPassword = (v: string) => v.replace(/\s+/g, "");

export function toMailboxView(r: IntegrationCredential): MailboxView {
  const m = metaOf(r);
  return {
    id: r.id, address: m.address, business: (m.business ?? r.business) as Business, status: r.status, health: r.health,
    checkedAt: r.healthCheckedAt ? r.healthCheckedAt.toISOString() : null, lastPollAt: m.lastPollAt ?? null, lastError: m.lastError ?? null,
    received: m.received ?? 0, firstSyncDone: Boolean(m.firstSyncDone),
  };
}

/** Every box not disconnected (active and broken), oldest first. */
export async function listMailboxRows(): Promise<IntegrationCredential[]> {
  return db().select().from(C()).where(and(eq(C().provider, MAIL_PROVIDER), sql`${C().status} <> 'revoked'`)).orderBy(asc(C().createdAt));
}
export async function listMailboxes(): Promise<MailboxView[]> {
  return (await listMailboxRows()).map(toMailboxView);
}
/** Boxes the worker reads: connected and not marked «войдите заново». */
export async function activeMailboxRows(business?: Business): Promise<IntegrationCredential[]> {
  const rows = await db().select().from(C()).where(and(eq(C().provider, MAIL_PROVIDER), eq(C().status, "active"))).orderBy(asc(C().createdAt));
  return rows.filter((r) => r.health !== "broken" && (!business || r.business === business));
}
/** A working box exists for the business: e-mail replies go through it. */
export async function mailboxReady(business: Business): Promise<boolean> {
  return (await activeMailboxRows(business).catch(() => [])).length > 0;
}
/** Any working box (for «K из 7»). */
export async function anyMailboxReady(): Promise<boolean> {
  return (await activeMailboxRows().catch(() => [])).length > 0;
}
/** Addresses of our own boxes (any status but disconnected): a letter from them is ours, never a client. */
export async function ownMailAddresses(): Promise<Set<string>> {
  return new Set((await listMailboxRows().catch(() => [])).map((r) => normAddress(metaOf(r).address ?? "")).filter(Boolean));
}

/** The box a reply goes from: the one the client wrote to (if it still works), else the oldest working box of the business. */
export async function mailboxForSend(business: Business, preferId?: string | null): Promise<IntegrationCredential | null> {
  const rows = await activeMailboxRows(business);
  return rows.find((r) => r.id === preferId) ?? rows[0] ?? null;
}

/** Address + password for one call. The password must not outlive the call. */
export async function mailAuthOf(r: IntegrationCredential): Promise<MailAuth> {
  return { address: metaOf(r).address, password: await readSecret(r.id) };
}

/** Merge non-secret facts into `meta` (cursor, last poll, last problem). */
export async function patchMailboxMeta(id: string, patch: Partial<MailboxMeta>) {
  await db().update(C()).set({ meta: sql`${C().meta} || ${JSON.stringify(patch)}::jsonb`, updatedAt: new Date() }).where(eq(C().id, id));
}
export async function setMailboxHealth(id: string, health: "ok" | "broken") {
  await db().update(C()).set({ health, healthCheckedAt: new Date(), updatedAt: new Date() }).where(eq(C().id, id));
}
export { metaOf as mailboxMeta };

export type ConnectMailboxInput = { address: string; password: string; business: Business; actor: Actor };

/** «Подключить»: a real login to IMAP and SMTP, then the box is stored (the same address connected again replaces the old one). */
export async function connectMailbox(i: ConnectMailboxInput): Promise<MailboxView> {
  const address = normAddress(i.address);
  const password = normAppPassword(i.password);
  if (!ADDRESS.test(address)) throw new ConnectError(t("mail.err.address"));
  if (!/^[a-z]{16}$/i.test(password)) throw new ConnectError(t("mail.err.passwordShape"));
  if (i.business !== "homestory" && i.business !== "polar") throw new ConnectError(t("mail.err.business"));
  const probe = await probeMailbox({ address, password });
  if (!probe.ok) throw new ConnectError(probe.text, probe.code === "network" ? 502 : 400);
  const old = (await listMailboxRows()).filter((r) => normAddress(metaOf(r).address ?? "") === address);
  const meta: MailboxMeta = { address, business: i.business, lastUid: null, uidValidity: null, backfillUntilUid: null, firstSyncDone: false, lastPollAt: null, lastError: null, received: 0 };
  const saved = await saveCredential({
    provider: MAIL_PROVIDER, business: i.business, authMode: "app_password", label: address.slice(0, 120), status: "active",
    secret: password, meta: meta as unknown as Record<string, unknown>, actor: i.actor,
  });
  await setMailboxHealth(saved.id, "ok");
  // the box was connected before: its reading cursor carries over (no second 30-day import, no duplicate letters anyway)
  const prev = old.map(metaOf).find((m) => m.firstSyncDone);
  if (prev) await patchMailboxMeta(saved.id, { lastUid: prev.lastUid ?? null, uidValidity: prev.uidValidity ?? null, backfillUntilUid: prev.backfillUntilUid ?? null, firstSyncDone: true, received: prev.received ?? 0 });
  for (const o of old) await revokeCredential(o.id, i.actor);
  const [row] = await db().select().from(C()).where(eq(C().id, saved.id));
  return toMailboxView(row);
}

/** «Проверить»: the stored password, a real login to IMAP and SMTP. A refused password marks the box «войдите заново». */
export async function checkMailbox(id: string): Promise<{ ok: boolean; message: string }> {
  const [row] = await db().select().from(C()).where(and(eq(C().id, id), eq(C().provider, MAIL_PROVIDER)));
  if (!row || row.status === "revoked") return { ok: false, message: t("mail.err.notConnected") };
  let auth: MailAuth;
  try { auth = await mailAuthOf(row); } catch { return { ok: false, message: t("mail.err.unreadable") }; }
  const r = await probeMailbox(auth);
  if (r.ok) {
    await setMailboxHealth(id, "ok");
    await patchMailboxMeta(id, { lastError: null });
    return { ok: true, message: t("mail.check.ok", { address: auth.address }) };
  }
  if (r.code === "auth" || r.code === "app_password" || r.code === "imap_off") await setMailboxHealth(id, "broken");
  await patchMailboxMeta(id, { lastError: r.text });
  return { ok: false, message: r.text };
}

/** «Отключить»: the password is erased at once; the row stays for the audit. */
export async function disconnectMailbox(id: string, actor: Actor): Promise<boolean> {
  const [row] = await db().select({ id: C().id, status: C().status }).from(C()).where(and(eq(C().id, id), eq(C().provider, MAIL_PROVIDER)));
  if (!row || row.status === "revoked") return false;
  await revokeCredential(id, actor);
  return true;
}
