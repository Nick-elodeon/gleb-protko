/**
 * Услуги внутри бизнеса (`services`, 0055): «Заказ», «Химчистка» у HomeStory; «Запись», «Абонемент», «Аренда купели» у Polar;
 * «Не заявка» у обоих. У услуги своя воронка (`pipeline_key`); заявка из переписки встаёт на её первый этап.
 * Виды изделий «Заказа» — чипы на сделке (своё поле `custom.product_kinds`).
 */
import { and, asc, eq, inArray } from "drizzle-orm";
import { db, schema } from "../db";
import type { Business, CustomValues, ServiceRow } from "../db/schema";
import { PIPELINES } from "./constants";
import { t, currentLocale } from "@/i18n";

export const PRODUCT_KINDS = ["curtains", "roman", "blinds", "cornices", "montage"] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];
export const isProductKind = (v: string): v is ProductKind => (PRODUCT_KINDS as readonly string[]).includes(v);
const KIND_LABEL: Record<ProductKind, () => string> = {
  curtains: () => t("inbox.kind.curtains"), roman: () => t("inbox.kind.roman"), blinds: () => t("inbox.kind.blinds"),
  cornices: () => t("inbox.kind.cornices"), montage: () => t("inbox.kind.montage"),
};
export const productKindLabel = (k: string) => (isProductKind(k) ? KIND_LABEL[k]() : k);
/** Услуги, у которых на сделке есть чипы изделий. */
export const SERVICES_WITH_KINDS = new Set(["homestory:order"]);

/** Ключ своего поля сделки с видами изделий. */
export const KINDS_FIELD = "product_kinds";

export function kindsOfDeal(custom: CustomValues | null | undefined): ProductKind[] {
  const v = custom?.[KINDS_FIELD]?.value;
  return Array.isArray(v) ? v.filter((x): x is ProductKind => typeof x === "string" && isProductKind(x)) : [];
}

export function withKinds(custom: CustomValues | null | undefined, kinds: readonly string[]): CustomValues {
  const clean = [...new Set(kinds.filter(isProductKind))];
  return { ...(custom ?? {}), [KINDS_FIELD]: { label: "Изделия", type: "list", value: clean } };
}

export async function listServices(biz: Business[], opts: { withNotLead?: boolean } = {}): Promise<ServiceRow[]> {
  if (!biz.length) return [];
  const rows = await db().select().from(schema.services).where(and(inArray(schema.services.business, biz), eq(schema.services.active, true)))
    .orderBy(asc(schema.services.business), asc(schema.services.sort));
  return opts.withNotLead ? rows : rows.filter((r) => r.kind === "lead");
}

export async function serviceByKey(business: Business, key: string): Promise<ServiceRow | null> {
  const [r] = await db().select().from(schema.services).where(and(eq(schema.services.business, business), eq(schema.services.key, key)));
  return r ?? null;
}

/** Услуга по умолчанию для новой заявки: первая активная услуга бизнеса с воронкой. */
export async function defaultService(business: Business): Promise<ServiceRow | null> {
  return (await listServices([business]))[0] ?? null;
}

/** Услуга, к воронке которой относится этап сделки `pk:sk`. */
export async function serviceOfStage(business: Business, stage: string): Promise<ServiceRow | null> {
  const pk = stage.split(":")[0];
  return (await listServices([business])).find((s) => s.pipelineKey === pk) ?? null;
}

/** Первый этап воронки услуги (`pk:sk`). */
export function firstStageOf(business: Business, pipelineKey: string): string | null {
  const p = PIPELINES.find((x) => x.business === business && x.key === pipelineKey);
  return p?.stages[0] ? `${p.key}:${p.stages[0].key}` : null;
}

/** Название услуги на языке интерфейса. */
export function serviceName(s: Pick<ServiceRow, "nameRu" | "nameLv">): string {
  return currentLocale() === "lv" && s.nameLv ? s.nameLv : s.nameRu;
}
