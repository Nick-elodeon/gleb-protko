/**
 * Что карточка «Опубликовать ролик?» знает о монтаже (`approvals/describe.ts` берёт это для постов с `origin = 'video'`).
 * Лёгкий файл без ИИ и ffmpeg: читает только предложение `video.publish`, которое ведёт этот пост.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { HowMade } from "./auto-texts";

export type VideoCardInfo = {
  proposalId: string; projectId: string | null; assetId: string; how: HowMade; seconds: number;
  /** Версия 2 и дальше: что владелец написал и какой была прошлая версия. */
  revision: { n: number; comment: string; wasSeconds: number | null } | null;
};

/** Ссылка «Другой монтаж»: редактор с этим проектом; `source` — исходное видео из материалов (редактор берёт его сам). */
export const videoEditorHref = (projectId: string, assetId: string) => `/content/video/${projectId}?source=${assetId}`;

export async function videoCardInfo(postId: string): Promise<VideoCardInfo | null> {
  const P = schema.aiProposals;
  const [p] = await db().select().from(P).where(and(eq(P.subjectType, "post"), eq(P.subjectId, postId), eq(P.fn, "video.publish"))).limit(1);
  if (!p) return null;
  const x = p.payload as { projectId?: string; assetId?: string; how?: HowMade; seconds?: number; wasSeconds?: number; revision?: { n?: number; comment?: string } };
  if (!x.assetId) return null;
  return {
    proposalId: p.id, projectId: x.projectId ?? null, assetId: x.assetId, how: x.how ?? "rules", seconds: Number(x.seconds) || 0,
    revision: x.revision?.n && x.revision.n > 1 ? { n: x.revision.n, comment: String(x.revision.comment ?? ""), wasSeconds: typeof x.wasSeconds === "number" ? x.wasSeconds : null } : null,
  };
}
