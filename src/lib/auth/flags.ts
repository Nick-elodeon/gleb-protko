import { sql } from "drizzle-orm";
import { db } from "../db";

/**
 * Feature flags (settings key `features`, global): screens that exist in code but are hidden until their wave ships.
 * Cached for 60 s per process. Unknown keys are off.
 */
export const FEATURE_DEFAULTS: Record<string, boolean> = {
  /** «Решения» in the menu (wave 1C turns it on). */
  "nav.decisions": true,
  /** «Автопилот» in the menu (wave 2C). */
  "nav.autopilot": true,
};

const TTL_MS = 60_000;
const g = globalThis as unknown as { __gpFeatures?: { at: number; value: Record<string, boolean> } };

export async function loadFeatureFlags(): Promise<Record<string, boolean>> {
  const hit = g.__gpFeatures;
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  let stored: Record<string, unknown> = {};
  try {
    const rows = (await db().execute(sql`select value from settings where key = 'features' and business is null limit 1`)) as unknown as { value: unknown }[];
    if (rows[0]?.value && typeof rows[0].value === "object") stored = rows[0].value as Record<string, unknown>;
  } catch { /* table missing during first migration: defaults */ }
  const value = { ...FEATURE_DEFAULTS };
  for (const [k, v] of Object.entries(stored)) if (typeof v === "boolean") value[k] = v;
  g.__gpFeatures = { at: Date.now(), value };
  return value;
}

/** Turn a feature on/off (owner settings, scripts, tests). */
export async function setFeatureFlag(key: string, on: boolean): Promise<void> {
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values ('features', null, ${JSON.stringify({ [key]: on })}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = settings.value || excluded.value, updated_at = now()`);
  clearFeatureFlagCache();
}

export function clearFeatureFlagCache() {
  g.__gpFeatures = undefined;
}
