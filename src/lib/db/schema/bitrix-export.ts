/**
 * 0059 «Переезд из Битрикса»: прогон серверной выгрузки по входящему вебхуку Bitrix24. Курсор сохраняется после каждой страницы,
 * поэтому остановленный прогон (лимит, деплой, отмена) продолжается с того же места. Только строки: ни событий, ни уведомлений, ни ИИ.
 */
import { pgTable, uuid, text, integer, jsonb, boolean } from "drizzle-orm/pg-core";
import { ts } from "./_helpers";

export type BitrixExportMode = "full" | "delta";
export type BitrixExportStatus = "queued" | "running" | "done" | "failed" | "cancelled";
/** Курсор: номер вида в порядке выгрузки и состояние постраничного чтения этого вида (у каждого вида своё). */
export type BitrixExportCursor = { step?: number; state?: Record<string, unknown> | null; /** подряд неудачных обращений к Битриксу (после 5 прогон останавливается) */ fails?: number };
export type BitrixKindCount = { received: number; saved: number; skipped: number; failed: number; total?: number };
export type BitrixExportError = { kind: string; id?: string; code: string; detail?: string };

export const bitrixExportRuns = pgTable("bitrix_export_runs", {
  id: uuid("id").primaryKey().defaultRandom(),
  /** full — всё; delta — изменения с `since_day` */
  mode: text("mode").$type<BitrixExportMode>().notNull().default("full"),
  /** YYYY-MM-DD, для delta */
  sinceDay: text("since_day"),
  withFiles: boolean("with_files").notNull().default(true),
  status: text("status").$type<BitrixExportStatus>().notNull().default("queued"),
  cursor: jsonb("cursor").$type<BitrixExportCursor>().notNull().default({}),
  counts: jsonb("counts").$type<Record<string, BitrixKindCount>>().notNull().default({}),
  errors: jsonb("errors").$type<BitrixExportError[]>().notNull().default([]),
  /** Вид → причина, по которой он не выгружен (нет прав у вебхука и т. п.); прогон идёт дальше. */
  stepErrors: jsonb("step_errors").$type<Record<string, string>>().notNull().default({}),
  cancelRequested: boolean("cancel_requested").notNull().default(false),
  requests: integer("requests").notNull().default(0),
  startedBy: uuid("started_by"),
  createdAt: ts("created_at").notNull().defaultNow(),
  startedAt: ts("started_at"),
  heartbeatAt: ts("heartbeat_at"),
  finishedAt: ts("finished_at"),
});
export type BitrixExportRun = typeof bitrixExportRuns.$inferSelect;
