import { z } from "zod";
import { route, json, parseBody } from "@/lib/http";
import {
  canSeeCost, createCatalogItem, estimatesSession, listCatalogAll, loadRules, saveRules, updateCatalogItem,
} from "@/lib/estimates/service";
import { RulesInput } from "@/lib/estimates/types";

export const dynamic = "force-dynamic";

/** «Прайс для смет»: catalog rows (removed ones too) and the current rules. Purchase prices only with the cost right. */
export const GET = route(async () => {
  const s = await estimatesSession(false);
  return json({ items: await listCatalogAll(canSeeCost(s)), rules: await loadRules() });
});

const cents = z.number().int().min(0).max(1_000_000_000).nullable();
const KIND = z.enum(["fabric", "tape", "service", "rail", "blind", "hardware", "tkalns", "roman_mech"]);
const Op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), kind: KIND, name: z.string().max(200), unit: z.string().max(16).optional(), price: cents.optional(), cost: cents.optional(), data: z.record(z.string(), z.unknown()).optional() }),
  z.object({ op: z.literal("update"), id: z.string().uuid(), name: z.string().max(200).optional(), unit: z.string().max(16).optional(), price: cents.optional(), cost: cents.optional(), active: z.boolean().optional(), data: z.record(z.string(), z.unknown()).optional() }),
  z.object({ op: z.literal("rules"), rules: RulesInput }),
]);

/** Edits (owner / manager). Saved estimates keep their price snapshots: nothing here changes them. */
export const POST = route(async (req: Request) => {
  const s = await estimatesSession(true);
  const b = await parseBody(req, Op);
  const cost = canSeeCost(s);
  if (b.op === "create") return json({ item: await createCatalogItem(b, cost) }, 201);
  if (b.op === "update") { const { op: _op, id, ...patch } = b; void _op; return json({ item: await updateCatalogItem(id, patch, cost) }); }
  return json({ rules: await saveRules(b.rules as unknown as Record<string, unknown>, `price screen: ${s.name}`) });
});
