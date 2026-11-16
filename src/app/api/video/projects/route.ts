import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled, createProject, listProjects } from "@/lib/video-editor/service";

const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  title: z.string().max(120).default(""),
  source: z.object({ name: z.string().max(200), bytes: z.number().int().min(1), durationSec: z.number().positive() }).optional(),
  language: z.enum(["lv", "ru", "en"]).optional(),
  doc: z.unknown(),
});

export const GET = route(async () => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  return json({ projects: await listProjects(s) });
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const b = await parseBody(req, Body);
  const p = await createProject(s, b);
  return json({ id: p.id, version: p.currentVersion }, 201);
});
