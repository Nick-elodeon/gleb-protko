import { env } from "./env";

/**
 * Speech-to-text for voice notes and raw video audio.
 * Providers: OpenAI audio transcriptions or ElevenLabs Scribe. Returns null
 * when STT is not configured so callers can degrade gracefully.
 */
export async function transcribe(audio: Buffer, filename = "audio.ogg", mime = "audio/ogg"): Promise<string | null> {
  const e = env();
  if (e.STT_PROVIDER === "none") return null;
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
