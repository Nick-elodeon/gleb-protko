/**
 * What the montage judge reads (SA MG4 reviewer, text only), built from the plan as the viewer will see it. Pure (browser and server).
 *  - the opening is the first words AFTER the plan's cuts (a cut opening is not what the viewer hears), plus the plaques of the first 3 s;
 *  - `language` is the language of the words on screen, never the panel's UI language: the judge is told to give garbled text in «this
 *    language» a 1, so correct Latvian judged as «ru» was scored as garbage (07.12).
 */
import { animationTexts } from "@/lib/montage/plan-facts";
import type { ClaudeMontagePlan, ClaudeWord } from "@/lib/montage/claude/plan";
import { detectLanguage, type CapLang } from "./caption-text";

export type JudgeTexts = { language: CapLang; hookText: string; bodyText: string };

export function judgeInput(plan: Pick<ClaudeMontagePlan, "animations" | "cuts">, words: readonly ClaudeWord[], fallback: CapLang): JudgeTexts {
  const cuts = plan.cuts ?? [];
  const kept = words.filter((w) => !cuts.some((c) => (w.s + w.e) / 2 > c.startSec && (w.s + w.e) / 2 < c.endSec));
  const early = plan.animations.filter((a) => a.startSec < 3).flatMap((a) => animationTexts(a));
  const hookText = [kept.slice(0, 12).map((w) => w.w).join(" "), ...early].join(" ").trim();
  const bodyText = [...plan.animations.flatMap((a) => animationTexts(a)), kept.slice(12, 200).map((w) => w.w).join(" ")].join(" ").trim();
  const language = detectLanguage([...kept.map((w) => w.w), ...plan.animations.flatMap((a) => animationTexts(a))]) ?? fallback;
  return { language, hookText: hookText.slice(0, 800), bodyText: bodyText.slice(0, 3000) };
}
