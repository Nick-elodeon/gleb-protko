import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled } from "@/lib/video-editor/service";
import { planProject } from "@/lib/video-editor/ai";

type Ctx = { params: Promise<{ id: string }> };
export const maxDuration = 180;
const Body = z.object({ version: z.number().int().min(1), brief: z.string().max(1500).default(""), idempotencyKey: z.string().max(80).optional() });

/** Smart plaques. The server reads the transcript from the stored version: the client sends no speech text. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  return json(await planProject(s, uuidParam((await params).id), b));
});
