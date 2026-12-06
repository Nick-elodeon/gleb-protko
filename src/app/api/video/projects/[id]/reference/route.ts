import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { montageReferenceEnabled, readReference } from "@/lib/video-editor/montage-reference";
import { newPlanVersion } from "@/lib/video-editor/claude-montage";
import { REFERENCE_MAX_SEC, REFERENCE_MAX_SHOTS, isForeignLink } from "@/lib/montage/reference-skeleton";

// SA MG6 (POST .../montage/reference): reads the LOOK of an example video from at most six small stills the browser took itself. Free.
// The example file is never uploaded: numbers and stills only; a pasted link to somebody else's video is refused (nothing is fetched).
type Ctx = { params: Promise<{ id: string }> };
const jpeg = z.string().min(100).max(200_000).regex(/^[A-Za-z0-9+/=]+$/u);
const Body = z.object({
  rights: z.literal(true),
  measured: z.object({
    durationSec: z.number().min(1).max(REFERENCE_MAX_SEC), shots: z.array(z.number().min(0.1).max(REFERENCE_MAX_SEC)).min(1).max(REFERENCE_MAX_SHOTS),
    speechRatio: z.number().min(0).max(1).nullable(), wpm: z.number().min(0).max(600).nullable(),
  }).strict(),
  stills: z.array(jpeg).min(2).max(6),
  link: z.string().max(2000).optional(),
}).strict();

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав для монтажа видео.");
  if (!montageReferenceEnabled(process.env, newPlanVersion())) return json({ enabled: false });
  const raw = await req.json().catch(() => null) as { link?: unknown } | null;
  if (raw && typeof raw.link === "string" && raw.link.trim()) throw new HttpError(422, isForeignLink(raw.link) ? "LINK_NOT_SUPPORTED" : "INVALID");
  const parsed = Body.safeParse(raw);
  if (!parsed.success) throw new HttpError(400, "INVALID");
  const stills = parsed.data.stills.map((x) => Buffer.from(x, "base64")).filter((b) => b[0] === 0xff && b[1] === 0xd8);
  const r = await readReference({ business: project.business, projectId: project.id, userId: s.userId, measured: parsed.data.measured, stills });
  if (!r.skeleton) throw new HttpError(400, "INVALID");
  return json({ enabled: true, skeleton: r.skeleton, partial: r.partial });
});
