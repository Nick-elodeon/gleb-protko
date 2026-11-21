/**
 * What a failed AI run says to the owner (/autopilot/ai, «Последние запуски»): one human sentence. The raw text («hypotheses: Invalid input: expected
 * array, received undefined», a provider message) goes only to `detail`, which the screen shows folded under «Для настройщика». Pure.
 */
import { t } from "@/i18n";

export type RunErrorInput = { status: string; error: string | null; issues: unknown; reason?: string | null };

/** `manualStep`: false when the agent has no person step (the code falls back to its own calculation without AI). */
export function runErrorText(r: RunErrorInput, manualStep: boolean): { text: string | null; detail: string | null } {
  const issues = Array.isArray(r.issues) ? (r.issues as unknown[]).map((x) => String(x).slice(0, 160)).filter(Boolean) : [];
  const detail = [r.error, issues.slice(0, 4).join("; ")].filter(Boolean).join(": ") || null;
  if (!r.error && !issues.length) return { text: null, detail: null };
  const next = manualStep ? t("autopilot.runError.toPerson") : t("autopilot.runError.toRules");
  const text = issues.length ? t("autopilot.runError.badShape", { next }) : t("autopilot.runError.noAnswer", { next });
  return { text, detail };
}
