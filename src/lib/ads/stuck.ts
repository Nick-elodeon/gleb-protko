/**
 * Зависшие запуски (M0-4, 01-code-audit §6 п.11): анализ рекламы и SEO-аудит в `running` дольше N минут (процесс упал, воркер
 * перезапустили) блокируют новый запуск «один активный на ключ». Перед каждым новым запуском такие строки переводятся в `failed`
 * с понятным текстом; ключ дедупликации анализа освобождается. Живой запуск не трогается: возраст считается от создания, а анализ и обход
 * укладываются в минуты (обход сайта — не дольше 45 секунд).
 */
import { and, eq, lt } from "drizzle-orm";
import { db, schema } from "../db";

export const STUCK_RUN_MINUTES = 30;
export const STUCK_RUN_ERROR = "Запуск завис и был остановлен автоматически. Запустите заново.";

export async function failStuckRuns(opts: { minutes?: number; now?: Date } = {}): Promise<{ ads: number; seo: number }> {
  const minutes = opts.minutes ?? STUCK_RUN_MINUTES;
  const before = new Date((opts.now ?? new Date()).getTime() - minutes * 60_000);
  const now = opts.now ?? new Date();
  const A = schema.adsAnalysisRuns, S = schema.seoAuditRuns;
  const ads = await db().update(A).set({ status: "failed", error: STUCK_RUN_ERROR, finishedAt: now, dedupeKey: null })
    .where(and(eq(A.status, "running"), lt(A.createdAt, before))).returning({ id: A.id });
  const seo = await db().update(S).set({ status: "failed", error: STUCK_RUN_ERROR, finishedAt: now })
    .where(and(eq(S.status, "running"), lt(S.createdAt, before))).returning({ id: S.id });
  return { ads: ads.length, seo: seo.length };
}
