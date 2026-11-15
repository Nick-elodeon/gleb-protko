/**
 * AI configuration: encrypted API key (C4), «⏸ Пауза ИИ», monthly budget, per-agent settings.
 * The key is entered only by the owner on «Автопилот → ИИ и бюджет», stored with `encrypt()` (AES-256-GCM, key derived
 * from ENCRYPTION_KEY / AUTH_SECRET) plus a `kid` fingerprint; it never leaves the server. `ANTHROPIC_API_KEY` in the
 * environment still works as a fallback (servers configured before wave 3).
 */
import { createHash } from "node:crypto";
import { eq, sql, type SQL } from "drizzle-orm";
import { db, schema } from "../db";
import type { AgentSetting, AiConfig } from "../db/schema";
import { encrypt, decrypt } from "../crypto";
import { env } from "../env";
import { withTx, mutate, type Actor } from "../mutate";
import { resetModelClient } from "./client";
import type { Provider } from "./pricing";

export const DEFAULT_CONFIG: Omit<AiConfig, "updatedAt"> & { updatedAt: Date | null } = {
  id: 1, keyCipher: null, keyKid: null, keyHint: null, keySetBy: null, keySetAt: null, paused: false,
  monthlyCents: 2000, alertPercent: 80, allowSpecialCategory: false, updatedBy: null, updatedAt: null,
  geminiKeyCipher: null, geminiKeyKid: null, geminiKeyHint: null, geminiKeySetBy: null, geminiKeySetAt: null,
  geminiTextModel: "gemini-3.8-flash", geminiImageModel: "gemini-3.1-flash-lite-image", geminiAudioModel: "gemini-3.8-flash",
  maxImagesPerPost: 4, maxImagesPerDay: 20, maxVoicePerHour: 20,
};

/** Fingerprint of the encryption key (not of the API key). */
export function currentKid(): string {
  const raw = env().ENCRYPTION_KEY ?? env().AUTH_SECRET;
  return `k1:${createHash("sha256").update(`kid:${raw}`).digest("hex").slice(0, 8)}`;
}

/** A connection to read with: `db()` or an open transaction (review 5A: reads inside the budget lock must use the tx). */
export type DbReader = Pick<ReturnType<typeof db>, "select">;

export async function getAiConfig(x?: DbReader): Promise<typeof DEFAULT_CONFIG> {
  const [row] = await (x ?? db()).select().from(schema.aiConfig).where(eq(schema.aiConfig.id, 1));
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

/** Key of any provider (Anthropic: `resolveApiKey`; Gemini: stored, then `GEMINI_API_KEY`). */
export async function resolveProviderKey(provider: Provider, cfg?: typeof DEFAULT_CONFIG): Promise<KeyState> {
  const c = cfg ?? (await getAiConfig());
  if (provider === "anthropic") return resolveApiKey(c);
  const e = env().GEMINI_API_KEY;
  if (c.geminiKeyCipher) {
    try {
      if (c.geminiKeyKid && c.geminiKeyKid !== currentKid()) throw new Error("kid");
      return { key: decrypt(c.geminiKeyCipher), source: "settings", unreadable: false };
    } catch {
      return { key: e ?? null, source: e ? "env" : null, unreadable: true };
    }
  }
  return { key: e ?? null, source: e ? "env" : null, unreadable: false };
}

/** Google AI Studio keys: «AIza» + 35 characters. */
export const GEMINI_KEY_RE = /^AIza[0-9A-Za-z_-]{30,60}$/;

/** Save the Gemini key (owner + step-up in the action). Same rules as the Anthropic key: encrypted, audit «…last4». */
export async function setGeminiKey(raw: string, actor: Actor): Promise<{ hint: string }> {
  const key = raw.trim();
  if (!GEMINI_KEY_RE.test(key)) throw new Error("Это не похоже на ключ Gemini: он начинается с «AIza» (Google AI Studio → API keys).");
  const hint = key.slice(-4);
  const before = await getAiConfig();
  await upsertConfig({ geminiKeyCipher: encrypt(key), geminiKeyKid: currentKid(), geminiKeyHint: hint, geminiKeySetBy: actorUser(actor), geminiKeySetAt: new Date(), updatedBy: actorUser(actor) });
  await withTx((tx) => mutate(tx, { entityType: "ai_config", entityId: "1", actor, changes: { geminiKey: [before.geminiKeyHint ? `…${before.geminiKeyHint}` : null, `…${hint}`] } }));
  return { hint };
}

export async function clearGeminiKey(actor: Actor): Promise<void> {
  const before = await getAiConfig();
  await upsertConfig({ geminiKeyCipher: null, geminiKeyKid: null, geminiKeyHint: null, geminiKeySetBy: actorUser(actor), geminiKeySetAt: new Date(), updatedBy: actorUser(actor) });
  await withTx((tx) => mutate(tx, { entityType: "ai_config", entityId: "1", actor, changes: { geminiKey: [before.geminiKeyHint ? `…${before.geminiKeyHint}` : null, null] } }));
}

export type GeminiSettingsPatch = {
  geminiTextModel?: string; geminiImageModel?: string; geminiAudioModel?: string;
  maxImagesPerPost?: number; maxImagesPerDay?: number; maxVoicePerHour?: number;
};
const GEMINI_MODEL_RE = /^gemini-[a-z0-9][a-z0-9.\-]{1,60}$/;

/** Models and limits of Gemini (owner). */
export async function updateGeminiSettings(patch: GeminiSettingsPatch, actor: Actor): Promise<void> {
  const before = await getAiConfig();
  const clean: GeminiSettingsPatch = {};
  for (const k of ["geminiTextModel", "geminiImageModel", "geminiAudioModel"] as const) {
    const v = patch[k];
    if (v === undefined) continue;
    const m = v.trim();
    if (!GEMINI_MODEL_RE.test(m)) throw new Error("Модель Gemini — имя вида «gemini-3.1-flash-lite-image».");
    clean[k] = m;
  }
  const lim = (k: "maxImagesPerPost" | "maxImagesPerDay" | "maxVoicePerHour", max: number, label: string) => {
    const v = patch[k];
    if (v === undefined) return;
    if (!Number.isInteger(v) || v < 0 || v > max) throw new Error(`${label} — целое число от 0 до ${max}.`);
    clean[k] = v;
  };
  lim("maxImagesPerPost", 20, "Картинок на пост");
  lim("maxImagesPerDay", 500, "Картинок в день");
  lim("maxVoicePerHour", 200, "Голосовых в час");
  if (!Object.keys(clean).length) return;
  await upsertConfig({ ...clean, updatedBy: actorUser(actor) });
  const changes: Record<string, [unknown, unknown]> = {};
  for (const [k, v] of Object.entries(clean)) if ((before as Record<string, unknown>)[k] !== v) changes[k] = [(before as Record<string, unknown>)[k], v];
  if (Object.keys(changes).length) await withTx((tx) => mutate(tx, { entityType: "ai_config", entityId: "1", actor, changes }));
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

export async function agentSetting(key: string, x?: DbReader): Promise<AgentSetting | null> {
  const [row] = await (x ?? db()).select().from(schema.agentSettings).where(eq(schema.agentSettings.agentKey, key));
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
  /** Wave 5: the second provider (images, voice, JSON text). The fields above are about Anthropic. */
  gemini?: GeminiStatus;
};

export type GeminiStatus = {
  connected: boolean; source: KeySource; hint: string | null; unreadable: boolean; keySetAt: string | null;
  textModel: string; imageModel: string; audioModel: string;
  maxImagesPerPost: number; maxImagesPerDay: number; maxVoicePerHour: number;
  imagesToday: number; spentMonthCents: number;
};

export async function aiStatus(now = new Date()): Promise<AiStatus> {
  const cfg = await getAiConfig();
  const k = await resolveApiKey(cfg);
  const { month, today } = await spentCents(now);
  const gk = await resolveProviderKey("gemini", cfg);
  const g = await providerUsage(now);
  const usedPercent = cfg.monthlyCents > 0 ? Math.round((month / cfg.monthlyCents) * 1000) / 10 : month > 0 ? 100 : 0;
  return {
    connected: !!k.key, source: k.source, hint: k.source === "settings" ? cfg.keyHint : k.key ? k.key.slice(-4) : null, unreadable: k.unreadable,
    paused: cfg.paused, monthlyCents: cfg.monthlyCents, alertPercent: cfg.alertPercent,
    spentMonthCents: month, spentTodayCents: today, usedPercent,
    ready: !!k.key && !cfg.paused && month < cfg.monthlyCents,
    gemini: {
      connected: !!gk.key, source: gk.source, hint: gk.source === "settings" ? cfg.geminiKeyHint : gk.key ? gk.key.slice(-4) : null, unreadable: gk.unreadable,
      keySetAt: cfg.geminiKeySetAt ? cfg.geminiKeySetAt.toISOString() : null,
      textModel: cfg.geminiTextModel, imageModel: cfg.geminiImageModel, audioModel: cfg.geminiAudioModel,
      maxImagesPerPost: cfg.maxImagesPerPost, maxImagesPerDay: cfg.maxImagesPerDay, maxVoicePerHour: cfg.maxVoicePerHour,
      imagesToday: g.imagesToday, spentMonthCents: g.geminiMonthCents,
    },
  };
}

/** Gemini spend this month and images generated today (Riga). */
export async function providerUsage(now = new Date()): Promise<{ imagesToday: number; geminiMonthCents: number }> {
  const { monthStart, dayStart, tz } = rigaStarts(now);
  const rows = (await db().execute(sql`
    select
      coalesce(sum(coalesce((units->>'images')::int, 0)) filter (where modality = 'image' and (status = 'succeeded' or (status = 'running' and created_at > now() - make_interval(mins => ${RESERVATION_TTL_MINUTES}))) and created_at >= (${dayStart}::date)::timestamp at time zone ${tz}), 0)::int as images,
      coalesce(sum(cost_cents), 0)::float8 as cents
    from ai_runs where mode = 'ai' and provider = 'gemini' and created_at >= (${monthStart}::date)::timestamp at time zone ${tz}`)) as unknown as { images: number; cents: number }[];
  return { imagesToday: Number(rows[0]?.images ?? 0), geminiMonthCents: Number(rows[0]?.cents ?? 0) };
}

/** Can a model be called right now? (for UI: «Пусть сделает ИИ», AISuggestion). */
export async function aiReady(): Promise<boolean> {
  return (await aiStatus()).ready;
}

/** Riga month / day boundaries. */
export function rigaStarts(now: Date) {
  const tz = env().TZ_BUSINESS;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  return { monthStart: `${parts.slice(0, 7)}-01`, dayStart: parts, tz };
}

/** How long a reservation of a running call counts (a crashed process must not hold the budget forever). */
export const RESERVATION_TTL_MINUTES = 15;

type Exec = { execute: (q: SQL) => PromiseLike<unknown> };

/**
 * Money spent on model calls (succeeded and failed calls both cost) plus the reservations of calls that are running
 * right now (wave 5: the worst-case estimate is reserved before the request, so parallel calls cannot overspend).
 */
export async function spentCents(now = new Date(), agentKey?: string, exec?: Exec): Promise<{ month: number; today: number }> {
  const { monthStart, dayStart, tz } = rigaStarts(now);
  const x = exec ?? db();
  const rows = (await x.execute(sql`
    with r as (
      select created_at, coalesce(cost_cents,
        case when status in ('queued', 'running') and created_at > now() - make_interval(mins => ${RESERVATION_TTL_MINUTES}) then reserved_cents end) as c
      from ai_runs where mode = 'ai' ${agentKey ? sql`and agent_key = ${agentKey}` : sql``}
        and created_at >= (${monthStart}::date)::timestamp at time zone ${tz})
    select
      coalesce(sum(c), 0)::float8 as month,
      coalesce(sum(c) filter (where created_at >= (${dayStart}::date)::timestamp at time zone ${tz}), 0)::float8 as today
    from r where c is not null`)) as unknown as { month: number; today: number }[];
  return { month: Number(rows[0]?.month ?? 0), today: Number(rows[0]?.today ?? 0) };
}
