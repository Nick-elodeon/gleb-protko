/**
 * Round 7: «Куда опубликовать» of the ONE «Когда выпустить?» window (carousel, photo, story, Reels): the brand's Instagram and Facebook,
 * automatic through a connected account or a manual package (and why), which are ticked by default, and whether the format switch
 * «Пост в ленте / Сторис» means anything for this post (a carousel only; a story is a story, a photo and a Reels go to the feed).
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { HttpError } from "@/lib/auth";
import { defaultChannels, defaultFormat, resolveTargets } from "./deliveries";

export type PublishTarget = { network: "instagram" | "facebook" | "threads"; channel: string; auto: boolean; handle: string | null; note: string | null; checked: boolean };
export type PublishTargets = { format: "feed" | "story"; storyOnly: boolean; formatChoice: boolean; accounts: PublishTarget[] };

/** Pure: may the person choose «Пост в ленте / Сторис» for this post. Only a carousel that is not made 9:16 can go either way. */
export const formatChoiceFor = (post: { format: string; carouselOptions?: { format?: string } | null }): boolean =>
  post.format === "carousel" && post.carouselOptions?.format !== "9:16";

export async function publishTargets(postId: string, asked: string | null): Promise<PublishTargets & { business: "polar" | "homestory" }> {
  const [post] = await db().select().from(schema.posts).where(eq(schema.posts.id, postId));
  if (!post) throw new HttpError(404, "Пост не найден");
  const storyOnly = defaultFormat(post) === "story";
  const formatChoice = formatChoiceFor(post);
  const format = storyOnly ? "story" as const : formatChoice && asked === "story" ? "story" as const : "feed" as const;
  const targets = await resolveTargets(post, ["instagram", "facebook"], format);
  const checked = new Set(await defaultChannels(post, format));
  return {
    business: post.business, format, storyOnly, formatChoice,
    accounts: targets.map((t) => ({ network: t.network, channel: t.channel, auto: !t.manual, handle: t.handle ?? null, note: t.note, checked: checked.has(t.network) || checked.has(t.channel) })),
  };
}
