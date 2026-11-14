import { sql } from "drizzle-orm";
import { db } from "./db";
import { SETTINGS_DEFAULTS, type SettingKey, type SettingsMap } from "./settings-defaults";

export type { SettingKey, SettingsMap } from "./settings-defaults";
export { SETTINGS_DEFAULTS } from "./settings-defaults";

const TTL_MS = 30_000;
type Entry = { at: number; value: unknown };
const g = globalThis as unknown as { __gpSettingsCache?: Map<string, Entry> };
const cache = () => (g.__gpSettingsCache ??= new Map());
const ck = (key: string, business: string | null) => `${key}\u0000${business ?? ""}`;

const isPlain = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Stored object values are layered over defaults (so a newly added field still has its default); arrays and scalars replace. */
function merge(def: unknown, stored: unknown): unknown {
  if (isPlain(def) && isPlain(stored)) {
    const out: Record<string, unknown> = { ...def };
    for (const [k, v] of Object.entries(stored)) out[k] = k in def ? merge(def[k], v) : v;
    return out;
  }
  return stored === undefined ? def : stored;
}

/** Read a setting: DB override (cached for 30 s) layered over the default from settings-defaults.ts. Type follows the key. */
export async function getSetting<K extends SettingKey>(key: K, business: string | null = null): Promise<SettingsMap[K]> {
  const hit = cache().get(ck(key, business));
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value as SettingsMap[K];
  const rows = (await db().execute(
    sql`select value from settings where key = ${key} and coalesce(business, '') = ${business ?? ""} limit 1`,
  )) as unknown as { value: unknown }[];
  const value = rows.length ? merge(SETTINGS_DEFAULTS[key], rows[0].value) : structuredClone(SETTINGS_DEFAULTS[key]);
  cache().set(ck(key, business), { at: Date.now(), value });
  return value as SettingsMap[K];
}

/** Write (upsert) a setting and drop the cache entry. */
export async function setSetting<K extends SettingKey>(key: K, value: SettingsMap[K], business: string | null = null): Promise<void> {
  await db().execute(sql`
    insert into settings (key, business, value, updated_at) values (${key}, ${business}, ${JSON.stringify(value)}::jsonb, now())
    on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
  cache().delete(ck(key, business));
}

/** Remove an override (back to the default). */
export async function resetSetting(key: SettingKey, business: string | null = null): Promise<void> {
  await db().execute(sql`delete from settings where key = ${key} and coalesce(business, '') = ${business ?? ""}`);
  cache().delete(ck(key, business));
}

/** For tests and after bulk changes. */
export function clearSettingsCache() {
  cache().clear();
}
