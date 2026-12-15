/**
 * The owner's supplier logins (supplier_accounts). The password and the supplier's session are stored only as `encrypt()` with the
 * current kid (src/lib/crypto.ts) and decrypted in memory for one call; `accountView` is what goes to the browser — never the
 * password («сохранён»), never the session. Status: off (не подключён) / ok (подключён) / error (ошибка входа) + last check.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { canReadKid, currentKid, decrypt, encrypt, rewrap } from "@/lib/crypto";
import { SUPPLIERS, type SupplierAccount, type SupplierId, type SupplierStatus } from "@/lib/db/schema/suppliers";
import type { SessionStore } from "./types";
import { SupplierError } from "./http";
import { ZaluziClient } from "./zaluzi";
import { DexteraClient } from "./dextera";

const A = () => schema.supplierAccounts;

/** Fields the owner types per supplier (password is always the secret). */
export const SUPPLIER_FIELDS: Record<SupplierId, readonly ("company" | "login")[]> = { zaluzi: ["login"], dextera: ["login"] };
export const SUPPLIER_NAMES: Record<SupplierId, string> = { zaluzi: "ZALUZI.LV", dextera: "Dextera" };

export type AccountView = {
  supplier: SupplierId; name: string; status: SupplierStatus; fields: Record<string, string>; hasPassword: boolean;
  lastOkAt: string | null; lastCheckAt: string | null; lastError: string | null;
};

export async function accountRow(s: SupplierId): Promise<SupplierAccount | null> {
  const [r] = await db().select().from(A()).where(eq(A().supplier, s));
  return r ?? null;
}

export function toView(s: SupplierId, r: SupplierAccount | null): AccountView {
  return {
    supplier: s, name: SUPPLIER_NAMES[s], status: r?.status ?? "off", fields: { ...(r?.fields ?? {}) }, hasPassword: Boolean(r?.secretCipher),
    lastOkAt: r?.lastOkAt?.toISOString() ?? null, lastCheckAt: r?.lastCheckAt?.toISOString() ?? null, lastError: r?.lastError ?? null,
  };
}

export async function accountViews(): Promise<AccountView[]> {
  const rows = await db().select().from(A());
  return SUPPLIERS.map((s) => toView(s, rows.find((r) => r.supplier === s) ?? null));
}

/**
 * Save what the owner typed. An empty password keeps the stored one (the field is write-only); a changed login / company drops the
 * session. Status goes to «off» until «Проверить вход».
 */
export async function saveAccount(s: SupplierId, input: { company?: string; login?: string; password?: string }, userId: string | null): Promise<AccountView> {
  const fields: Record<string, string> = {};
  for (const k of SUPPLIER_FIELDS[s]) fields[k] = String(input[k] ?? "").trim().slice(0, 200);
  const cur = await accountRow(s);
  const pass = input.password ?? "";
  const changed = !cur || JSON.stringify(cur.fields) !== JSON.stringify(fields) || pass.length > 0;
  const set = {
    fields, updatedBy: userId, updatedAt: new Date(),
    ...(pass ? { secretCipher: encrypt(pass), secretKid: currentKid() } : {}),
    ...(changed ? { tokenCipher: null, tokenKid: null, tokenExp: null, status: "off" as const, lastError: null, errorNotifiedAt: null } : {}),
  };
  if (cur) await db().update(A()).set(set).where(eq(A().id, cur.id));
  else await db().insert(A()).values({ supplier: s, ...set });
  return toView(s, await accountRow(s));
}

/** Forget the login (password and session deleted at once). */
export async function clearAccount(s: SupplierId): Promise<void> {
  await db().update(A()).set({ fields: {}, secretCipher: null, secretKid: null, tokenCipher: null, tokenKid: null, tokenExp: null, status: "off", lastError: null, errorNotifiedAt: null, updatedAt: new Date() }).where(eq(A().supplier, s));
}

/** SessionStore over supplier_accounts (the password decrypted for one login, the session kept encrypted). */
export function dbStore(s: SupplierId): SessionStore {
  return {
    async creds() {
      const r = await accountRow(s);
      if (!r?.secretCipher || !(r.fields.login ?? "").trim()) throw new SupplierError("off", "not connected");
      if (!canReadKid(r.secretKid)) throw new SupplierError("auth", "unreadable");
      return { company: r.fields.company, login: r.fields.login, password: decrypt(r.secretCipher) };
    },
    async loadToken() {
      const r = await accountRow(s);
      if (!r?.tokenCipher || !canReadKid(r.tokenKid)) return null;
      try { return { token: decrypt(r.tokenCipher), exp: r.tokenExp }; } catch { return null; }
    },
    async saveToken(token, exp) {
      await db().update(A()).set(token ? { tokenCipher: encrypt(token), tokenKid: currentKid(), tokenExp: exp } : { tokenCipher: null, tokenKid: null, tokenExp: null }).where(eq(A().supplier, s));
    },
  };
}

const g = globalThis as unknown as { __supplierClients?: Map<string, ZaluziClient | DexteraClient> };
export function zaluzi(): ZaluziClient {
  const m = (g.__supplierClients ??= new Map());
  if (!m.has("zaluzi")) m.set("zaluzi", new ZaluziClient(dbStore("zaluzi")));
  return m.get("zaluzi") as ZaluziClient;
}
export function dextera(): DexteraClient {
  const m = (g.__supplierClients ??= new Map());
  if (!m.has("dextera")) m.set("dextera", new DexteraClient(dbStore("dextera")));
  return m.get("dextera") as DexteraClient;
}
/** Tests / after saving a login: forget the cached clients (their company id). */
export function resetClients() { g.__supplierClients?.clear(); }

/** Record the outcome of a call that needed the login: ok → status ok; auth → error (first failure returns true = tell the owner). */
export async function markResult(s: SupplierId, e: unknown | null): Promise<{ newError: boolean }> {
  const now = new Date();
  if (!e) {
    await db().update(A()).set({ status: "ok", lastOkAt: now, lastCheckAt: now, lastError: null, errorNotifiedAt: null }).where(eq(A().supplier, s));
    return { newError: false };
  }
  if (!(e instanceof SupplierError) || (e.code !== "auth" && e.code !== "session")) {
    await db().update(A()).set({ lastCheckAt: now }).where(eq(A().supplier, s));
    return { newError: false };
  }
  const r = await accountRow(s);
  await db().update(A()).set({ status: "error", lastCheckAt: now, lastError: "login" }).where(eq(A().supplier, s));
  return { newError: !!r && !r.errorNotifiedAt };
}

export async function markNotified(s: SupplierId) {
  await db().update(A()).set({ errorNotifiedAt: new Date() }).where(eq(A().supplier, s));
}

/** «Проверить вход»: a fresh login with the stored password. */
export async function checkLogin(s: SupplierId): Promise<AccountView> {
  resetClients();
  let err: unknown = null;
  try {
    if (s === "zaluzi") { const c = zaluzi(); await c.login(); await c.company(); } else await dextera().login();
  } catch (e) { err = e; }
  if (err instanceof SupplierError && err.code === "off") return toView(s, await accountRow(s));
  if (err && !(err instanceof SupplierError && (err.code === "auth" || err.code === "session"))) {
    // keep the reason (owner only, no secrets: our own messages, HTTP status, the network error code) — «сайт не ответил» alone hides bugs
    const e = err as { code?: string; message?: string; status?: number; cause?: { code?: string; message?: string } };
    const why = [e instanceof SupplierError ? e.code : (e as Error)?.name, e.status ? `HTTP ${e.status}` : "", e.message ?? "", e.cause?.code ?? e.cause?.message ?? ""].filter(Boolean).join(" · ").slice(0, 280);
    await db().update(A()).set({ lastCheckAt: new Date(), lastError: `network|${why}` }).where(eq(A().supplier, s));
  } else await markResult(s, err);
  return toView(s, await accountRow(s));
}

/** Part of `crypto.rewrap`: password and session to the current kid. */
export async function rewrapSupplierAccounts(): Promise<number> {
  let n = 0;
  const cur = currentKid();
  for (const r of await db().select().from(A())) {
    const set: Partial<SupplierAccount> = {};
    try { if (r.secretCipher && r.secretKid !== cur && canReadKid(r.secretKid)) { const w = rewrap(r.secretCipher); if (w.changed) { set.secretCipher = w.cipher; set.secretKid = w.kid; } } } catch { /* unreadable: left */ }
    try { if (r.tokenCipher && r.tokenKid !== cur && canReadKid(r.tokenKid)) { const w = rewrap(r.tokenCipher); if (w.changed) { set.tokenCipher = w.cipher; set.tokenKid = w.kid; } } } catch { /* unreadable: left */ }
    if (Object.keys(set).length) { await db().update(A()).set(set).where(eq(A().id, r.id)); n++; }
  }
  return n;
}
