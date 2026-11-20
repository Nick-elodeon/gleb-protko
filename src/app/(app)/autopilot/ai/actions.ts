"use server";
/** «ИИ и бюджет» settings: only `can(session, "ai.settings")` (owner). The key is never returned to the browser. */
import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { userActor } from "@/lib/mutate";
import { setApiKey, clearApiKey, updateAiConfig, updateAgentSetting, setGeminiKey, clearGeminiKey, updateGeminiSettings } from "@/lib/ai/config";
import { requireStepUp, StepUpRequired } from "@/lib/auth/totp";
import { t } from "@/i18n";
import { withUserLocale } from "@/i18n/server";

export type SettingsResult = { ok: true; message?: string } | { ok: false; error: string; stepUp?: boolean };

async function owner(opts: { stepUp?: boolean } = {}) {
  const s = await getSession();
  if (!s) throw new Error(t("autopilot.aiActions.voyditeZanovoSessiyaZakonchilas"));
  if (!can(s, "ai.settings")) throw new Error(t("autopilot.aiActions.nastroykiIiMenyaetTolko"));
  // Wave 4: the AI key is a C4 secret — with 2FA on, replacing or removing it needs a fresh code (step-up).
  if (opts.stepUp) await requireStepUp(s);
  return userActor(s.userId);
}

async function run(fn: () => Promise<string | void>): Promise<SettingsResult> {
  return withUserLocale(() => runIn(fn));
}
async function runIn(fn: () => Promise<string | void>): Promise<SettingsResult> {
  try {
    const message = (await fn()) ?? undefined;
    revalidatePath("/autopilot/ai");
    return { ok: true, message };
  } catch (e) {
    if (e instanceof StepUpRequired) return { ok: false, error: e.message, stepUp: true };
    return { ok: false, error: (e as Error).message || t("autopilot.aiActions.nePoluchilosSohranit") };
  }
}

export async function saveKeyAction(key: string): Promise<SettingsResult> {
  return run(async () => { const a = await owner({ stepUp: true }); const { hint } = await setApiKey(key, a); return t("autopilot.aiActions.klyuchSohranen", { hint }); });
}

export async function clearKeyAction(): Promise<SettingsResult> {
  return run(async () => { await clearApiKey(await owner({ stepUp: true })); return t("autopilot.aiActions.klyuchUdalenAgentyRabotayut"); });
}

export async function setPauseAction(paused: boolean): Promise<SettingsResult> {
  return run(async () => { await updateAiConfig({ paused }, await owner()); return paused ? t("autopilot.aiActions.iiNaPauzeVse") : t("autopilot.aiActions.pauzaIiSnyata"); });
}

export async function setBudgetAction(euros: number, alertPercent?: number): Promise<SettingsResult> {
  return run(async () => {
    if (!Number.isFinite(euros) || euros < 0) throw new Error(t("autopilot.aiActions.limitChisloEvroIli"));
    await updateAiConfig({ monthlyCents: Math.round(euros * 100), alertPercent }, await owner());
    return t("autopilot.aiActions.limitSohranen");
  });
}

export async function updateAgentAction(key: string, patch: { enabled?: boolean; model?: "fast" | "main"; monthlyEuros?: number | null; extraInstructions?: string | null }): Promise<SettingsResult> {
  return run(async () => {
    const a = await owner();
    if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new Error(t("autopilot.aiActions.neizvestnyyAgent"));
    await updateAgentSetting(key, {
      enabled: patch.enabled, model: patch.model === "fast" || patch.model === "main" ? patch.model : undefined,
      monthlyCents: patch.monthlyEuros === undefined ? undefined : patch.monthlyEuros === null ? null : Math.round(patch.monthlyEuros * 100),
      extraInstructions: patch.extraInstructions,
    }, a);
    return t("common.common.sohraneno");
  });
}

// ---- wave 5 (package A): Gemini — the same rules as the Anthropic key (owner, step-up, never returned).

export async function saveGeminiKeyAction(key: string): Promise<SettingsResult> {
  return run(async () => { const a = await owner({ stepUp: true }); const { hint } = await setGeminiKey(key, a); return t("autopilot.aiActions.klyuchGeminiSohranen", { hint }); });
}

export async function clearGeminiKeyAction(): Promise<SettingsResult> {
  return run(async () => { await clearGeminiKey(await owner({ stepUp: true })); return t("autopilot.aiActions.klyuchGeminiUdalenKartinki"); });
}

export async function saveGeminiSettingsAction(patch: {
  textModel?: string; imageModel?: string; audioModel?: string; maxImagesPerPost?: number; maxImagesPerDay?: number; maxVoicePerHour?: number;
}): Promise<SettingsResult> {
  return run(async () => {
    const a = await owner();
    const num = (v: unknown) => (v === undefined ? undefined : Number(v));
    await updateGeminiSettings({
      geminiTextModel: patch.textModel, geminiImageModel: patch.imageModel, geminiAudioModel: patch.audioModel,
      maxImagesPerPost: num(patch.maxImagesPerPost), maxImagesPerDay: num(patch.maxImagesPerDay), maxVoicePerHour: num(patch.maxVoicePerHour),
    }, a);
    return t("autopilot.aiActions.nastroykiGeminiSohraneny");
  });
}
