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
  // owner (07.12): a Polar voice reaches OpenAI / ElevenLabs unless MONTAGE_CLOUD_ASR_POLAR=0 (owner 12.12: on by default) — same rule as Gemini; null = «not recognised»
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

export type TimedWord = { text: string; start: number; end: number };
/** Which cloud speech model with WORD timestamps this server has a key for (ElevenLabs Scribe first: strongest on Latvian). */
export function timedSttProvider(): "elevenlabs" | "openai" | null {
  const e = env();
  if (e.ELEVENLABS_API_KEY) return "elevenlabs";
  if (e.OPENAI_API_KEY) return "openai";
  return null;
}

/**
 * Word-timed cloud recognition for the montage captions (08.12: the browser's Whisper was garbled on Latvian). ElevenLabs Scribe
 * (`timestamps_granularity=word`) or OpenAI whisper-1 (`verbose_json`, word granularity) — by the key the server has. The cloud gate
 * applies (Polar unless MONTAGE_CLOUD_ASR_POLAR=0 (owner 12.12: on by default)); every call is an `ai_runs` row. null = no provider / not allowed.
 */
export async function transcribeTimedWords(wav: Buffer, language: "lv" | "ru" | "en", meta: SttMeta = {}): Promise<{ words: TimedWord[]; provider: string } | null> {
  const provider = timedSttProvider();
  if (!provider || !cloudAudioAllowedFor(meta.business)) return null;
  const e = env();
  const t0 = Date.now();
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "speech.wav");
  try {
    let words: TimedWord[];
    if (provider === "elevenlabs") {
      form.append("model_id", e.ELEVENLABS_STT_MODEL);
      form.append("language_code", language);
      form.append("timestamps_granularity", "word");
      form.append("tag_audio_events", "false");
      const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", { method: "POST", headers: { "xi-api-key": e.ELEVENLABS_API_KEY ?? "" }, body: form });
      if (!r.ok) throw new Error(`STT ElevenLabs ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const j = (await r.json()) as { words?: Array<{ text: string; start: number; end: number; type?: string }> };
      words = (j.words ?? []).filter((w) => (w.type ?? "word") === "word" && w.text.trim()).map((w) => ({ text: w.text.trim(), start: w.start, end: w.end }));
    } else {
      form.append("model", "whisper-1");
      form.append("language", language);
      form.append("response_format", "verbose_json");
      form.append("timestamp_granularities[]", "word");
      const r = await fetch("https://api.openai.com/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${e.OPENAI_API_KEY}` }, body: form });
      if (!r.ok) throw new Error(`STT OpenAI ${r.status}: ${(await r.text()).slice(0, 200)}`);
      const j = (await r.json()) as { words?: Array<{ word: string; start: number; end: number }> };
      words = (j.words ?? []).filter((w) => w.word.trim()).map((w) => ({ text: w.word.trim(), start: w.start, end: w.end }));
    }
    await record(provider, "succeeded", t0, meta);
    return { words, provider: provider === "elevenlabs" ? `elevenlabs:${e.ELEVENLABS_STT_MODEL}` : "openai:whisper-1" };
  } catch (err) {
    await record(provider, "failed", t0, meta, (err as Error).message);
    throw err;
  }
}
