import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { listTracks, uploadTrack, MUSIC_LIMITS } from "@/lib/video-editor/music-library";

const Biz = z.enum(["polar", "homestory"]);

/** GET ?business= — the music library of one business (staff of that business). */
export const GET = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const business = Biz.parse(new URL(req.url).searchParams.get("business"));
  return json({ tracks: await listTracks(s, business), maxBytes: MUSIC_LIMITS.maxBytes });
});

/** POST multipart: business, file (MP3 / M4A / WAV / AAC / OGG ≤ 30 MB), name?, tags?, durationSec?, makeDefault?. Right: content.write on the business. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const form = await req.formData();
  const business = Biz.parse(form.get("business"));
  const f = form.get("file");
  if (!(f instanceof File) || f.size === 0) throw new HttpError(400, "Выберите аудиофайл.");
  if (f.size > MUSIC_LIMITS.maxBytes) throw new HttpError(413, "Трек больше 30 МБ.");
  const dur = Number(form.get("durationSec"));
  const track = await uploadTrack(s, {
    business, fileName: f.name, data: Buffer.from(await f.arrayBuffer()), name: typeof form.get("name") === "string" ? String(form.get("name")) : undefined,
    tags: form.get("tags") ?? undefined, durationSec: Number.isFinite(dur) && dur > 0 ? dur : null,
    makeDefault: form.get("makeDefault") === "1" ? true : undefined,
  });
  return json({ track }, 201);
});

