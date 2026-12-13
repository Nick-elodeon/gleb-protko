import { can, type CanSession } from "@/lib/auth/can";

/** A post page opens only for someone who may see the post's business (otherwise it does not exist for them: 404, never a leak). */
export const canOpenPost = (session: CanSession | null | undefined, post: { business: string | null }): boolean =>
  can(session, "entity.read", { type: "post", business: post.business as never });
