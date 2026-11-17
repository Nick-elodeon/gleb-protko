/** Entity types of package 5E for the registry (history, chips, approvals). `entities.ts` registers them; this file does not import it. */
import { eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { EntityDef } from "../entities";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const REQUEST_KIND_LABEL = { export: "Выгрузка данных", erase: "Стирание данных", restrict: "Ограничение обработки", other: "Другое" } as const;

const dataRequestDef: EntityDef<typeof schema.dataRequests.$inferSelect> = {
  type: "data_request", label: "Запрос клиента",
  href: () => "/settings/data/privacy#requests",
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.dataRequests).where(eq(schema.dataRequests.id, id)))[0] ?? null) : null),
  business: () => null,
  title: (r) => `Запрос З-${r.number}: ${REQUEST_KIND_LABEL[r.kind]}`,
  fields: { status: { label: "Статус", kind: "status" }, identityChecked: { label: "Личность подтверждена" }, note: { label: "Заметка" }, dueAt: { label: "Срок", kind: "date" } },
};

const retentionReportDef: EntityDef<typeof schema.retentionReports.$inferSelect> = {
  type: "retention_report", label: "Отчёт о сроках хранения",
  href: () => "/settings/data/privacy#retention",
  load: async (id) => (UUID.test(id) ? ((await db().select().from(schema.retentionReports).where(eq(schema.retentionReports.id, id)))[0] ?? null) : null),
  business: () => null,
  title: (r) => `Отчёт о хранении №${r.number}`,
  fields: { status: { label: "Статус", kind: "status" } },
};

export const DATA_ENTITY_DEFS = [dataRequestDef, retentionReportDef] as unknown as EntityDef[];
