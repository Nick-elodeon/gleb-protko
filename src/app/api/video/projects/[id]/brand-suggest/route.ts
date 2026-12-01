import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { assertCan } from "@/lib/auth/can";
import { route, json, parseBody, uuidParam } from "@/lib/http";
import { assertVideoEnabled, getProject } from "@/lib/video-editor/service";
import { applyBrandPicks, suggestBrandFields } from "@/lib/video-editor/brand-suggest-run";
import { MAX_WORDS_CHARS } from "@/lib/video-editor/brand-suggest";

type Ctx = { params: Promise<{ id: string }> };

const Suggest = z.object({ action: z.literal("suggest"), words: z.string().max(200_000), brief: z.string().max(4000).optional() }).strict();
const Apply = z.object({
  action: z.literal("apply"),
  picks: z.object({ about: z.string().max(1500).optional(), tone: z.string().max(800).optional(), rules: z.array(z.string().max(300)).max(10).optional(), keywords: z.array(z.string().max(60)).max(12).optional() }).strict(),
}).strict();

/**
 * «Дополнить бренд по ролику»: `suggest` asks for the empty fields of the brand card of this project's business (nothing is saved),
 * `apply` writes the fields the person ticked. Both work only on the project's own business, so brands are never mixed.
 */
export const POST = route(async (req: Request, { params }: Ctx) => {
  const s = await requireSession("staff");
  await assertVideoEnabled();
  const project = await getProject(s, uuidParam((await params).id));
  assertCan(s, "content.write", { business: project.business }, "Недостаточно прав, чтобы дополнять бренд.");
  const b = await parseBody(req, z.discriminatedUnion("action", [Suggest, Apply]));
  if (b.action === "apply") return json(await applyBrandPicks(project.business, b.picks, { kind: "user", id: s.userId }));
  const r = await suggestBrandFields({ business: project.business, projectId: project.id, userId: s.userId, words: b.words.slice(0, MAX_WORDS_CHARS * 4), brief: b.brief });
  return json({ suggestions: r.suggestions, business: project.business });
});
