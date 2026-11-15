/**
 * `defineRule` (SPEC §4.5, automation-architecture §2.3): trigger, max level, requirements and logic are code; the database row
 * `automation_rules (key, business)` holds what the owner changes — enabled, level, params — and the `engine` switch.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db";
import type { AutomationRuleRow, Business, RuleLevel } from "../db/schema";
import type { AnyEventName } from "./events";
import { getSetting, setSetting } from "../settings";
import { LEGACY_RULE_KEYS, type LegacyKey } from "./flags";

export type EventRow = typeof schema.domainEvents.$inferSelect;

export type RuleConfig = {
  key: string;
  enabled: boolean;
  /** configured level (0–4), already capped by maxLevel */
  level: RuleLevel;
  params: Record<string, unknown>;
  engine: boolean;
};

export type RunOutcome = {
  /** what happened, for the journal; `skipped` when nothing had to be done (with `reason`) */
  status: "succeeded" | "skipped";
  reason?: string;
  effectiveLevel?: RuleLevel;
  entity?: { type: string; id: string } | null;
  contactId?: string | null;
  steps?: { action: string; status: "ok" | "skipped" | "failed"; output?: unknown; error?: string }[];
};

export type RuleContext = {
  rule: RuleDef;
  cfg: RuleConfig;
  /** Trigger event (event rules). */
  event: EventRow;
  now: Date;
};

export type SweepHit = {
  /** unique per object and occasion: the same hit never makes a second run */
  key: string;
  entity?: { type: string; id: string };
  contactId?: string | null;
  data?: Record<string, unknown>;
};

export type SweepContext = { rule: RuleDef; cfg: RuleConfig; now: Date };

export type RuleDef = {
  key: string;
  title: string;
  business: Business | null;
  /** Trigger events. */
  on?: AnyEventName[];
  /** Rule-level collector (no catalog event exists for this moment): returns objects due now, limited by age. */
  sweep?: (ctx: SweepContext) => Promise<SweepHit[]>;
  /** Execute one hit of the sweep. */
  runHit?: (ctx: SweepContext, hit: SweepHit) => Promise<RunOutcome>;
  defaultLevel: RuleLevel;
  maxLevel: RuleLevel;
  /** Words for the UI: «канал», «согласие маркетинг», «ИИ». */
  requires?: string[];
  defaultParams?: Record<string, unknown>;
  /** Legacy source of params and on/off (settings.rules / automations); the rule starts in legacy mode. */
  legacy?: LegacyKey;
  /** Events older than this are not acted on (worker was down longer): no run at all. Default 3 days. */
  staleAfterMin?: number;
  /** События — явная просьба человека (кнопка): правило выполняется, даже когда оно выключено в настройках. */
  runsWhenDisabled?: string[];
  /** Narrow the trigger (e.g. only order.stage_changed → measure). Returning false = no run. */
  match?: (ev: EventRow) => boolean;
  /** Natural idempotency key of a run; default `${key}:event:${event.id}`. */
  idempotencyKey?: (ev: EventRow) => string;
  run?: (ctx: RuleContext) => Promise<RunOutcome>;
};

const g = globalThis as unknown as { __gpEngineRules?: Map<string, RuleDef> };
const registry = () => (g.__gpEngineRules ??= new Map());

/** Register a rule (idempotent by key: HMR or a second import replaces the definition). */
export function defineRule(def: RuleDef): RuleDef {
  if (def.defaultLevel > def.maxLevel) throw new Error(`rule ${def.key}: defaultLevel above maxLevel`);
  registry().set(def.key, def);
  return def;
}
export const allRules = () => [...registry().values()];
export const getRule = (key: string) => registry().get(key);
export const rulesFor = (eventName: string) => allRules().filter((r) => r.on?.includes(eventName as AnyEventName));

const RULES_KEYS = ["new_lead", "measure_reminder", "quote_followup", "no_show", "debt"] as const;

/** Write on/off and legacy params back to the legacy source, so /settings and «Автопилот» never disagree. */
async function writeLegacy(key: LegacyKey, patch: { enabled?: boolean; params?: Record<string, unknown> }) {
  if ((RULES_KEYS as readonly string[]).includes(key)) {
    const all = await getSetting("rules");
    const k = key as (typeof RULES_KEYS)[number];
    const cur = all[k];
    const p = patch.params ?? {};
    await setSetting("rules", { ...all, [k]: {
      ...cur, ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      ...(typeof p.offsetMin === "number" ? { offsetMin: p.offsetMin } : {}), ...(typeof p.text === "string" ? { text: p.text } : {}),
    } });
    return;
  }
  const p = patch.params ?? {};
  const set = {
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(typeof p.text === "string" ? { text: p.text } : {}), ...(p.param !== undefined ? { param: String(p.param) } : {}),
  };
  if (Object.keys(set).length) await db().update(schema.automations).set(set).where(eq(schema.automations.key, key));
}

const clampLevel = (n: number, max: RuleLevel) => Math.max(0, Math.min(max, Math.trunc(n))) as RuleLevel;

/** Legacy params (adapter for the transition period: /settings keeps editing settings.rules and the automations table). */
async function legacyParams(key: LegacyKey): Promise<{ enabled: boolean; params: Record<string, unknown> } | null> {
  if ((RULES_KEYS as readonly string[]).includes(key)) {
    const cfg = (await getSetting("rules"))[key as (typeof RULES_KEYS)[number]];
    return cfg ? { enabled: cfg.enabled, params: { offsetMin: cfg.offsetMin, text: cfg.text } } : null;
  }
  const [a] = await db().select().from(schema.automations).where(eq(schema.automations.key, key));
  if (!a) return null;
  return { enabled: a.enabled, params: { param: a.param, text: a.text, channel: a.channel, name: a.name, business: a.business } };
}

/**
 * Seed `automation_rules` for every defined rule: one-time migration of `settings.rules` / `automations` values into `params`
 * (existing rows are never overwritten). Migrated rules start with `engine = false` (legacy keeps running); engine-only rules
 * start with `engine = true`.
 */
export async function ensureEngineRules(): Promise<number> {
  let created = 0;
  for (const r of allRules()) {
    const legacy = r.legacy ? await legacyParams(r.legacy) : null;
    const [row] = await db().insert(schema.automationRules).values({
      key: r.key, business: "", enabled: legacy?.enabled ?? true, level: r.defaultLevel,
      params: { ...(r.defaultParams ?? {}), ...(legacy?.params ?? {}) }, engine: !r.legacy,
    }).onConflictDoNothing().returning({ key: schema.automationRules.key });
    if (row) created++;
  }
  return created;
}

async function row(key: string): Promise<AutomationRuleRow | undefined> {
  const [r] = await db().select().from(schema.automationRules).where(and(eq(schema.automationRules.key, key), eq(schema.automationRules.business, "")));
  return r;
}

/**
 * Effective configuration. While a rule has a legacy source, `enabled` and the legacy params (offset, text, hours) are read live
 * from it, so /settings keeps working; engine-only params come from the row.
 */
export async function ruleConfig(key: string): Promise<RuleConfig> {
  const def = getRule(key);
  if (!def) throw new Error(`unknown rule ${key}`);
  const r = await row(key);
  const legacy = def.legacy ? await legacyParams(def.legacy) : null;
  return {
    key,
    // a rule with a legacy source is switched on/off there (adapter of the transition period); updateRule writes both
    enabled: legacy ? legacy.enabled : r?.enabled ?? true,
    level: clampLevel(r?.level ?? def.defaultLevel, def.maxLevel),
    params: { ...(def.defaultParams ?? {}), ...(r?.params ?? {}), ...(legacy?.params ?? {}) },
    engine: r?.engine ?? !def.legacy,
  };
}

/** Switch one rule between legacy and engine. Returns the previous value. */
export async function setRuleEngine(key: string, on: boolean, updatedBy?: string | null): Promise<boolean> {
  const def = getRule(key);
  if (!def) throw new Error(`unknown rule ${key}`);
  await ensureEngineRules();
  const before = (await row(key))?.engine ?? false;
  await db().update(schema.automationRules).set({ engine: on, updatedBy: updatedBy ?? null, updatedAt: new Date() })
    .where(and(eq(schema.automationRules.key, key), eq(schema.automationRules.business, "")));
  return before;
}

/** Change level / enabled / params of a rule (for 2C «Автопилот»). Level is capped by maxLevel. */
export async function updateRule(key: string, patch: { enabled?: boolean; level?: number; params?: Record<string, unknown> }, updatedBy?: string | null) {
  const def = getRule(key);
  if (!def) throw new Error(`unknown rule ${key}`);
  await ensureEngineRules();
  const cur = await row(key);
  if (def.legacy && (patch.enabled !== undefined || patch.params)) await writeLegacy(def.legacy, patch);
  await db().update(schema.automationRules).set({
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.level !== undefined ? { level: clampLevel(patch.level, def.maxLevel) } : {}),
    ...(patch.params ? { params: { ...(cur?.params ?? {}), ...patch.params } } : {}),
    updatedBy: updatedBy ?? null, updatedAt: new Date(),
  }).where(and(eq(schema.automationRules.key, key), eq(schema.automationRules.business, "")));
  return ruleConfig(key);
}

export { LEGACY_RULE_KEYS };
