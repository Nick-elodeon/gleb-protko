/**
 * `crypto.rewrap` (M0-2, MARKETING-PLAN §5.1): re-encrypt every stored secret with the CURRENT kid of the keyring, so an old
 * key can later be removed from ENCRYPTION_KEYS. Safe to run any time (daily from the worker): rows already on the current
 * kid are skipped, unreadable rows are left untouched (counted), a row is updated only after all its columns re-encrypted.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { canReadKid, currentKid, decrypt, encrypt, kidOf } from "@/lib/crypto";
import { rewrapCredentials } from "./credentials";

export type RewrapReport = { current: string; updated: Record<string, number>; unreadable: number };

/** Re-encrypt a group of columns that share one kid. Null when nothing to do; throws when a value cannot be read. */
function rewrapRow(values: (string | null)[], kid: string | null): (string | null)[] | null {
  const cur = currentKid();
  const live = values.filter((v): v is string => Boolean(v));
  if (!live.length) return null;
  if (kid === cur && live.every((v) => kidOf(v) === cur)) return null;
  if (!canReadKid(kid)) throw new Error("kid");
  return values.map((v) => (v ? encrypt(decrypt(v)) : v));
}

export async function rewrapAll(): Promise<RewrapReport> {
  const updated: Record<string, number> = {};
  let unreadable = 0;
  const bump = (k: string) => { updated[k] = (updated[k] ?? 0) + 1; };
  const cur = currentKid();

  const sc = schema.socialConnections;
  for (const r of await db().select({ id: sc.id, c: sc.tokenCipher, k: sc.tokenKid }).from(sc)) {
    try {
      const w = rewrapRow([r.c], r.k);
      if (w) { await db().update(sc).set({ tokenCipher: w[0], tokenKid: cur }).where(eq(sc.id, r.id)); bump("social_connections"); }
    } catch { unreadable++; }
  }

  const ac = schema.aiConfig;
  for (const r of await db().select().from(ac)) {
    try {
      const w = rewrapRow([r.keyCipher], r.keyKid);
      if (w) { await db().update(ac).set({ keyCipher: w[0], keyKid: cur }).where(eq(ac.id, r.id)); bump("ai_config"); }
    } catch { unreadable++; }
    try {
      const w = rewrapRow([r.geminiKeyCipher], r.geminiKeyKid);
      if (w) { await db().update(ac).set({ geminiKeyCipher: w[0], geminiKeyKid: cur }).where(eq(ac.id, r.id)); bump("ai_config"); }
    } catch { unreadable++; }
  }

  const ut = schema.userTotp;
  for (const r of await db().select({ id: ut.userId, s: ut.secretCipher, p: ut.pendingCipher, k: ut.kid }).from(ut)) {
    try {
      const w = rewrapRow([r.s, r.p], r.k);
      if (w) { await db().update(ut).set({ secretCipher: w[0], pendingCipher: w[1], kid: cur }).where(eq(ut.userId, r.id)); bump("user_totp"); }
    } catch { unreadable++; }
  }

  const wv = schema.waivers;
  for (const r of await db().select({ id: wv.id, f: wv.flaggedItems, n: wv.reviewNoteEnc, k: wv.kid }).from(wv)) {
    try {
      const w = rewrapRow([r.f, r.n], r.k);
      if (w) { await db().update(wv).set({ flaggedItems: w[0], reviewNoteEnc: w[1], kid: cur }).where(eq(wv.id, r.id)); bump("waivers"); }
    } catch { unreadable++; }
  }

  // ig_account has no kid column: the embedded kid (or the legacy format) tells.
  const ig = schema.igAccount;
  for (const r of await db().select({ id: ig.id, c: ig.accessTokenEnc }).from(ig)) {
    try {
      if (kidOf(r.c) === cur) continue;
      await db().update(ig).set({ accessTokenEnc: encrypt(decrypt(r.c)) }).where(eq(ig.id, r.id));
      bump("ig_account");
    } catch { unreadable++; }
  }

  const n = await rewrapCredentials();
  if (n) updated.integration_credentials = n;
  const sa = await (await import("@/lib/suppliers/accounts")).rewrapSupplierAccounts();
  if (sa) updated.supplier_accounts = sa;
  return { current: cur, updated, unreadable };
}
