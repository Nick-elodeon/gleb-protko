import { route } from "@/lib/http";
import { dSession } from "../../_d";
import { libraryPoster } from "@/lib/content/d/library-poster";

/** GET /api/content/library/poster?post=<id> | ?project=<id> — poster frame of a Library video card (JPEG); 404 = none, the card shows its icon. */
export const GET = route(async (req: Request) => {
  const s = await dSession("content.library");
  const q = new URL(req.url).searchParams;
  const post = q.get("post"), project = q.get("project");
  const r = post ? await libraryPoster(s, { kind: "post", id: post }) : project ? await libraryPoster(s, { kind: "project", id: project }) : null;
  if (!r) return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  if ("redirect" in r) return Response.redirect(new URL(r.redirect, req.url), 302);
  return new Response(new Uint8Array(r.jpeg), { headers: { "content-type": "image/jpeg", "content-length": String(r.jpeg.length), "cache-control": "private, max-age=600", "x-content-type-options": "nosniff" } });
});
