/**
 * Estimate lessons learned from the owner's corrections of estimates №431–435 (15.12): seeded once with fixed ids, so a run on every
 * start (scripts/migrate.ts) and the lazy call before the parser never duplicate them, and a rule the owner removed with ✕ stays removed.
 */
import { db, schema } from "../db";

export const ESTIMATE_AGENT = "estimate_parser";

export const SEED_ESTIMATE_LESSONS: { id: string; rule: string }[] = [
  { id: "5e7e0001-0000-4000-8000-000000001215", rule: "Длина карниза всегда равна ширине окна (и наоборот), если одно из них не названо." },
  { id: "5e7e0002-0000-4000-8000-000000001215", rule: "Высота из текста («высота 2.80») — это высота окна." },
  { id: "5e7e0003-0000-4000-8000-000000001215", rule: "Ткань без названия, но с ценой за метр, считается полностью по этой цене." },
  { id: "5e7e0004-0000-4000-8000-000000001215", rule: "Цвет из текста обязателен для товара: «черный/чёрный» → melns, «белый» → balts, «серый» → pelēks; профили русскими буквами («кс», «дс», «цкс») = KS, DS, CKS." },
  { id: "5e7e0005-0000-4000-8000-000000001215", rule: "Жалюзи (плиссе, рулонные, день-ночь…) с названием ткани — это жалюзи от поставщика из каталогов поставщиков, никогда не шторы; плиссе обычно ZALUZI.LV Vegas." },
  { id: "5e7e0006-0000-4000-8000-000000001215", rule: "Лента на римской шторе пришивается по 3 сторонам (оба бока и низ), у каждой полосы 2 шва: шитьё = (H×4)+(W×2) по 3 / 3,50 / 4 €/м; «цена ленты N €/м» — это цена самой ленты (материал 2H+W), отдельно от шитья." },
  { id: "5e7e0007-0000-4000-8000-000000001215", rule: "Фраза с деталями без своего окна (лента, её цена, шитьё) относится к изделию из предыдущей фразы, а не новая позиция." },
  { id: "5e7e0008-0000-4000-8000-000000001215", rule: "Ширина ткани из текста («тюль шириной 330 см») — ширина полотна; «не переворачиваем» — крой по высоте; «горизонтальных швов N» — ровно N; двойной подгиб снизу — ещё 3 шва (лента 2 + подгиб 3 = 5)." },
  { id: "5e7e0009-0000-4000-8000-000000001215", rule: "В примечания сметы не пишутся замечания системы о том, что не хватает — это вопросы." },
  { id: "5e7e000a-0000-4000-8000-000000001216", rule: "Ткань с рисунком (раппорт, «ar rakstu») — к метрам этой ткани один раз добавляется 0.50 м (на всю ткань блока, не на каждое полотно); у комбинированной — к основной ткани." },
];

/** Insert the starting lessons (idempotent: fixed ids, nothing is overwritten). Returns how many were new. */
export async function seedEstimateLessons(now = new Date()): Promise<number> {
  const rows = SEED_ESTIMATE_LESSONS.map((l) => ({
    id: l.id, business: "homestory" as const, scope: "brand", area: "estimates", rule: l.rule, kind: "rule" as const, polarity: "do" as const,
    evidence: { source: "estimates_seed", estimates: [431, 432, 433, 434, 435] }, signalCount: 1, status: "active", agentKeys: [ESTIMATE_AGENT],
    ownerDirect: true, createdAt: now, updatedAt: now,
  }));
  const r = await db().insert(schema.designLessons).values(rows).onConflictDoNothing({ target: schema.designLessons.id }).returning({ id: schema.designLessons.id });
  return r.length;
}
