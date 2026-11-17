/**
 * «Можно ли показать материал ИИ» (M0-1, MARKETING-PLAN A.0-1, 06-material-pool C5). Decided BEFORE any model call:
 * `describeImage` (src/lib/ai/legacy.ts) asks here first, and the gateway (src/lib/ai/gateway.ts) asks again for every inline
 * image (`aiMayShowAsset`), so a caller that forgets the gate is still refused.
 *
 * Allowed only when:
 *  - the owner explicitly allowed this material (`ai_allowed`), or
 *  - `people_state = 'none'` set by a person or the local detector AND the business setting «описывать ИИ безлюдные»
 *    (`pool.ai.describePeopleless`) is on.
 * Never: faces/people (`present`), not checked (`unknown`), possible minors, sensitive captions (health), C3/C4 files, deleted,
 * on hold / in the trash. The «люди согласны» mark of a shoot does NOT open AI (owner's decision 18.11).
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getSetting } from "@/lib/settings";
import type { Business } from "@/lib/db/schema";
import type { MaterialItem } from "@/lib/db/schema/pool";

export type GateReason =
  | "no_material" | "deleted" | "not_visual" | "health_class" | "minors" | "sensitive" | "on_hold"
  | "people_present" | "people_unknown" | "people_unconfirmed" | "business_off";

export const GATE_TEXT: Record<GateReason, string> = {
  no_material: "Файл не из пула материалов: класс данных неизвестен — ИИ его не видит.",
  deleted: "Материал удалён.",
  not_visual: "Это не фото и не видео.",
  health_class: "Файл относится к особой категории (здоровье, анкеты) — никогда не уходит в ИИ.",
  minors: "Возможно, на фото дети — ИИ запрещён.",
  sensitive: "Подпись или заметка с особыми данными — ИИ запрещён до ручной проверки.",
  on_hold: "Материал на удержании или в корзине.",
  people_present: "На фото люди: ИИ не описывает (можно только явным разрешением владельца).",
  people_unknown: "Люди на фото не проверены: сначала отметьте «без людей».",
  people_unconfirmed: "«Без людей» не подтверждено человеком или детектором.",
  business_off: "Для этого бизнеса не включено «описывать ИИ фото без людей».",
};

export type GateMaterial = Pick<MaterialItem, "kind" | "peopleState" | "peopleSource" | "aiAllowed" | "sensitive" | "minorsPossible" | "state" | "deletedAt">;
export type GateResult = { ok: true } | { ok: false; reason: GateReason };

const HEALTH_CLASSES = new Set(["C3", "C4"]);

/** Pure decision. `assetClass` is `assets.data_class` of the file; `describePeopleless` is the business setting. */
export function aiMayDescribe(m: GateMaterial | null | undefined, opts: { describePeopleless: boolean; assetClass?: string | null }): GateResult {
  if (!m) return { ok: false, reason: "no_material" };
  if (m.deletedAt) return { ok: false, reason: "deleted" };
  if (m.kind !== "photo" && m.kind !== "video") return { ok: false, reason: "not_visual" };
  if (opts.assetClass && HEALTH_CLASSES.has(opts.assetClass)) return { ok: false, reason: "health_class" };
  if (m.minorsPossible) return { ok: false, reason: "minors" };
  if (m.sensitive) return { ok: false, reason: "sensitive" };
  if (m.state === "hold" || m.state === "trashed") return { ok: false, reason: "on_hold" };
  if (m.aiAllowed) return { ok: true };
  if (m.peopleState === "present") return { ok: false, reason: "people_present" };
  if (m.peopleState !== "none") return { ok: false, reason: "people_unknown" };
  if (m.peopleSource !== "human" && m.peopleSource !== "detector") return { ok: false, reason: "people_unconfirmed" };
  if (!opts.describePeopleless) return { ok: false, reason: "business_off" };
  return { ok: true };
}

/** Business setting «описывать ИИ безлюдные» (null business = «Общее»). */
export async function describePeoplelessOn(business: Business | null): Promise<boolean> {
  return (await getSetting("pool.ai", business)).describePeopleless === true;
}

/** The material of an asset (newest live row), if the asset came through the pool. */
export async function materialOfAsset(assetId: string): Promise<MaterialItem | null> {
  const [m] = await db().select().from(schema.materialItems)
    .where(and(eq(schema.materialItems.assetId, assetId), isNull(schema.materialItems.deletedAt))).limit(1);
  return m ?? null;
}

/** Gate for the file of a pool material (by asset id): loads the material, its asset class and the business setting. */
export async function aiGateForAsset(assetId: string | null | undefined): Promise<GateResult & { material?: MaterialItem }> {
  if (!assetId || !/^[0-9a-f-]{36}$/iu.test(assetId)) return { ok: false, reason: "no_material" };
  const [a] = await db().select({ dataClass: schema.assets.dataClass, deletedAt: schema.assets.deletedAt }).from(schema.assets).where(eq(schema.assets.id, assetId));
  if (!a) return { ok: false, reason: "no_material" };
  if (a.deletedAt) return { ok: false, reason: "deleted" };
  const m = await materialOfAsset(assetId);
  if (!m) return { ok: false, reason: "no_material" };
  const r = aiMayDescribe(m, { describePeopleless: await describePeoplelessOn(m.business), assetClass: a.dataClass });
  return { ...r, material: m };
}

/** Library rule of the gateway (`imageAssetIds`): public, C0/C1, not deleted. Kept for inline images of non-pool assets. */
export const AI_LIBRARY_CLASSES: readonly string[] = ["C0", "C1"];

/**
 * May the bytes of this asset be shown to a model (inline image)? Pool material → `aiMayDescribe`; any other asset → only
 * a public C0/C1 library file (the same rule as `imageAssetIds`). Used by the gateway for every inline image.
 */
export async function aiMayShowAsset(assetId: string | null | undefined): Promise<boolean> {
  if (!assetId || !/^[0-9a-f-]{36}$/iu.test(assetId)) return false;
  const [a] = await db().select().from(schema.assets).where(eq(schema.assets.id, assetId));
  if (!a || a.deletedAt || (a.kind !== "image" && a.kind !== "video")) return false;
  if (HEALTH_CLASSES.has(a.dataClass)) return false;
  const m = await materialOfAsset(assetId);
  if (m) return aiMayDescribe(m, { describePeopleless: await describePeoplelessOn(m.business), assetClass: a.dataClass }).ok;
  return a.visibility === "public" && AI_LIBRARY_CLASSES.includes(a.dataClass);
}
