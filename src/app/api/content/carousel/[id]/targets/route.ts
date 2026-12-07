import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { route, json, uuidParam } from "@/lib/http";
import { HttpError } from "@/lib/auth";
import { guard, postBusiness } from "@/lib/content/carousel/guard";
import { defaultChannels, defaultFormat, resolveTargets } from "@/lib/content/publish/deliveries";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Where the carousel can go (SA carousel-publish-action: the brand's accounts with checkboxes and their access state): Instagram and
 * Facebook of this business, automatic through a connected account or as a manual package, which are ticked by default, and whether
 * the feed is possible at all (a Stories 9:16 carousel goes out only as stories). Read only: nothing is queued here.
 */
export const GET = route(async (req: Request, ctx: Ctx) => {
  const id = uuidParam((await ctx.params).id);
  await guard(await postBusiness(id));
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, id));
  if (!post) throw new HttpError(404, "Пост не найден");
  const storyOnly = defaultFormat(post) === "story";
  const asked = new URL(req.url).searchParams.get("format");
  const format = storyOnly ? "story" as const : asked === "story" ? "story" as const : "feed" as const;
  const targets = await resolveTargets(post, ["instagram", "facebook"], format);
  const checked = new Set(await defaultChannels(post, format));
  return json({
    format, storyOnly,
    accounts: targets.map((t) => ({ network: t.network, channel: t.channel, auto: !t.manual, handle: t.handle ?? null, note: t.note, checked: checked.has(t.network) || checked.has(t.channel) })),
  });
});
