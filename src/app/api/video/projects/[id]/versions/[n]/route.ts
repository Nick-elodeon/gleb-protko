import { z } from "zod";
import { requireSession, HttpError } from "@/lib/auth";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getVersion, revertToVersion } from "@/lib/video-editor/service";

type Ctx = { params: Promise<{ id: string; n: string }> };
const num = (v: string) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw new HttpError(400, "Неверный номер версии."); return n; };

export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const p = await params;
  const { doc, version } = await getVersion(s, uuidParam(p.id), num(p.n));
  return json({ version: version.version, source: version.source, note: version.note, doc });
});

/** Revert: a new version with the content of version n. */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const p = await params;
  const b = await parseBody(req, z.object({ baseVersion: z.number().int().min(1) }));
  return json(await revertToVersion(s, uuidParam(p.id), num(p.n), b.baseVersion));
});
