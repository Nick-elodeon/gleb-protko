/**
 * Rule switch «legacy → engine» (ROADMAP 2A: rules move one by one, legacy stays silent after the switch).
 * Kept free of other engine imports: legacy handlers (crm/rules.ts, crm/automations.ts, crm/service.ts) call it, and the
 * engine modules import those handlers — no cycle.
 *
 * The table `automation_rules` arrives with migration 0006. Until it exists (old databases, other packages' test databases)
 * every rule is legacy: `engineOwns()` returns false instead of throwing.
 */
import { and, eq, sql } from "drizzle-orm";
import { db, schema } from "../db";

const missingTable = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "42P01" || err?.cause?.code === "42P01";
};

/** True when the engine executes this rule (and the legacy handler must do nothing). */
export async function engineOwns(key: string, business: string = ""): Promise<boolean> {
  try {
    const [r] = await db().select({ engine: schema.automationRules.engine }).from(schema.automationRules)
      .where(and(eq(schema.automationRules.key, key), eq(schema.automationRules.business, business)));
    return Boolean(r?.engine);
  } catch (e) {
    if (missingTable(e)) return false;
    throw e;
  }
}

/** Does the engine schema exist in this database? (0006 applied / pushed) */
export async function engineReady(): Promise<boolean> {
  try {
    await db().execute(sql`select 1 from automation_rules limit 1`);
    return true;
  } catch (e) {
    if (missingTable(e)) return false;
    throw e;
  }
}

/** Legacy key (settings.rules key or automations.key) → engine rule key (SPEC §6). */
export const LEGACY_RULE_KEYS = {
  // settings.rules
  new_lead: "crm.new_lead",
  measure_reminder: "hs.measure_reminder",
  quote_followup: "hs.quote_followup",
  no_show: "polar.no_show",
  debt: "money.debt_reminder",
  // automations (key)
  reminder_24h: "polar.reminder_24h",
  after_visit: "polar.after_visit",
  winback_30: "polar.winback",
  lead_reply: "hs.lead_reply",
  clean_again: "hs.clean_again",
  // legacy bus handlers without a settings entry
  booking_confirm: "polar.booking_confirm",
  close_by_ref: "crm.close_by_ref",
} as const;
export type LegacyKey = keyof typeof LEGACY_RULE_KEYS;

/** The legacy handler of `legacyKey` must stay silent (the engine owns the rule). */
export const legacySilenced = (legacyKey: LegacyKey) => engineOwns(LEGACY_RULE_KEYS[legacyKey]);
