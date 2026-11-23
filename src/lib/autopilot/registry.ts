/**
 * Реестр процессов Автопилота для экрана (SPEC §3.16). Читает настройки из `automation_rules` пакета 2A, если таблица есть;
 * без неё (старая база до миграции 0006) — адаптер: уровни из `settings` (`autopilot.levels`), включённость и тексты из текущих
 * `settings.rules` и `automations`. Список процессов и слова — `catalog.ts`; правила движка, которых в каталоге нет, показываются
 * тоже (название = ключ), чтобы ничего не работало невидимо.
 *
 * Запись уровня: `setProcessLevel()` — только владелец (`can(rule.level.change)` проверяет вызывающий), уровень выше потолка не принимается.
 */
import { eq, gte, sql } from "drizzle-orm";
import { db, schema } from "../db";
import { getSetting } from "../settings";
import { aiReady } from "../ai";
import { channelConfigured, mailboxBusinesses } from "../crm/channels";
import { CATALOG, catalogByKey, type ProcessMeta } from "./catalog";
import { clampLevel, effectiveLevel, type Effective, type Level } from "./levels";
import { getPause } from "./pause";

const missingTable = (e: unknown) => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err?.code === "42P01" || err?.cause?.code === "42P01";
};

export async function engineTablesReady(): Promise<boolean> {
  try { await db().execute(sql`select 1 from automation_rules limit 1`); return true; } catch (e) { if (missingTable(e)) return false; throw e; }
}

export type RunStats = { runs: number; succeeded: number; skipped: number; failed: number; cancelled: number; waiting: number };
export type ProcessView = ProcessMeta & {
  level: Level;
  enabled: boolean;
  effective: Effective;
  locked: Level[];
  stats30d: RunStats;
  source: "engine" | "legacy";
  /** Из текущего правила/автосообщения: смещение/параметр словами, если есть. */
  params: Record<string, unknown>;
};

const emptyStats = (): RunStats => ({ runs: 0, succeeded: 0, skipped: 0, failed: 0, cancelled: 0, waiting: 0 });

/** Старые источники: что включено и какой текст. */
async function legacySnapshot() {
  const [rules, autos] = await Promise.all([getSetting("rules"), db().select().from(schema.automations)]);
  return { rules, autos: new Map(autos.map((a) => [a.key, a])) };
}

async function levelOverrides(): Promise<Record<string, number>> {
  const rows = (await db().execute(sql`select value from settings where key = 'autopilot.levels' and coalesce(business, '') = '' limit 1`)) as unknown as { value: Record<string, number> }[];
  return rows[0]?.value ?? {};
}

export async function listProcesses(now = new Date()): Promise<ProcessView[]> {
  const ready = await engineTablesReady();
  const aiOn = await aiReady();
  const [legacy, overrides, pause] = await Promise.all([legacySnapshot(), ready ? Promise.resolve({} as Record<string, number>) : levelOverrides(), getPause(now)]);
  const rows = ready ? await db().select().from(schema.automationRules).where(eq(schema.automationRules.business, "")) : [];
  const byKey = new Map(rows.map((r) => [r.key, r]));
  const stats = new Map<string, RunStats>();
  if (ready) {
    const since = new Date(now.getTime() - 30 * 86_400_000);
    const rr = await db().select({ k: schema.automationRuns.ruleKey, s: schema.automationRuns.status, n: sql<number>`count(*)::int` }).from(schema.automationRuns)
      .where(gte(schema.automationRuns.startedAt, since)).groupBy(schema.automationRuns.ruleKey, schema.automationRuns.status);
    for (const r of rr) {
      const st = stats.get(r.k) ?? emptyStats();
      st.runs += r.n;
      if (r.s === "succeeded") st.succeeded += r.n; else if (r.s === "skipped") st.skipped += r.n; else if (r.s === "failed") st.failed += r.n;
      else if (r.s === "cancelled") st.cancelled += r.n; else if (r.s === "waiting" || r.s === "pending" || r.s === "running") st.waiting += r.n;
      stats.set(r.k, st);
    }
  }
  const mailOn = await mailboxBusinesses().catch(() => ({}));
  const metas: ProcessMeta[] = [...CATALOG.filter((m) => m.wave <= 5), ...rows.filter((r) => !catalogByKey(r.key)).map((r): ProcessMeta => ({
    key: r.key, title: r.key, group: "Команда", business: null, when: "—", steps: [], does: "выполняет действие", defaultLevel: r.level as Level, maxLevel: 4, wave: 2,
  }))];
  return metas.map((m) => {
    const row = byKey.get(m.key);
    let enabled = row?.enabled ?? true;
    const params: Record<string, unknown> = { ...(row?.params ?? {}) };
    if (m.texts?.source === "rule") { const r = legacy.rules[m.texts.key as keyof typeof legacy.rules]; if (r) { enabled = enabled && r.enabled; params.text ??= r.text; params.offsetMin ??= r.offsetMin; } }
    if (m.texts?.source === "automation") { const a = legacy.autos.get(m.texts.key); if (a) { enabled = enabled && a.enabled; params.text ??= a.text; params.param ??= a.param; } }
    const level = clampLevel(row?.level ?? overrides[m.key] ?? m.defaultLevel, m.maxLevel);
    const channel = m.sends?.channel;
    const business = m.business ?? "polar";
    const effective = effectiveLevel({
      configured: level, maxLevel: m.maxLevel, enabled,
      channelMissing: channel && !channelConfigured(business, channel, mailOn) ? { channel, label: channel === "whatsapp" ? "WhatsApp" : "Почта" } : null,
      aiMissing: m.needsAi && !aiOn, paused: m.sends ? pause : null,
    });
    const locked = ([4, 3, 2, 1, 0] as Level[]).filter((l) => l > m.maxLevel);
    return { ...m, level, enabled, effective, locked, stats30d: stats.get(m.key) ?? emptyStats(), source: row?.engine ? "engine" : "legacy", params };
  });
}

export async function getProcess(key: string, now = new Date()): Promise<ProcessView | null> {
  return (await listProcesses(now)).find((p) => p.key === key) ?? null;
}

export class ProcessError extends Error {}

/** Сменить режим процесса. Уровень выше потолка — ошибка (не молчаливое «зажатие»). Пишет аудит. */
export async function setProcessLevel(key: string, level: number, actor: { id: string | null }): Promise<ProcessView> {
  const meta = catalogByKey(key);
  const ready = await engineTablesReady();
  const aiOn = await aiReady();
  if (!meta && !ready) throw new ProcessError("Такого процесса нет.");
  const max = meta?.maxLevel ?? 4;
  if (!Number.isInteger(level) || level < 0 || level > 4) throw new ProcessError("Неизвестный режим.");
  if (level > max) throw new ProcessError("Этот режим закрыт для процесса: сообщения клиентам не уходят без вашего «Отправить».");
  const before = (await getProcess(key))?.level ?? meta?.defaultLevel ?? 0;
  if (ready) {
    await db().insert(schema.automationRules).values({ key, business: "", enabled: true, level, params: {}, engine: false, updatedBy: actor.id })
      .onConflictDoUpdate({ target: [schema.automationRules.key, schema.automationRules.business], set: { level, updatedBy: actor.id, updatedAt: new Date() } });
  } else {
    const cur = await levelOverrides();
    const value = { ...cur, [key]: level };
    await db().execute(sql`
      insert into settings (key, business, value, updated_at) values ('autopilot.levels', null, ${JSON.stringify(value)}::jsonb, now())
      on conflict (key, (coalesce(business, ''))) do update set value = excluded.value, updated_at = now()`);
  }
  await db().insert(schema.auditLog).values({ entityType: "rule", entityId: key, action: "update", actorKind: actor.id ? "user" : "system", actorId: actor.id, changes: { level: [before, level] } });
  return (await getProcess(key))!;
}

/** Включить/выключить процесс («Выключить» в карточке сбоя). */
export async function setProcessEnabled(key: string, enabled: boolean, actor: { id: string | null }): Promise<void> {
  if (!(await engineTablesReady())) throw new ProcessError("Выключатель процессов появится после обновления базы (миграция движка).");
  const meta = catalogByKey(key);
  await db().insert(schema.automationRules).values({ key, business: "", enabled, level: meta?.defaultLevel ?? 0, params: {}, engine: false, updatedBy: actor.id })
    .onConflictDoUpdate({ target: [schema.automationRules.key, schema.automationRules.business], set: { enabled, updatedBy: actor.id, updatedAt: new Date() } });
  await db().insert(schema.auditLog).values({ entityType: "rule", entityId: key, action: "update", actorKind: actor.id ? "user" : "system", actorId: actor.id, changes: { enabled: [!enabled, enabled] } });
}

