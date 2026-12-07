/**
 * What a library card shows. One rule with the publication queue: the group and recovery come from `queue-view.classify`
 * (manual channels, «задерживается», «пора вручную»), so a post is never «Запланирован» here and «Опубликован» in «Очереди».
 * Server only (classify lives next to the database loaders).
 */
import type { Post } from "@/lib/db/schema";
import { classify } from "@/lib/content/publish/queue-view";

export type Dl = { channel: string; status: string; scheduledAt: Date | null; createdAt: Date };

export function shownStatus(status: string, hasOutput: boolean, dels: Dl[] = [], now = new Date()): string {
  const live = dels.filter((d) => d.status !== "cancelled");
  if (!live.length) return status === "failed" && !hasOutput ? "creation_failed" : status;
  const c = classify({ status, scheduledAt: null } as unknown as Post, live as never, now);
  if (!c) return status;
  switch (c.recovery) {
    case "uncertain": return "uncertain";
    case "partial": return "published_partial";
    case "retry": return "failed";
    case "sending": return "publishing";
    case "done": return "published";
    case "scheduled": case "late": case "manual_due": return "scheduled";
    case "ready": return "approved";
    default: return status;
  }
}

/** Late or «пора вручную» posts: shown as «Запланирован», but the queue puts them in «внимание» — so does the attention sort. */
export function isUrgent(status: string, dels: Dl[] = [], now = new Date()): boolean {
  const live = dels.filter((d) => d.status !== "cancelled");
  if (!live.length) return false;
  const c = classify({ status, scheduledAt: null } as unknown as Post, live as never, now);
  return !!c && (c.recovery === "late" || c.recovery === "manual_due");
}
