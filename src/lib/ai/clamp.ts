import type { z } from "zod";

/**
 * A model answer is never thrown away for being too long: a text longer than the schema's `.max()` is cut to it, a list is cut to its
 * length, and the answer is checked again (22.12: one long «проверить» note rejected a whole estimate parse). Any other problem stays an error.
 */
export function parseClamped<T>(schema: z.ZodType<T>, raw: unknown): { res: ReturnType<z.ZodType<T>["safeParse"]>; value: unknown } {
  let cur: unknown = raw;
  let res = schema.safeParse(cur);
  for (let pass = 0; pass < 6 && !res.success; pass++) {
    type Big = { code: "too_big"; origin: string; maximum: unknown; inclusive?: boolean; path: PropertyKey[] };
    const big = (res.error.issues as unknown as Big[]).filter((i) => i.code === "too_big" && (i.origin === "string" || i.origin === "array") && typeof i.maximum === "number");
    if (!big.length) break;
    const next = structuredClone(cur);
    let changed = false;
    for (const i of big) {
      const max = Number(i.maximum) - (i.inclusive === false ? 1 : 0);
      let parent: unknown = next;
      for (const k of i.path.slice(0, -1)) parent = (parent as Record<PropertyKey, unknown> | null | undefined)?.[k];
      const last = i.path[i.path.length - 1];
      if (parent === null || typeof parent !== "object" || last === undefined) { if (i.path.length === 0 && (typeof next === "string" || Array.isArray(next))) return parseClamped(schema, (next as string | unknown[]).slice(0, max)); continue; }
      const p = parent as Record<PropertyKey, unknown>;
      const v = p[last];
      if (typeof v === "string" || Array.isArray(v)) { p[last] = v.slice(0, Math.max(0, max)); changed = true; }
    }
    if (!changed) break;
    cur = next;
    res = schema.safeParse(cur);
  }
  return { res, value: cur };
}
