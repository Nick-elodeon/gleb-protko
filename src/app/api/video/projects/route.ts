import { z } from "zod";
import { and, inArray, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { isPublicMediaKey } from "@/lib/files/keys";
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
  const projects = await listProjects(s);
  // Library cards (owner 13.12): the exported MP4 for «Скачать» (public media key only; a private one is not linked)
  const ids = [...new Set(projects.map((p) => p.exportAssetId).filter((x): x is string => !!x))];
  const keys = ids.length ? await db().select({ id: schema.assets.id, key: schema.assets.storageKey }).from(schema.assets).where(and(inArray(schema.assets.id, ids), isNull(schema.assets.deletedAt))) : [];
  const fileOf = new Map(keys.filter((k) => isPublicMediaKey(k.key)).map((k) => [k.id, `/api/files/${k.key}`]));
  return json({ projects: projects.map((p) => ({ ...p, exportUrl: p.exportAssetId ? fileOf.get(p.exportAssetId) ?? null : null })) });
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
