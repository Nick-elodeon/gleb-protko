import { requireSession, HttpError } from "@/lib/auth";
import { route } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { previewOpenverse } from "@/lib/video-editor/openverse";

/** GET ?id= — listen to a catalogue track before adding it (the panel's CSP allows only its own audio; the URL comes from the catalogue by id). */
export const GET = route(async (req: Request) => {
  await requireSession("viewer");
  await assertVideoEnabled();
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/iu.test(id)) throw new HttpError(400, "Неверный трек.");
  const { body, mime } = await previewOpenverse(id);
  return new Response(body, { headers: { "content-type": mime, "cache-control": "private, max-age=3600" } });
});
