/**
 * Secrets of marketing integrations (M0-2, MARKETING-PLAN §5.1 / §6.1): `integration_credentials`.
 *
 * - the secret is stored only as `encrypt()` with the current kid of the keyring (`secret_kid`); it is decrypted in memory for
 *   one call (`readSecret`) and never returned to the browser (`toView` gives the last 4 characters as a hint);
 * - `meta` holds non-secret facts only (checked: a value that looks like a token is refused);
 * - `revokeCredential` deletes the ciphertext at once (status `revoked`); every change is audited (`mutate`).
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { Business } from "@/lib/db/schema";
import type { IntegrationAuthMode, IntegrationCredential, IntegrationProvider, IntegrationStatus } from "@/lib/db/schema/mkt";
import { canReadKid, currentKid, decrypt, encrypt } from "@/lib/crypto";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { redact } from "./redact";

const C = () => schema.integrationCredentials;

export class CredentialUnreadable extends Error {
  constructor(message = "Секрет подключения нельзя прочитать (ключ шифрования сменился): подключите заново.") {
    super(message);
    this.name = "CredentialUnreadable";
  }
}

export type CredentialView = Omit<IntegrationCredential, "secretCipher" | "secretKid"> & { hasSecret: boolean; unreadable: boolean };

/** What may go to the browser: no ciphertext, no kid, the hint only. */
export function toView(row: IntegrationCredential): CredentialView {
  const { secretCipher, secretKid, ...rest } = row;
  return { ...rest, hasSecret: Boolean(secretCipher), unreadable: Boolean(secretCipher) && !canReadKid(secretKid) };
}

/** Last 4 characters for the UI («…a1b2»); nothing for short secrets. */
export const hintOf = (secret: string) => (secret.length >= 12 ? `…${secret.slice(-4)}` : "…");

/** `meta` must not carry a secret: anything the redactor would mask is refused. */
function assertNoSecret(meta: Record<string, unknown>) {
  const text = JSON.stringify(meta);
  if (redact(text) !== text) throw new Error("В meta подключения не должно быть секретов (токенов, ключей).");
}

export type SaveCredentialInput = {
  provider: IntegrationProvider; business?: Business | null; label?: string; authMode: IntegrationAuthMode;
  secret: string; scopes?: string[]; meta?: Record<string, unknown>; status?: IntegrationStatus; expiresAt?: Date | null;
  approvalId?: string | null; actor: Actor;
};

export async function saveCredential(i: SaveCredentialInput): Promise<CredentialView> {
  if (!i.secret || i.secret.length < 8) throw new Error("Пустой или слишком короткий секрет.");
  const meta = i.meta ?? {};
  assertNoSecret(meta);
  return withTx(async (tx) => {
    const [row] = await tx.insert(C()).values({
      provider: i.provider, business: i.business ?? null, label: i.label ?? "", authMode: i.authMode,
      secretCipher: encrypt(i.secret), secretKid: currentKid(), secretHint: hintOf(i.secret), scopes: i.scopes ?? [], meta,
      status: i.status ?? "pending", expiresAt: i.expiresAt ?? null, connectedBy: i.actor.kind === "user" ? i.actor.id ?? null : null,
      approvalId: i.approvalId ?? null,
    }).returning();
    await mutate(tx, {
      entityType: "integration_credential", entityId: row.id, action: "create", actor: i.actor,
      changes: { provider: [null, row.provider], business: [null, row.business], status: [null, row.status], secret_hint: [null, row.secretHint] },
    });
    return toView(row);
  });
}

/** The secret, decrypted for one use. Throws `CredentialUnreadable` (and marks the row broken) when no key reads it. */
export async function readSecret(id: string): Promise<string> {
  const [row] = await db().select().from(C()).where(eq(C().id, id));
  if (!row || row.status === "revoked" || !row.secretCipher) throw new CredentialUnreadable("Подключение отключено или без секрета.");
  try {
    if (!canReadKid(row.secretKid)) throw new Error("kid");
    return decrypt(row.secretCipher);
  } catch {
    await db().update(C()).set({ status: "broken", health: "broken", updatedAt: new Date() }).where(eq(C().id, id));
    throw new CredentialUnreadable();
  }
}

/** Active credential of a provider (and business, if given). */
export async function activeCredential(provider: IntegrationProvider, business?: Business | null): Promise<IntegrationCredential | null> {
  const rows = await db().select().from(C()).where(and(eq(C().provider, provider), eq(C().status, "active")));
  return rows.find((r) => business === undefined || r.business === business) ?? null;
}

/** Disconnect: the ciphertext is deleted immediately; the row stays for the audit. */
export async function revokeCredential(id: string, actor: Actor): Promise<void> {
  await withTx(async (tx) => {
    const [before] = await tx.select().from(C()).where(eq(C().id, id)).for("update");
    if (!before || before.status === "revoked") return;
    await tx.update(C()).set({ status: "revoked", secretCipher: null, secretKid: null, health: "unknown", revokedAt: new Date(), updatedAt: new Date() }).where(eq(C().id, id));
    await mutate(tx, { entityType: "integration_credential", entityId: id, action: "status", actor, changes: { status: [before.status, "revoked"] } });
  });
}

/** Re-encrypt every credential to the current kid (part of the `crypto.rewrap` job). */
export async function rewrapCredentials(): Promise<number> {
  const { rewrap } = await import("@/lib/crypto");
  const rows = await db().select({ id: C().id, cipher: C().secretCipher, kid: C().secretKid }).from(C());
  let n = 0;
  for (const r of rows) {
    if (!r.cipher || r.kid === currentKid() || !canReadKid(r.kid)) continue;
    try {
      const w = rewrap(r.cipher);
      if (!w.changed) continue;
      await db().update(C()).set({ secretCipher: w.cipher, secretKid: w.kid, updatedAt: new Date() }).where(eq(C().id, r.id));
      n++;
    } catch { /* unreadable: left as is, readSecret marks it broken */ }
  }
  return n;
}
