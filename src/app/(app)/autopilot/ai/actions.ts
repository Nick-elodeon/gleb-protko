"use server";
/** «ИИ и бюджет» settings: only `can(session, "ai.settings")` (owner). The key is never returned to the browser. */
import { revalidatePath } from "next/cache";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { userActor } from "@/lib/mutate";
import { setApiKey, clearApiKey, updateAiConfig, updateAgentSetting, setGeminiKey, clearGeminiKey, updateGeminiSettings } from "@/lib/ai/config";
import { requireStepUp, StepUpRequired } from "@/lib/auth/totp";

export type SettingsResult = { ok: true; message?: string } | { ok: false; error: string; stepUp?: boolean };

async function owner(opts: { stepUp?: boolean } = {}) {
  const s = await getSession();
  if (!s) throw new Error("Войдите заново: сессия закончилась.");
  if (!can(s, "ai.settings")) throw new Error("Настройки ИИ меняет только владелец.");
  // Wave 4: the AI key is a C4 secret — with 2FA on, replacing or removing it needs a fresh code (step-up).
  if (opts.stepUp) await requireStepUp(s);
  return userActor(s.userId);
}

async function run(fn: () => Promise<string | void>): Promise<SettingsResult> {
  try {
    const message = (await fn()) ?? undefined;
    revalidatePath("/autopilot/ai");
    return { ok: true, message };
  } catch (e) {
    if (e instanceof StepUpRequired) return { ok: false, error: e.message, stepUp: true };
    return { ok: false, error: (e as Error).message || "Не получилось сохранить." };
  }
}

export async function saveKeyAction(key: string): Promise<SettingsResult> {
  return run(async () => { const a = await owner({ stepUp: true }); const { hint } = await setApiKey(key, a); return `Ключ сохранён (…${hint})`; });
}

export async function clearKeyAction(): Promise<SettingsResult> {
  return run(async () => { await clearApiKey(await owner({ stepUp: true })); return "Ключ удалён — агенты работают вручную"; });
}

export async function setPauseAction(paused: boolean): Promise<SettingsResult> {
  return run(async () => { await updateAiConfig({ paused }, await owner()); return paused ? "ИИ на паузе: все шаги делают люди" : "Пауза ИИ снята"; });
}

export async function setBudgetAction(euros: number, alertPercent?: number): Promise<SettingsResult> {
  return run(async () => {
    if (!Number.isFinite(euros) || euros < 0) throw new Error("Лимит — число евро, 0 или больше.");
    await updateAiConfig({ monthlyCents: Math.round(euros * 100), alertPercent }, await owner());
    return "Лимит сохранён";
  });
}

export async function updateAgentAction(key: string, patch: { enabled?: boolean; model?: "fast" | "main"; monthlyEuros?: number | null; extraInstructions?: string | null }): Promise<SettingsResult> {
  return run(async () => {
    const a = await owner();
    if (!/^[a-z][a-z0-9_]*$/.test(key)) throw new Error("Неизвестный агент.");
    await updateAgentSetting(key, {
      enabled: patch.enabled, model: patch.model === "fast" || patch.model === "main" ? patch.model : undefined,
      monthlyCents: patch.monthlyEuros === undefined ? undefined : patch.monthlyEuros === null ? null : Math.round(patch.monthlyEuros * 100),
      extraInstructions: patch.extraInstructions,
    }, a);
    return "Сохранено";
  });
}

// ---- wave 5 (package A): Gemini — the same rules as the Anthropic key (owner, step-up, never returned).

export async function saveGeminiKeyAction(key: string): Promise<SettingsResult> {
  return run(async () => { const a = await owner({ stepUp: true }); const { hint } = await setGeminiKey(key, a); return `Ключ Gemini сохранён (…${hint})`; });
}

export async function clearGeminiKeyAction(): Promise<SettingsResult> {
  return run(async () => { await clearGeminiKey(await owner({ stepUp: true })); return "Ключ Gemini удалён — картинки и голос делают люди"; });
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
    return "Настройки Gemini сохранены";
  });
}
