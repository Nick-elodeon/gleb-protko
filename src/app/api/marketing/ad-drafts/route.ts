import { z } from "zod";
import { requireSession } from "@/lib/auth";
import { route, json, parseBody } from "@/lib/http";
import { archiveAdDraft, saveAdDraft } from "@/lib/marketing/ad-drafts";

const Body = z.object({
  id: z.string().uuid().optional(), postId: z.string().uuid(), platform: z.enum(["meta", "google"]), headline: z.string().max(120).optional(),
  primaryText: z.string().max(2000).optional(), cta: z.string().max(40).optional(), landingBase: z.string().max(300), campaignName: z.string().min(3).max(80), contentSlug: z.string().max(40).optional(),
});

/** M6-8: ad copy drafts from the studio. Saved and linted here; never sent to an ad cabinet. */
export const POST = route(async (req: Request) => {
  const s = await requireSession("viewer");
  const { id, ...b } = await parseBody(req, Body);
  return json({ draft: await saveAdDraft(s, b, id) });
});

export const DELETE = route(async (req: Request) => {
  const s = await requireSession("viewer");
  await archiveAdDraft(s, z.string().uuid().parse(new URL(req.url).searchParams.get("id")));
  return json({ ok: true });
});
