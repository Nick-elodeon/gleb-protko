/**
 * Статус ИИ для шапки и «Лимитов» (03-spec §4.1, §7.4): ключ есть/нет, пауза, исчерпание бюджета, доля месячного лимита.
 * Контракт `AiStatus` (`lib/contracts.ts`) заморожен; сверх него отдаём поля, которые нужны шапке без пересчёта.
 * Чистая часть (`computeAiStatus`) не ходит в базу, чтобы её можно было проверить таблицей случаев.
 */
/** Контракт статуса ИИ для шапки (03-spec §4.1); реэкспортируется из `lib/contracts.ts`. */
export type AiStatus = {
  state: "ok" | "warn" | "paused" | "exhausted" | "not_connected" | "stopped";
  spentCents: number;
  limitCents: number;
  /** Сколько лимита осталось, %. */
  leftPct: number;
  /** ISO, с какого момента пауза / стоп. */
  since: string | null;
};

export type AiStatusInputs = {
  connected: boolean;
  paused: boolean;
  /** С какого момента пауза (ISO), если известно. */
  pausedSince?: string | null;
  monthlyCents: number;
  spentMonthCents: number;
  /** С какой доли расхода показывать предупреждение, %. */
  alertPercent: number;
  /** «Стоп всё» включён. */
  stopped?: { since: string | null } | null;
};

export type AiStatusFull = AiStatus & {
  connected: boolean;
  paused: boolean;
  /** Израсходовано, % (0–100+). */
  usedPercent: number;
  alertPercent: number;
};

/** Порядок важен: стоп перекрывает всё, потом «нет ключа», пауза, лимит, предупреждение. */
export function computeAiStatus(i: AiStatusInputs): AiStatusFull {
  const limit = Math.max(0, Math.round(i.monthlyCents));
  const spent = Math.max(0, Math.round(i.spentMonthCents));
  const usedPercent = limit > 0 ? Math.round((spent / limit) * 1000) / 10 : spent > 0 ? 100 : 0;
  const leftPct = limit > 0 ? Math.max(0, Math.min(100, Math.round(100 - usedPercent))) : spent > 0 ? 0 : 100;
  const alert = Math.min(80, i.alertPercent > 0 ? i.alertPercent : 80);
  let state: AiStatus["state"] = "ok";
  let since: string | null = null;
  if (i.stopped) { state = "stopped"; since = i.stopped.since; }
  else if (!i.connected) state = "not_connected";
  else if (i.paused) { state = "paused"; since = i.pausedSince ?? null; }
  else if (limit > 0 && spent >= limit) state = "exhausted";
  else if (limit > 0 && usedPercent >= alert) state = "warn";
  return { state, spentCents: spent, limitCents: limit, leftPct, since, connected: i.connected, paused: i.paused, usedPercent, alertPercent: i.alertPercent };
}

export async function getAiStatus(now = new Date()): Promise<AiStatusFull> {
  const [{ aiStatus, getAiConfig }, { getStopState }] = await Promise.all([import("./config"), import("../stop")]);
  const [s, cfg, stop] = await Promise.all([aiStatus(now), getAiConfig(), getStopState().catch(() => null)]);
  return computeAiStatus({
    connected: s.connected, paused: s.paused, pausedSince: s.paused && cfg.updatedAt ? cfg.updatedAt.toISOString() : null,
    monthlyCents: s.monthlyCents, spentMonthCents: s.spentMonthCents, alertPercent: s.alertPercent,
    stopped: stop?.active ? { since: stop.since } : null,
  });
}
