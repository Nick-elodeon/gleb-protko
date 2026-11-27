import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { ClaudeStyleSchema, claudeStyle, montageBrand, saveClaudeStyle } from "@/lib/video-editor/claude-montage";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Claude montage style of the project's business: approved animations (examples), rules from the owner's corrections and
 * the brand kit the sandbox hands to every animation as `item.brand` (colours by role, fonts, logo as a PNG data URI).
 */
export const GET = route(async (_req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  return json({ style: await claudeStyle(project.business), brand: await montageBrand(project.business) });
});

export const PUT = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("viewer");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав, чтобы менять стиль монтажа.");
  const b = await parseBody(req, ClaudeStyleSchema.extend({}).partial().transform((x) => x));
  const cur = await claudeStyle(project.business);
  return json({ style: await saveClaudeStyle(project.business, { ...cur, ...b }) });
});
