/**
 * AI configuration: encrypted API key (C4), «⏸ Пауза ИИ», monthly budget, per-agent settings.
 * The key is entered only by the owner on «Автопилот → ИИ и бюджет», stored with `encrypt()` (AES-256-GCM, key derived
 * from ENCRYPTION_KEY / AUTH_SECRET) plus a `kid` fingerprint; it never leaves the server. `ANTHROPIC_API_KEY` in the
 * environment still works as a fallback (servers configured before wave 3).
 */
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, schema } from "../db";
import type { AgentSetting, AiConfig } from "../db/schema";
import { encrypt, decrypt } from "../crypto";
import { env } from "../env";
import { withTx, mutate, type Actor } from "../mutate";
import { resetModelClient } from "./client";

export const DEFAULT_CONFIG: Omit<AiConfig, "updatedAt"> & { updatedAt: Date | null } = {
  id: 1, keyCipher: null, keyKid: null, keyHint: null, keySetBy: null, keySetAt: null, paused: false,
  monthlyCents: 2000, alertPercent: 80, allowSpecialCategory: false, updatedBy: null, updatedAt: null,
};

/** Fingerprint of the encryption key (not of the API key). */
export function currentKid(): string {
  const raw = env().ENCRYPTION_KEY ?? env().AUTH_SECRET;
  return `k1:${createHash("sha256").update(`kid:${raw}`).digest("hex").slice(0, 8)}`;
}

export async function getAiConfig(): Promise<typeof DEFAULT_CONFIG> {
  const [row] = await db().select().from(schema.aiConfig).where(eq(schema.aiConfig.id, 1));
  return row ?? DEFAULT_CONFIG;
}

export type KeySource = "settings" | "env" | null;
export type KeyState = { key: string | null; source: KeySource; unreadable: boolean };

/** Resolve the API key: stored (decrypted) first, then the environment. */
export async function resolveApiKey(cfg?: typeof DEFAULT_CONFIG): Promise<KeyState> {
  const c = cfg ?? (await getAiConfig());
  if (c.keyCipher) {
    try {
      if (c.keyKid && c.keyKid !== currentKid()) throw new Error("kid");
      return { key: decrypt(c.keyCipher), source: "settings", unreadable: false };
    } catch {
      const e = env().ANTHROPIC_API_KEY;
      return { key: e ?? null, source: e ? "env" : null, unreadable: true };
    }
  }
  const e = env().ANTHROPIC_API_KEY;
  return { key: e ?? null, source: e ? "env" : null, unreadable: false };
}

async function upsertConfig(patch: Partial<typeof schema.aiConfig.$inferInsert>) {
  await db().insert(schema.aiConfig).values({ id: 1, ...patch, updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.aiConfig.id, set: { ...patch, updatedAt: new Date() } });
}

const actorUser = (a: Actor) => (a.kind === "user" ? a.id ?? null : null);

/** Save the key (owner only — the caller checks `can(session, "ai.settings")`). The audit row has only «…last4». */
export async function setApiKey(raw: string, actor: Actor): Promise<{ hint: string }> {
  const key = raw.trim();
  if (!/^sk-ant-[A-Za-z0-9_-]{10,}$/.test(key)) throw new Error("Это не похоже на ключ Anthropic: он начинается с «sk-ant-».");
  const hint = key.slice(-4);
  const before = await getAiConfig();
  await upsertConfig({ keyCipher: encrypt(key), keyKid: currentKid(), keyHint: hint, keySetBy: actorUser(actor), keySetAt: new Date(), updatedBy: actorUser(actor) });
  resetModelClient();
  await withTx((tx) => mutate(tx, { entityType: "ai_config", entityId: "1", actor, changes: { apiKey: [before.keyHint ? `…${before.keyHint}` : null, `…${hint}`] } }));
  return { hint };
}

export async function clearApiKey(actor: Actor): Promise<void> {
  const before = await getAiConfig();
  await upsertConfig({ keyCipher: null, keyKid: null, keyHint: null, keySetBy: actorUser(actor), keySetAt: new Date(), updatedBy: actorUser(actor) });
  resetModelClient();
  await withTx((tx) => mutate(tx, { entityType: "ai_config", entityId: "1", actor, changes: { apiKey: [before.keyHint ? `…${before.keyHint}` : null, null] } }));
}

export async function updateAiConfig(patch: { paused?: boolean; monthlyCents?: number; alertPercent?: number }, actor: Actor): Promise<void> {
  const before = await getAiConfig();
  const clean: typeof patch = {};
  if (patch.paused !== undefined) clean.paused = patch.paused;
  if (patch.monthlyCents !== undefined) {
    if (!Number.isInteger(patch.monthlyCents) || patch.monthlyCents < 0 || patch.monthlyCents > 1_000_000) throw new Error("Лимит — целое число евро от 0 до 10 000.");
    clean.monthlyCents = patch.monthlyCents;
  }
  if (patch.alertPercent !== undefined) clean.alertPercent = Math.min(100, Math.max(10, Math.round(patch.alertPercent)));
  await upsertConfig({ ...clean, updatedBy: actorUser(actor) });
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [k, v] of Object.entries(clean)) if ((before as Record<string, unknown>)[k] !== v) changes[k] = [(before as Record<string, unknown>)[k], v];
  if (Object.keys(changes).length) await withTx((tx) => mutate(tx, { entityType: "ai_config", entityId: "1", actor, changes }));
}

// ------------------------------------------------------------------ per-agent settings

export async function agentSetting(key: string): Promise<AgentSetting | null> {
  const [row] = await db().select().from(schema.agentSettings).where(eq(schema.agentSettings.agentKey, key));
  return row ?? null;
}

export async function allAgentSettings(): Promise<Map<string, AgentSetting>> {
  const rows = await db().select().from(schema.agentSettings);
  return new Map(rows.map((r) => [r.agentKey, r]));
}

export async function updateAgentSetting(
  key: string,
  patch: { enabled?: boolean; model?: "fast" | "main"; monthlyCents?: number | null; extraInstructions?: string | null },
  actor: Actor,
): Promise<void> {
  const before = await agentSetting(key);
  const extra = patch.extraInstructions === undefined ? undefined : (patch.extraInstructions ?? "").trim().slice(0, 1000) || null;
  const set = {
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    ...(patch.model ? { model: patch.model } : {}),
    ...(patch.monthlyCents !== undefined ? { monthlyCents: patch.monthlyCents } : {}),
    ...(extra !== undefined ? { extraInstructions: extra } : {}),
    updatedBy: actorUser(actor), updatedAt: new Date(),
  };
  await db().insert(schema.agentSettings).values({ agentKey: key, ...set }).onConflictDoUpdate({ target: schema.agentSettings.agentKey, set });
  const changes: Record<string, [unknown, unknown]> = {};
  for (const k of ["enabled", "model", "monthlyCents", "extraInstructions"] as const) {
    if (k in set && (before?.[k] ?? null) !== (set as Record<string, unknown>)[k]) changes[k] = [before?.[k] ?? null, (set as Record<string, unknown>)[k]];
  }
  if (Object.keys(changes).length) await withTx((tx) => mutate(tx, { entityType: "agent_settings", entityId: key, actor, changes }));
}

// ------------------------------------------------------------------ status

export type AiStatus = {
  /** A usable key exists (stored or env). */
  connected: boolean;
  source: KeySource;
  hint: string | null;
  unreadable: boolean;
  paused: boolean;
  monthlyCents: number;
  alertPercent: number;
  spentMonthCents: number;
  spentTodayCents: number;
  /** 0..100+ */
  usedPercent: number;
  /** Ready to call a model right now (key, not paused, budget left). */
  ready: boolean;
};

export async function aiStatus(now = new Date()): Promise<AiStatus> {
  const cfg = await getAiConfig();
  const k = await resolveApiKey(cfg);
  const { month, today } = await spentCents(now);
  const usedPercent = cfg.monthlyCents > 0 ? Math.round((month / cfg.monthlyCents) * 1000) / 10 : month > 0 ? 100 : 0;
  return {
    connected: !!k.key, source: k.source, hint: k.source === "settings" ? cfg.keyHint : k.key ? k.key.slice(-4) : null, unreadable: k.unreadable,
    paused: cfg.paused, monthlyCents: cfg.monthlyCents, alertPercent: cfg.alertPercent,
    spentMonthCents: month, spentTodayCents: today, usedPercent,
    ready: !!k.key && !cfg.paused && month < cfg.monthlyCents,
  };
}

/** Can a model be called right now? (for UI: «Пусть сделает ИИ», AISuggestion). */
export async function aiReady(): Promise<boolean> {
  return (await aiStatus()).ready;
}

/** Riga month / day boundaries. */
function rigaStarts(now: Date) {
  const tz = env().TZ_BUSINESS;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return { monthStart: `${parts.slice(0, 7)}-01`, dayStart: parts, tz };
}

/** Money spent on model calls (succeeded and failed calls both cost). */
export async function spentCents(now = new Date(), agentKey?: string): Promise<{ month: number; today: number }> {
  const { monthStart, dayStart, tz } = rigaStarts(now);
  const rows = (await db().execute(sql`
    select
      coalesce(sum(cost_cents) filter (where created_at >= (${monthStart}::date)::timestamp at time zone ${tz}), 0)::float8 as month,
      coalesce(sum(cost_cents) filter (where created_at >= (${dayStart}::date)::timestamp at time zone ${tz}), 0)::float8 as today
    from ai_runs where mode = 'ai' and cost_cents is not null ${agentKey ? sql`and agent_key = ${agentKey}` : sql``}
      and created_at >= (${monthStart}::date)::timestamp at time zone ${tz}`)) as unknown as { month: number; today: number }[];
  return { month: Number(rows[0]?.month ?? 0), today: Number(rows[0]?.today ?? 0) };
}
