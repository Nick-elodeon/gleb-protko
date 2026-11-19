import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { edlProject } from "@/lib/video-editor/ai";
import { FRAME_LIMITS } from "@/lib/video-editor/frames";

type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 180;
const b64 = z.string().max(Math.ceil((FRAME_LIMITS.maxFrameBytes * 4) / 3) + 64).regex(/^[A-Za-z0-9+/=]+$/u);
const Body = z.object({
  version: z.number().int().min(1),
  goal: z.string().max(1500).default(""),
  format: z.enum(["reel", "portrait", "square"]).default("reel"),
  frames: z.array(z.object({ t: z.number().min(0).max(3600), jpeg: b64 })).max(FRAME_LIMITS.maxFrames).default([]),
  peopleFree: z.boolean().default(false),
  clip: z.object({ width: z.number().int().positive().max(10000).optional(), height: z.number().int().positive().max(10000).optional() }).optional(),
  idempotencyKey: z.string().max(80).optional(),
});

/** «Смонтировать с ИИ»: returns an EDL draft (AI or rule-based); nothing is saved until the person applies it. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  const frames = b.frames.map((f) => ({ t: f.t, jpeg: Buffer.from(f.jpeg, "base64") }));
  if (frames.some((f) => f.jpeg[0] !== 0xff || f.jpeg[1] !== 0xd8)) throw new HttpError(400, "Кадры должны быть JPEG.");
  return json(await edlProject(s, uuidParam((await params).id), { ...b, frames }));
});
