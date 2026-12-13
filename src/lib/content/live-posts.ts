/**
 * Soft-deleted posts (Library «Удалить», owner 13.12) are gone for the person everywhere in Content and for every job:
 * calendar, plan, queue, «Решения», Today, studio lists, digests, slot finding, the publisher. One condition for all of them.
 * Lookups by id that serve a page of the post itself keep working (the Library's «Отменить» needs the row).
 */
import { isNull } from "drizzle-orm";
import { schema } from "@/lib/db";

/** `where` part: the post is not soft-deleted. */
export const livePost = () => isNull(schema.posts.deletedAt);
/** For a row already read: a deleted post is never published, scheduled or listed. */
export const isDeletedPost = (p: { deletedAt?: Date | null } | null | undefined) => !!p?.deletedAt;
