/**
 * One-off (Railway → AWS): re-saves the Anthropic and Gemini keys of the OLD Railway panel into this panel.
 * On Railway AUTH_SECRET was not set, so scripts/cloud-start.sh derived it as sha256(DATABASE_URL of the app service);
 * the old ciphers in database «railway_old» are opened with that key and saved again with setApiKey/setGeminiKey
 * (encrypted with THIS server's key). Keys are never printed. Input: env OLD_APP_DATABASE_URL (typed hidden by the owner).
 *   docker compose exec -e OLD_APP_DATABASE_URL worker npx tsx --tsconfig tsconfig.worker.json scripts/recover-ai-keys.ts
 */
import { createDecipheriv, createHash } from "node:crypto";
import postgres from "postgres";
import { env } from "@/lib/env";
import { setApiKey, setGeminiKey } from "@/lib/ai/config";

function open(key: Buffer, b64: string): string {
  const buf = Buffer.from(b64, "base64");
  const d = createDecipheriv("aes-256-gcm", key, buf.subarray(0, 12));
  d.setAuthTag(buf.subarray(12, 28));
  return Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString("utf8");
}

async function main() {
  const url = (process.env.OLD_APP_DATABASE_URL ?? "").trim();
  if (!url) throw new Error("OLD_APP_DATABASE_URL пуст");
  const raw = createHash("sha256").update(url).digest("hex"); // = printf %s "$DATABASE_URL" | sha256sum | cut -c1-64
  const kid = `k1:${createHash("sha256").update(`kid:${raw}`).digest("hex").slice(0, 8)}`;
  const key = createHash("sha256").update(raw).digest();
  const u = new URL(env().DATABASE_URL); u.pathname = "/railway_old";
  const sql = postgres(u.toString(), { max: 1 });
  const [row] = await sql`select key_cipher, key_kid, gemini_key_cipher, gemini_key_kid from ai_config limit 1`;
  await sql.end();
  if (!row) throw new Error("В старой базе нет настроек ИИ");
  if (row.key_kid && row.key_kid !== kid) throw new Error(`Адрес не тот: отпечаток ${kid}, а у старых ключей ${row.key_kid}. Нужен DATABASE_URL сервиса gleb-protko на Railway.`);
  const actor = { kind: "system" as const, id: null };
  if (row.key_cipher) { const r = await setApiKey(open(key, row.key_cipher), actor); console.log(`Anthropic перенесён: …${r.hint}`); }
  if (row.gemini_key_cipher) { const r = await setGeminiKey(open(key, row.gemini_key_cipher), actor); console.log(`Gemini перенесён: …${r.hint}`); }
  console.log("KEYS_DONE");
  process.exit(0);
}
main().catch((e) => { console.error(String(e instanceof Error ? e.message : e)); process.exit(1); });
