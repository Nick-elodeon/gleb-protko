import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { env } from "./env";

/**
 * Encryption of secrets at rest (AES-256-GCM) with a keyring (M0-2, MARKETING-PLAN §5.1 / §6.1).
 *
 * Keys:
 * - legacy key = sha256(ENCRYPTION_KEY ?? AUTH_SECRET); its kid is the fingerprint `k1:<8 hex>` that every existing row
 *   stores (`*_kid` columns). Ciphertext format of the legacy key is unchanged: base64(iv | tag | ciphertext).
 * - `ENCRYPTION_KEYS="k2:<base64 32 bytes>,k3:<base64>"` + `ENCRYPTION_KEY_CURRENT=k3`: named keys. Ciphertext of a named
 *   key carries its kid: `<kid>$<base64(iv | tag | ciphertext)>` (base64 never contains `$`).
 *
 * The CURRENT key writes; EVERY known key reads (the legacy key stays readable after a named key becomes current), so
 * changing the current kid never breaks reading. `rewrap()` re-encrypts a value with the current key (background job
 * `crypto.rewrap`, src/lib/integrations/rewrap.ts). Without ENCRYPTION_KEYS everything behaves exactly as before.
 */

export type Keyring = { current: string; keys: Map<string, Buffer>; legacyKid: string };

const KID_RE = /^[A-Za-z0-9_-]{1,32}$/;

function legacyRaw(): string {
  const e = env();
  return e.ENCRYPTION_KEY ?? e.AUTH_SECRET;
}

/** Fingerprint of the legacy key: the kid all rows written before the keyring carry. */
export function legacyKid(): string {
  return `k1:${createHash("sha256").update(`kid:${legacyRaw()}`).digest("hex").slice(0, 8)}`;
}

function parseKeyMaterial(v: string): Buffer {
  const raw = v.trim();
  const b = /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : Buffer.from(raw, "base64");
  // Anything that is not exactly 32 bytes is derived (same as the legacy key), so a passphrase also works.
  return b.length === 32 ? b : createHash("sha256").update(raw).digest();
}

let cache: { sig: string; ring: Keyring } | null = null;

/** Parse the keyring from the environment (cached per env value). Throws on a malformed ENCRYPTION_KEYS. */
export function keyring(): Keyring {
  const e = env();
  const sig = `${legacyRaw()}|${e.ENCRYPTION_KEYS ?? ""}|${e.ENCRYPTION_KEY_CURRENT ?? ""}`;
  if (cache?.sig === sig) return cache.ring;
  const keys = new Map<string, Buffer>();
  const lk = legacyKid();
  keys.set(lk, createHash("sha256").update(legacyRaw()).digest());
  let last: string | null = null;
  for (const part of (e.ENCRYPTION_KEYS ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const i = part.indexOf(":");
    const id = i > 0 ? part.slice(0, i) : "";
    if (!KID_RE.test(id) || i === part.length - 1) throw new Error("ENCRYPTION_KEYS: формат «k2:<base64>,k3:<base64>» (kid — буквы/цифры).");
    if (keys.has(id)) throw new Error(`ENCRYPTION_KEYS: kid «${id}» повторяется.`);
    keys.set(id, parseKeyMaterial(part.slice(i + 1)));
    last = id;
  }
  const want = e.ENCRYPTION_KEY_CURRENT?.trim() || last || lk;
  if (!keys.has(want)) throw new Error(`ENCRYPTION_KEY_CURRENT=${want}: такого kid нет в ENCRYPTION_KEYS.`);
  const ring = { current: want, keys, legacyKid: lk };
  cache = { sig, ring };
  return ring;
}

/** Kid that new ciphertexts are written with (store it next to the cipher). */
export function currentKid(): string {
  return keyring().current;
}

/** True when a stored kid can be read with the configured keys (null/empty kid = legacy rows without a kid column value). */
export function canReadKid(kid: string | null | undefined): boolean {
  if (!kid) return true;
  return keyring().keys.has(kid);
}

function seal(key: Buffer, plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), enc]).toString("base64");
}

function open(key: Buffer, b64: string): string {
  const buf = Buffer.from(b64, "base64");
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

/** Kid a ciphertext was written with: the embedded one, or the legacy kid for the old format. */
export function kidOf(payload: string): string {
  const i = payload.indexOf("$");
  return i > 0 ? payload.slice(0, i) : keyring().legacyKid;
}

/** AES-256-GCM with the current key. Legacy key → base64(iv | tag | ciphertext); named key → `<kid>$<base64>`. */
export function encrypt(plain: string): string {
  const r = keyring();
  const body = seal(r.keys.get(r.current)!, plain);
  return r.current === r.legacyKid ? body : `${r.current}$${body}`;
}

/** Decrypt with the key the payload names (embedded kid) or, for the old format, the legacy key. Throws when unreadable. */
export function decrypt(payload: string): string {
  const r = keyring();
  const i = payload.indexOf("$");
  if (i > 0) {
    const k = r.keys.get(payload.slice(0, i));
    if (!k) throw new Error("Ключ шифрования с таким kid не настроен (ENCRYPTION_KEYS).");
    return open(k, payload.slice(i + 1));
  }
  return open(r.keys.get(r.legacyKid)!, payload);
}

/** Re-encrypt with the current key. `changed=false` when it is already current (nothing to write). */
export function rewrap(payload: string): { cipher: string; kid: string; changed: boolean } {
  const r = keyring();
  if (kidOf(payload) === r.current) return { cipher: payload, kid: r.current, changed: false };
  return { cipher: encrypt(decrypt(payload)), kid: r.current, changed: true };
}

/**
 * Production must not encrypt with AUTH_SECRET (a session secret rotation would make every token unreadable). Returned as a
 * message; the web/worker start logs it loudly. Not thrown yet: the owner first sets ENCRYPTION_KEYS in Railway (M0-2).
 */
export function encryptionStartProblem(e: { NODE_ENV: string; ENCRYPTION_KEY?: string; ENCRYPTION_KEYS?: string } = env()): string | null {
  if (e.NODE_ENV !== "production" || e.ENCRYPTION_KEY || e.ENCRYPTION_KEYS) return null;
  return "Секреты шифруются ключом из AUTH_SECRET: задайте ENCRYPTION_KEYS=\"k2:<base64 32 байта>\" и ENCRYPTION_KEY_CURRENT=k2 в Railway, "
    + "затем дождитесь ночной задачи crypto.rewrap (старые записи читаются и перешифровываются).";
}

/** One-way hash for personal identifiers (phones, client ids) from Altegio. */
export function hashPersonal(value: string): string {
  return createHash("sha256").update(`${env().AUTH_SECRET}:${value.trim().toLowerCase()}`).digest("hex").slice(0, 32);
}
