import { requireSession } from "@/lib/auth";
import { route, json } from "@/lib/http";
import { mentionable } from "@/lib/activity/comments";

type P = { params: Promise<{ type: string; id: string }> };

/** `@` suggestions: staff who can read the object first; others marked `job: "no_access"`. */
export const GET = route(async (req: Request, { params }: P) => {
  const s = await requireSession();
  const { type, id } = await params;
  return json({ items: await mentionable(s, { type, id }, new URL(req.url).searchParams.get("q") ?? "") });
});
