/**
 * Web Push without a dependency: VAPID (RFC 8292, ES256 JWT) and the `aes128gcm` payload encryption (RFC 8188 / RFC 8291) on node:crypto.
 * The network goes through a replaceable fetch so tests never call a push service.
 */
import { createECDH, createCipheriv, hkdfSync, randomBytes, sign } from "node:crypto";
import { env } from "../env";
import { vapid } from "./vapid";

type FetchLike = typeof fetch;
let fetchImpl: FetchLike = (...a) => fetch(...a);
export function setPushFetch(f: FetchLike | null) { fetchImpl = f ?? ((...a) => fetch(...a)); }

export type PushTarget = { endpoint: string; p256dh: string; auth: string };

const b64u = (b: Buffer) => b.toString("base64url");

/** RFC 8291 §3.4: the encrypted body of one push message (single record). */
export function encryptPayload(plain: Buffer, p256dh: string, auth: string, opts: { salt?: Buffer; ecdh?: ReturnType<typeof createECDH> } = {}): Buffer {
  const uaPublic = Buffer.from(p256dh, "base64url");
  const authSecret = Buffer.from(auth, "base64url");
  if (uaPublic.length !== 65 || uaPublic[0] !== 4 || authSecret.length < 8) throw new Error("bad push keys");
  const ecdh = opts.ecdh ?? createECDH("prime256v1");
  if (!opts.ecdh) ecdh.generateKeys();
  const asPublic = ecdh.getPublicKey();
  const secret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]);
  const ikm = Buffer.from(hkdfSync("sha256", secret, authSecret, keyInfo, 32));
  const salt = opts.salt ?? randomBytes(16);
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const cipher = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

/** `Authorization` of a VAPID request to the push service of `endpoint`. */
export async function vapidAuthorization(endpoint: string, now = Date.now()): Promise<string> {
  const v = await vapid();
  const aud = new URL(endpoint).origin;
  const head = b64u(Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(Buffer.from(JSON.stringify({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: env().APP_URL.startsWith("https://") ? env().APP_URL : "mailto:admin@example.com" })));
  const sig = sign("sha256", Buffer.from(`${head}.${claims}`), { key: v.privateKey, dsaEncoding: "ieee-p1363" });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${v.publicB64}`;
}

export type PushResult = { ok: boolean; status: number; gone: boolean };

/** Send one message. `gone` = the subscription is dead (404/410): delete it. */
export async function sendPush(t: PushTarget, payload: unknown, o: { ttl?: number; urgency?: "very-low" | "low" | "normal" | "high" } = {}): Promise<PushResult> {
  const body = encryptPayload(Buffer.from(JSON.stringify(payload)), t.p256dh, t.auth);
  const res = await fetchImpl(t.endpoint, {
    method: "POST",
    headers: {
      Authorization: await vapidAuthorization(t.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream",
      TTL: String(o.ttl ?? 3600), Urgency: o.urgency ?? "normal",
    },
    body: new Uint8Array(body), signal: AbortSignal.timeout(15_000),
  });
  return { ok: res.status >= 200 && res.status < 300, status: res.status, gone: res.status === 404 || res.status === 410 };
}
