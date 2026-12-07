import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject, stylePackFor } from "@/lib/video-editor/service";
import { MontageAsrError, cloudAudioAllowedFor, montageCloudAsrEnabled, transcribePiece } from "@/lib/video-editor/montage-asr";
import { CLOUD_ASR_LANGUAGES, CLOUD_ASR_MAX_WAV_BYTES, readWavHeader } from "@/lib/montage/cloud-asr-shared";

// SA CAP1 (POST .../montage/transcript): one piece of mono 16 kHz WAV (≤ ~100 s) in, plain text out. The audio is held in memory for this
// request only: not written to disk, the database or any log. Polar: only with the person's consent tick or the owner's switch.
export const maxDuration = 90;
type Ctx = { params: Promise<{ id: string }> };
const meta = z.object({
  language: z.enum(CLOUD_ASR_LANGUAGES), draft: z.string().max(4000).optional(), terms: z.string().max(4000).optional(),
  partIndex: z.coerce.number().int().min(0).max(20).optional(), partCount: z.coerce.number().int().min(1).max(21).optional(), consent: z.literal("1").optional(),
});
// SA: a person cannot start more than this many pieces per hour per server process (a 10-minute video is about 8)
const HOURLY_PIECES = 120;
const usage = new Map<string, { windowStart: number; used: number }>();
function allowPiece(key: string, now = Date.now()) {
  const windowStart = Math.floor(now / 3_600_000) * 3_600_000;
  for (const [k, row] of usage) if (row.windowStart < windowStart || usage.size > 10_000) usage.delete(k);
  const row = usage.get(key);
  const used = row?.windowStart === windowStart ? row.used : 0;
  if (used >= HOURLY_PIECES) return false;
  usage.set(key, { windowStart, used: used + 1 });
  return true;
}
const termsFrom = (raw: string | undefined) => { try { const v = JSON.parse(raw ?? "[]"); return Array.isArray(v) ? v.filter((t): t is string => typeof t === "string").slice(0, 60) : []; } catch { return []; } };

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  if (!montageCloudAsrEnabled()) throw new HttpError(404, "NOT_FOUND");
  const form = await req.formData().catch(() => null);
  if (!form) throw new HttpError(400, "INVALID");
  const parsed = meta.safeParse({ language: form.get("language"), draft: form.get("draft") ?? undefined, terms: form.get("terms") ?? undefined, partIndex: form.get("partIndex") ?? undefined, partCount: form.get("partCount") ?? undefined, consent: form.get("consent") ?? undefined });
  if (!parsed.success) throw new HttpError(400, "INVALID");
  const m = parsed.data;
  // owner's rule: Polar client speech goes to the AI only with an explicit tick or the owner's switch; otherwise the browser's text stays
  // owner 06.12–07.12: no consent ticks; a Polar client's voice reaches a cloud model only with the owner's server switch
  // (MONTAGE_CLOUD_ASR_POLAR=1). A `consent=1` from a browser (an old stored tick, a crafted request) no longer opens it.
  if (!cloudAudioAllowedFor(project.business)) throw new HttpError(403, "CONSENT_REQUIRED");
  const audio = form.get("audio");
  if (!audio || typeof audio === "string") throw new HttpError(400, "INVALID_AUDIO");
  if (audio.size > CLOUD_ASR_MAX_WAV_BYTES) throw new HttpError(413, "AUDIO_TOO_LARGE");
  const wav = Buffer.from(await audio.arrayBuffer());
  const info = readWavHeader(wav);
  if (!info || info.seconds < 0.5) throw new HttpError(400, "INVALID_AUDIO");
  if (!allowPiece(`${s.userId}\u0000${project.business}`)) throw new HttpError(429, "RATE_LIMITED");
  const { brand } = await stylePackFor(project.business);
  try {
    const r = await transcribePiece({
      business: project.business, projectId: project.id, userId: s.userId, wav, seconds: Math.ceil(info.seconds), language: m.language, draft: m.draft,
      brand: { name: brand.name, about: brand.about, address: brand.address, keywords: brand.nicheKeywords ?? [], terms: termsFrom(m.terms) },
      ...(m.partCount && m.partCount > 1 ? { part: { index: m.partIndex ?? 0, count: m.partCount } } : {}),
    });
    return json({ text: r.text });
  } catch (e) {
    if (e instanceof MontageAsrError && e.code === "UNAVAILABLE") return json({ error: "TRANSCRIPT_UNAVAILABLE" }, 503);
    return json({ error: e instanceof MontageAsrError ? e.message : "MONTAGE_ASR_TEMPORARY" }, 502);
  }
});
