import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { archiveProject, assertVideoEnabled, getProject, renameProject } from "@/lib/video-editor/service";

type Ctx = { params: Promise<{ id: string }> };
const Patch = z.object({ title: z.string().max(120).optional(), archived: z.boolean().optional() });

export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  return json({ project: await getProject(s, uuidParam((await params).id)) });
});

export const PATCH = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const id = uuidParam((await params).id);
  const b = await parseBody(req, Patch);
  if (b.title !== undefined) await renameProject(s, id, b.title);
  if (b.archived !== undefined) await archiveProject(s, id, b.archived);
  return json({ ok: true });
});
