/**
 * Speech recognition settings (owner, «Автопилот → ИИ и бюджет → Распознавание речи»): provider (ElevenLabs by default / OpenAI) and the key.
 * The key lives in `integration_credentials` (provider `stt`, encrypted by crypto.ts, hint = last 4 characters) and never leaves the server;
 * `meta.sttProvider` says which service it belongs to. The stored key wins, the server env (STT_PROVIDER + *_API_KEY) is the fallback.
 * Read through a 30 s cache so a change works without a restart.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { decrypt, canReadKid } from "@/lib/crypto";
import { saveCredential, revokeCredential, hintOf } from "@/lib/integrations/credentials";
import { mutate, withTx, type Actor } from "@/lib/mutate";
import { sttCacheFresh, sttCached, setSttCache, type SttProvider } from "./stt-cache";

export type { SttProvider };
export const STT_PROVIDERS: SttProvider[] = ["elevenlabs", "openai"];
export type SttConfig = { provider: SttProvider; key: string; source: "settings" | "env" };

const C = () => schema.integrationCredentials;
const activeRows = () => db().select().from(C()).where(and(eq(C().provider, "stt"), eq(C().status, "active")));

async function readStored(): Promise<{ provider: SttProvider; key: string } | null> {
  try {
    const [row] = await activeRows();
    if (!row?.secretCipher || !canReadKid(row.secretKid)) return null;
    const p = (row.meta as { sttProvider?: string }).sttProvider;
    if (p !== "elevenlabs" && p !== "openai") return null;
    return { provider: p, key: decrypt(row.secretCipher) };
  } catch (e) { console.error("[stt] stored key unreadable:", (e as Error).message); return null; }
}

/** Refreshes the cache when older than the TTL (no-op otherwise). Call before the synchronous `integrationStatus()`. */
export async function warmStt(): Promise<void> {
  if (sttCacheFresh()) return;
  setSttCache(await readStored());
}

/** The provider and key to use now: saved in the panel first, then the server env. null = not configured. */
export async function getSttConfig(): Promise<SttConfig | null> {
  await warmStt();
  const s = sttCached();
  if (s) return { ...s, source: "settings" };
  const e = env();
  if (e.STT_PROVIDER === "openai" && e.OPENAI_API_KEY) return { provider: "openai", key: e.OPENAI_API_KEY, source: "env" };
  if (e.STT_PROVIDER === "elevenlabs" && e.ELEVENLABS_API_KEY) return { provider: "elevenlabs", key: e.ELEVENLABS_API_KEY, source: "env" };
  return null;
}

export type SttStatus = { connected: boolean; source: "settings" | "env" | null; provider: SttProvider | null; hint: string | null; unreadable: boolean; setAt: string | null; health: string; checkedAt: string | null };

/** For the card: never the key, only the last 4 characters. */
export async function sttStatus(): Promise<SttStatus> {
  const [row] = await activeRows();
  if (row) {
    const p = (row.meta as { sttProvider?: SttProvider }).sttProvider ?? null;
    const unreadable = Boolean(row.secretCipher) && !canReadKid(row.secretKid);
    return { connected: !unreadable && !!p, source: "settings", provider: p, hint: row.secretHint, unreadable, setAt: row.updatedAt.toISOString(), health: row.health, checkedAt: row.healthCheckedAt?.toISOString() ?? null };
  }
  const e = env();
  const envP = e.STT_PROVIDER === "none" ? null : e.STT_PROVIDER;
  const envKey = envP === "openai" ? e.OPENAI_API_KEY : envP === "elevenlabs" ? e.ELEVENLABS_API_KEY : undefined;
  return { connected: !!envKey, source: envKey ? "env" : null, provider: envKey ? envP : null, hint: envKey ? envKey.slice(-4) : null, unreadable: false, setAt: null, health: "unknown", checkedAt: null };
}

/** Save (replace) the key. Only the caller that checked the owner and the step-up may call it. */
export async function setSttKey(provider: SttProvider, raw: string, actor: Actor): Promise<{ hint: string }> {
  if (!STT_PROVIDERS.includes(provider)) throw new Error("Неизвестный сервис распознавания.");
  const key = raw.trim();
  if (key.length < 12 || /\s/.test(key)) throw new Error("Ключ выглядит неверно: скопируйте его целиком, без пробелов.");
  for (const r of await activeRows()) await revokeCredential(r.id, actor);
  const view = await saveCredential({ provider: "stt", authMode: "api_key", secret: key, meta: { sttProvider: provider }, status: "active", label: provider, actor });
  setSttCache(undefined);
  return { hint: view.secretHint ?? hintOf(key) };
}

export async function clearSttKey(actor: Actor): Promise<void> {
  for (const r of await activeRows()) await revokeCredential(r.id, actor);
  setSttCache(undefined);
}

async function markHealth(ok: boolean) {
  const [row] = await activeRows();
  if (!row) return;
  await withTx(async (tx) => {
    await tx.update(C()).set({ health: ok ? "ok" : "broken", healthCheckedAt: new Date() }).where(eq(C().id, row.id));
  });
}

/** One second of 16 kHz mono silence as a WAV (≈32 KB): enough for a real, nearly free recognition call. */
export function silentWav(seconds = 1): Buffer {
  const rate = 16_000, n = rate * seconds, data = n * 2;
  const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0); b.writeUInt32LE(36 + data, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(data, 40);
  return b;
}

export type SttCheck = { ok: true; message: string } | { ok: false; error: string };

/** «Проверить»: a real tiny recognition (1 s of silence) with the key in use. The text may be empty — only «the service accepted it» matters. */
export async function checkStt(): Promise<SttCheck> {
  const cfg = await getSttConfig();
  if (!cfg) return { ok: false, error: "Ключ не задан: сохраните ключ и проверьте снова." };
  const name = cfg.provider === "openai" ? "OpenAI" : "ElevenLabs";
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(silentWav())], { type: "audio/wav" }), "check.wav");
  try {
    let r: Response;
    if (cfg.provider === "openai") {
      form.append("model", env().OPENAI_STT_MODEL);
      r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${cfg.key}` }, body: form, signal: AbortSignal.timeout(20_000) });
    } else {
      form.append("model_id", env().ELEVENLABS_STT_MODEL);
      r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": cfg.key }, body: form, signal: AbortSignal.timeout(20_000) });
    }
    if (r.ok) { if (cfg.source === "settings") await markHealth(true); return { ok: true, message: `${name}: распознавание работает.` }; }
    if (cfg.source === "settings" && (r.status === 401 || r.status === 403)) await markHealth(false);
    const why = r.status === 401 || r.status === 403 ? "ключ не принят — проверьте, что скопировали его целиком и что у ключа есть доступ к распознаванию речи"
      : r.status === 402 || r.status === 429 ? "на аккаунте закончились кредиты или превышен лимит запросов"
      : r.status >= 500 ? "сервис сейчас не отвечает, попробуйте позже" : `сервис ответил ошибкой ${r.status}`;
    return { ok: false, error: `${name}: ${why}.` };
  } catch (e) {
    return { ok: false, error: `${name}: не удалось связаться с сервисом${(e as Error).name === "TimeoutError" ? " (долго нет ответа)" : ""}.` };
  }
}
