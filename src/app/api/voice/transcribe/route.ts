import { z } from "zod";
import { HttpError, requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { assertBiz } from "@/lib/auth/biz-guard";
import { transcribe } from "@/lib/stt";
import { integrationStatus } from "@/lib/env";
import { warmStt } from "@/lib/stt-config";
import { cloudAudioAllowedFor } from "@/lib/polar-audio";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
const Biz = z.enum(["polar", "homestory"]);
/** No business named (a general field): the person's own first business. */
const pick = (s: { businesses: readonly string[] }, v: unknown): "polar" | "homestory" => {
  const b = Biz.safeParse(v);
  return b.success ? b.data : s.businesses.includes("homestory") || !s.businesses.length ? "homestory" : "polar";
};
const VOICE_MAX_BYTES = 10_000_000;

/** `?business=` → can this person dictate here right now (speech recognition connected, Polar cloud audio allowed). The mic button hides itself on `false`. */
export const GET = route(async (req: Request) => {
  const s = await requireSession("staff");
  const business = pick(s, new URL(req.url).searchParams.get("business"));
  await warmStt();
  const mine = cloudAudioAllowedFor(business) && (s.role === "owner" || s.businesses.includes(business));
  /** `enabled`: upload mode (server speech recognition). `browser`: the browser's own dictation (its audio goes to the browser vendor's cloud → same Polar switch; no server key needed). */
  return json({ enabled: integrationStatus().stt && mine, browser: mine });
});

/**
 * Voice → text for any field of the panel (owner 16.12). multipart: `file` (webm / mp4 / ogg ≤ 10 MB), `business`. Staff and above,
 * only for the person's own business. Text is returned, never saved or sent anywhere. Counts in the hourly voice limit (stt.ts).
 */
export const POST = route(async (req: Request) => {
  const s = await requireSession("staff");
  const form = await req.formData();
  const raw = form.get("business");
  if (raw && !Biz.safeParse(raw).success) throw new HttpError(400, t("voice.err.noFile"));
  const business = pick(s, raw);
  assertBiz(s, business);
  await warmStt();
  if (!integrationStatus().stt) throw new HttpError(409, t("voice.err.notConfigured"));
  if (!cloudAudioAllowedFor(business)) throw new HttpError(409, t("voice.err.polarOff"));
  const f = form.get("file");
  if (!(f instanceof File) || f.size === 0) throw new HttpError(400, t("voice.err.noFile"));
  if (f.size > VOICE_MAX_BYTES) throw new HttpError(413, t("voice.err.tooBig"));
  let text: string | null;
  try {
    text = await transcribe(Buffer.from(await f.arrayBuffer()), f.name || "voice.webm", f.type || "audio/webm", { business, userId: s.userId });
  } catch (e) {
    if (/^Лимит голосовых/.test((e as Error).message ?? "")) throw new HttpError(429, t("voice.err.limit"));
    throw e;
  }
  if (!text) throw new HttpError(422, t("voice.err.empty"));
  return json({ text });
});
