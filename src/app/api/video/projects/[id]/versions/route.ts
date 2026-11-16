import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, listVersions, saveVersion } from "@/lib/video-editor/service";
import { VIDEO_VERSION_SOURCES } from "@/lib/db/schema/video";

type Ctx = { params: Promise<{ id: string }> };
const Body = z.object({
  doc: z.unknown(), baseVersion: z.number().int().min(1),
  source: z.enum(VIDEO_VERSION_SOURCES).optional(), note: z.string().max(200).nullish(), aiRunId: z.string().uuid().nullish(),
});

export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  return json({ versions: await listVersions(s, uuidParam((await params).id)) });
});

export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  return json(await saveVersion(s, uuidParam((await params).id), b));
});
