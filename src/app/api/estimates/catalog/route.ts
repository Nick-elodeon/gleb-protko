import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import {
  canEditRules, canSeeCost, createCatalogItem, estimatesSession, listCatalogAll, loadRules, saveDefault, saveRules, stripCostRules, updateCatalogItem,
} from "@/lib/estimates/service";
import { RulesInput } from "@/lib/estimates/types";
import { HttpError } from "@/lib/auth";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

/** «Прайс для смет»: catalog rows (removed ones too) and the current rules. Purchase prices only with the cost right. */
export const GET = route(async () => {
  const s = await estimatesSession(false);
  const cost = canSeeCost(s);
  const rules = await loadRules();
  return json({ items: await listCatalogAll(cost), rules: cost ? rules : stripCostRules(rules) });
});

const cents = z.number().int().min(0).max(1_000_000_000).nullable();
const KIND = z.enum(["fabric", "tape", "service", "rail", "blind", "hardware", "tkalns", "roman_mech"]);
const Op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), kind: KIND, name: z.string().max(200), unit: z.string().max(16).optional(), price: cents.optional(), cost: cents.optional(), data: z.record(z.string(), z.unknown()).optional() }),
  z.object({ op: z.literal("update"), id: z.string().uuid(), name: z.string().max(200).optional(), unit: z.string().max(16).optional(), price: cents.optional(), cost: cents.optional(), active: z.boolean().optional(), data: z.record(z.string(), z.unknown()).optional() }),
  z.object({ op: z.literal("rules"), rules: RulesInput }),
  /** A formula coefficient becomes the default for new estimates (editor «?» popover). */
  z.object({ op: z.literal("default"), key: z.string().max(100), value: z.number() }),
]);

/** Edits (owner / manager). Saved estimates keep their price snapshots: nothing here changes them. */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  const b = await parseBody(req, Op);
  const cost = canSeeCost(s);
  if (b.op === "create") return json({ item: await createCatalogItem(b, cost) }, 201);
  if (b.op === "default") {
    if (!canEditRules(s)) throw new HttpError(403, t("estimates.api.deny"));
    return json(await saveDefault(b.key, b.value, s.name));
  }
  if (b.op === "update") { const { op: _op, id, ...patch } = b; void _op; return json({ item: await updateCatalogItem(id, patch, cost) }); }
  // Without the cost right the screen never saw purchase rates: keep the stored ones instead of the zeros it sends back.
  const next = b.rules as unknown as Record<string, unknown> & { kinds: Record<string, { workCost: number | null }>; tapeCost: number | null; hookCost: number };
  if (!cost) {
    const cur = await loadRules();
    next.tapeCost = cur.tapeCost; next.hookCost = cur.hookCost;
    for (const k of Object.keys(next.kinds)) if (k in cur.kinds) next.kinds[k].workCost = cur.kinds[k as keyof typeof cur.kinds].workCost;
  }
  const saved = await saveRules(next, `price screen: ${s.name}`);
  return json({ rules: cost ? saved : stripCostRules(saved) });
});
