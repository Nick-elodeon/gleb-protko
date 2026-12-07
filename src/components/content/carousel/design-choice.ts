/**
 * The «Дизайн» choice remembered per business in the browser (SA `sa-carousel-design:<brand>`): the studio form, the home composer
 * and «Сохранить стиль» read and write the same key, so a pick on «Сегодня» is the look the studio creates with.
 */
export type DesignChoice = { key: string; name: string };
export const designKey = (business: string) => `gp-carousel-design:${business}`;
export const readDesign = (business: string): DesignChoice => {
  try { const v = JSON.parse(localStorage.getItem(designKey(business)) ?? "null") as { key?: unknown; name?: unknown } | null; return typeof v?.key === "string" ? { key: v.key, name: typeof v.name === "string" ? v.name : "" } : { key: "auto", name: "" }; } catch { return { key: "auto", name: "" }; }
};
export const writeDesign = (business: string, v: DesignChoice) => { try { localStorage.setItem(designKey(business), JSON.stringify(v)); } catch { /* optional */ } };
