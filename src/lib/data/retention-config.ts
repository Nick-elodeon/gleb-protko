/** Retention settings: validation and limits (pure, safe for client components). */
import type { DataRetentionCfg } from "../settings-defaults";

export const DATA_RETENTION_LIMITS = {
  conversationsMonths: { min: 6, max: 120, label: "Переписка без заказов, месяцев" },
  waiversMonths: { min: 1, max: 60, label: "Анкеты здоровья, месяцев после визита" },
  leadsMonths: { min: 6, max: 120, label: "Неактивные лиды, месяцев" },
  requestDays: { min: 1, max: 30, label: "Срок ответа на запрос, дней" },
  reminderDays: { min: 1, max: 20, label: "Напомнить за, дней" },
} as const;

export function normalizeRetention(v: Partial<DataRetentionCfg>): DataRetentionCfg {
  const clamp = (k: keyof typeof DATA_RETENTION_LIMITS, def: number) => {
    const n = Number(v[k]);
    const { min, max } = DATA_RETENTION_LIMITS[k];
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : def;
  };
  return {
    enabled: v.enabled !== false,
    conversationsMonths: clamp("conversationsMonths", 36), waiversMonths: clamp("waiversMonths", 12), leadsMonths: clamp("leadsMonths", 24),
    requestDays: clamp("requestDays", 30), reminderDays: clamp("reminderDays", 5),
  };
}
