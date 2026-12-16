/**
 * VAPID keys of the panel (0058): generated once on the server, stored encrypted in `settings` under `push.vapid` (no env needed).
 * The public key goes to browsers (`applicationServerKey`); the private one never leaves the server.
 */
import { generateKeyPairSync, createPrivateKey, type KeyObject } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "../db";
import { decrypt, encrypt } from "../crypto";

const KEY = "push.vapid";
export type Vapid = { publicKey: string; privateKey: KeyObject; publicB64: string };

const b64u = (b: Buffer) => b.toString("base64url");
let cached: Vapid | null = null;
export function clearVapidCache() { cached = null; }

function build(pubB64: string, d: string): Vapid {
  const pub = Buffer.from(pubB64, "base64url");
  const privateKey = createPrivateKey({ key: { kty: "EC", crv: "P-256", x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)), d }, format: "jwk" });
  return { publicKey: pubB64, publicB64: pubB64, privateKey };
}

/** Read the keys, or make them on first use (two parallel first calls end with the same pair: the insert is `on conflict do nothing`). */
export async function vapid(): Promise<Vapid> {
  if (cached) return cached;
  const read = async () => {
    const rows = (await db().execute(sql`select value from settings where key = ${KEY} and coalesce(business, '') = '' limit 1`)) as unknown as { value: unknown }[];
    return rows.length && typeof rows[0].value === "string" ? rows[0].value : null;
  };
  let stored = await read();
  if (!stored) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const jwk = privateKey.export({ format: "jwk" }) as { d: string };
    const pubJwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    const pub = Buffer.concat([Buffer.from([4]), Buffer.from(pubJwk.x, "base64url"), Buffer.from(pubJwk.y, "base64url")]);
    const blob = encrypt(JSON.stringify({ pub: b64u(pub), d: jwk.d }));
    await db().execute(sql`insert into settings (key, business, value, updated_at) values (${KEY}, null, ${JSON.stringify(blob)}::jsonb, now()) on conflict do nothing`);
    stored = await read();
  }
  const { pub, d } = JSON.parse(decrypt(stored!)) as { pub: string; d: string };
  cached = build(pub, d);
  return cached;
}
