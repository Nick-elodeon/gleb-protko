import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { assertVideoEnabled, createCaptionsProjectFromAsset, createProject, listProjects } from "@/lib/video-editor/service";

const Body = z.object({
  business: z.enum(["polar", "homestory"]),
  title: z.string().max(120).default(""),
  source: z.object({ name: z.string().max(200), bytes: z.number().int().min(1), durationSec: z.number().positive() }).optional(),
  language: z.enum(["lv", "ru", "en"]).optional(),
  doc: z.unknown(),
});
/** «Сделать титры» for one pool video: the project is made from the video on the server (no file from this device); no language = the brand's. */
const FromAsset = z.object({ business: z.enum(["polar", "homestory"]), fromAsset: z.string().uuid(), language: z.enum(["lv", "ru", "en"]).optional(), captionsOnly: z.literal(true) }).strict();

export const GET = route(async () => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  return json({ projects: await listProjects(s) });
});

export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const raw: unknown = await req.clone().json().catch(() => null);
  if (raw && typeof raw === "object" && "fromAsset" in raw) {
    const f = await parseBody(req, FromAsset);
    return json(await createCaptionsProjectFromAsset(s, { business: f.business, assetId: f.fromAsset, language: f.language }), 201);
  }
  const b = await parseBody(req, Body);
  const p = await createProject(s, b);
  return json({ id: p.id, version: p.currentVersion }, 201);
});
