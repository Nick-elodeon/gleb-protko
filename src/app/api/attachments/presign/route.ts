import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { presign } from "@/lib/activity/presign";

const Body = z.object({ type: z.string().max(30), id: z.string().max(200), name: z.string().max(255), mime: z.string().max(100), size: z.number().int().positive() });

/** Presigned PUT for a video (S3). Local storage → `{mode: "direct"}`: upload with multipart instead. */
export const POST = route(async (req: Request) => {
  const s = await requireSession();
  const b = await parseBody(req, Body);
  return json(await presign(s, { type: b.type, id: b.id }, b));
});
