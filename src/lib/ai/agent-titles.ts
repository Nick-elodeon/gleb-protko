/**
 * The NAME of an agent for the owner («Утренняя сводка»), never its key (`daily_brief`). One place for every screen: `defineAgent` agents, the legacy
 * calls and the Gemini calls. An unknown key (an agent that was removed) reads «Другой помощник».
 */
import { allAgents, getAgent } from "./define-agent";
import { LEGACY_AGENTS } from "./legacy";
import { t } from "@/i18n";
import "./agents";

/** Gemini calls that are not `defineAgent` agents (generateImage / transcribeAudio) — switch and limit work the same. */
export const GEMINI_AGENTS = [
  { key: "slide_image", title: "Картинки для слайдов (Gemini)", purpose: "Рисует фон или иллюстрацию слайда по описанию; фото людей и клиентов не получает.", model: "main" as const },
  { key: "voice_transcriber", title: "Расшифровка голоса (Gemini)", purpose: "Переводит голосовую заметку в текст для студии.", model: "fast" as const },
];

export function agentTitle(key: string): string {
  const def = getAgent(key);
  if (def?.title) return def.title;
  const other = [...LEGACY_AGENTS, ...GEMINI_AGENTS].find((a) => a.key === key);
  return other?.title ?? t("autopilot.autopilot.drugoyPomoschnik");
}

export { allAgents };
