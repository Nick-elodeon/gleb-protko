import { and, eq, gt, sql } from "drizzle-orm";
import { env } from "./env";
import { db, schema } from "./db";
import { cloudAudioAllowedFor } from "./polar-audio";

/**
 * Speech-to-text for voice notes and raw video audio.
 * Providers: OpenAI audio transcriptions or ElevenLabs Scribe. Returns null
 * when STT is not configured so callers can degrade gracefully.
 *
 * S10 (03-spec §8): every recognition is a row in `ai_runs` (agent `stt`, audio), so it counts in the hourly voice limit and in the
 * spend by feature; the recording itself and the text are not stored there. The audio goes to an outside service — screens and the bot
 * say so (`voice.label`).
 */
export type SttMeta = { userId?: string | null; seconds?: number | null; business?: "polar" | "homestory" | null };

/** Recognitions per hour (the same limit as voice notes of the gateway: `ai_config.maxVoicePerHour`). */
async function voiceLimit(): Promise<number> {
  try { return (await (await import("./ai/config")).getAiConfig()).maxVoicePerHour ?? 20; } catch { return 20; }
}

async function record(provider: string, status: "succeeded" | "failed", t0: number, meta: SttMeta, error?: string) {
  try {
    await db().insert(schema.aiRuns).values({
      agentKey: "stt", mode: "ai", status, modality: "audio", feature: "voice", model: provider, business: meta.business ?? null,
      units: { audioSeconds: Math.round(meta.seconds ?? 0) }, latencyMs: Date.now() - t0, createdBy: meta.userId ?? null, finishedAt: new Date(),
      error: error?.slice(0, 300) ?? null, input: null, dataClassesSent: [],
    });
  } catch (e) { console.error("[stt] record", (e as Error).message); }
}

export async function transcribe(audio: Buffer, filename = "audio.ogg", mime = "audio/ogg", meta: SttMeta = {}): Promise<string | null> {
  const e = env();
  if (e.STT_PROVIDER === "none") return null;
  if (e.STT_PROVIDER === "openai" ? !e.OPENAI_API_KEY : !e.ELEVENLABS_API_KEY) return null;
  // owner (07.12): a Polar voice reaches OpenAI / ElevenLabs only with MONTAGE_CLOUD_ASR_POLAR=1 — same rule as Gemini; null = «not recognised»
  if (!cloudAudioAllowedFor(meta.business)) return null;
  // The hourly limit protects against voice notes of people; the audio of uploaded videos (worker) is only recorded.
  if (meta.userId) {
    const A = schema.aiRuns;
    const [{ n } = { n: 0 }] = await db().select({ n: sql<number>`count(*)::int` }).from(A)
      .where(and(eq(A.mode, "ai"), eq(A.modality, "audio"), gt(A.createdAt, new Date(Date.now() - 3_600_000))));
    if (n >= (await voiceLimit())) throw new Error("Лимит голосовых расшифровок в час исчерпан: введите текст вручную.");
  }
  const t0 = Date.now();
  const provider = e.STT_PROVIDER === "openai" ? "openai" : "elevenlabs";
  try {
    const text = await callProvider(audio, filename, mime);
    await record(provider, "succeeded", t0, meta);
    return text;
  } catch (err) {
    await record(provider, "failed", t0, meta, (err as Error).message);
    throw err;
  }
}

async function callProvider(audio: Buffer, filename: string, mime: string): Promise<string | null> {
  const e = env();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(audio)], { type: mime }), filename);

  if (e.STT_PROVIDER === "openai") {
    if (!e.OPENAI_API_KEY) return null;
    form.append("model", e.OPENAI_STT_MODEL);
    const r = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST", headers: { Authorization: `Bearer ${e.OPENAI_API_KEY}` }, body: form,
    });
    if (!r.ok) throw new Error(`STT OpenAI ${r.status}: ${await r.text()}`);
    return ((await r.json()) as { text: string }).text.trim();
  }

  if (!e.ELEVENLABS_API_KEY) return null;
  form.append("model_id", e.ELEVENLABS_STT_MODEL);
  const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
    method: "POST", headers: { "xi-api-key": e.ELEVENLABS_API_KEY }, body: form,
  });
  if (!r.ok) throw new Error(`STT ElevenLabs ${r.status}: ${await r.text()}`);
  return ((await r.json()) as { text: string }).text.trim();
}
