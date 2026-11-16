import { requireSession, HttpError } from "@/lib/auth";
import { route, json, uuidParam } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { transcribeProject } from "@/lib/video-editor/ai";

type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 120;

/** multipart: `audio` (WAV, mono, ≤ 60 s), `seconds`, `language`, `consent=1`. The recording is not stored. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const form = await req.formData();
  const f = form.get("audio");
  if (!(f instanceof File)) throw new HttpError(400, "Звук не получен.");
  const lang = String(form.get("language") ?? "");
  const r = await transcribeProject(s, uuidParam((await params).id), {
    audio: Buffer.from(await f.arrayBuffer()), mime: f.type || "audio/wav", seconds: Number(form.get("seconds")),
    language: lang === "lv" || lang === "ru" || lang === "en" ? lang : null, consent: form.get("consent") === "1",
  });
  return json(r);
});
