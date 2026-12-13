import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { archiveProject, assertVideoEnabled, deleteProject, duplicateProject, getProject, renameProject } from "@/lib/video-editor/service";

type Ctx = { params: Promise<{ id: string }> };
/** `deleted` (Library «Удалить» / «Отменить», owner 13.12): soft delete; the footage stays. */
const Patch = z.object({ title: z.string().max(120).optional(), archived: z.boolean().optional(), deleted: z.boolean().optional() });
const Post = z.object({ action: z.literal("duplicate") });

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
  if (b.deleted !== undefined) { await deleteProject(s, id, b.deleted); return json({ ok: true }); }
  if (b.title !== undefined) await renameProject(s, id, b.title);
  if (b.archived !== undefined) await archiveProject(s, id, b.archived);
  return json({ ok: true });
});

/** Library «Дублировать»: `{ action: "duplicate" }` → `{ id }` of the new project (the current version copied). */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const id = uuidParam((await params).id);
  await parseBody(req, Post);
  return json(await duplicateProject(s, id), 201);
});
