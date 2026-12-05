import { requireSession, HttpError } from "@/lib/auth";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { trackFile } from "@/lib/video-editor/music-library";
import { objectResponse } from "@/lib/storage";

type Ctx = { params: Promise<{ id: string }> };
const fail = (status: number, error: string) => new Response(JSON.stringify({ error }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The track's bytes for the preview and the export (decoded in the browser). Session + the track's business; always `private, no-store`; Range works. */
export async function GET(req: Request, { params }: Ctx) {
  try {
    const s = await requireSession("viewer");
    await assertVideoEnabled();
    const f = await trackFile(s, (await params).id);
    return await objectResponse(req, f.key, {
      "content-type": f.mime, "cache-control": "private, no-store", "x-content-type-options": "nosniff",
      "content-disposition": `inline; filename="track"`, "content-security-policy": "default-src 'none'; sandbox",
    });
  } catch (e) {
    if (e instanceof HttpError) return fail(e.status, e.message);
    return fail(404, "Трек не найден");
  }
}
