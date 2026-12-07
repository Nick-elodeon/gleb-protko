"use client";
import { useState } from "react";
import { LanguagePicker, type LangCode } from "@/components/content/language-picker";
import { t } from "@/i18n";
import type { IdeaView } from "@/lib/content/d/ideas";
import { planValue } from "@/lib/content/ie/scores";
import { SCORE_SHORT } from "@/lib/content/ie/labels";

/**
 * Plan autopilot (ported from Social Assist, council decision): ONE trial carousel from the strongest idea of the plan. It goes through
 * the existing «idea → draft» path (the carousel pipeline writes it; the finished post waits for approval). Nothing is published here.
 */
export function bestCarouselIdea(ideas: readonly IdeaView[]): IdeaView | null {
  const pool = ideas.filter((i) => i.ie && i.format === "carousel" && !i.postId && i.business && (i.status === "new" || i.status === "planned"));
  return pool.reduce<IdeaView | null>((best, i) => (!best || planValue(i.ie!.scores) > planValue(best.ie!.scores) ? i : best), null);
}

export function PlanAutopilot({ ideas, busy, onMake }: { ideas: readonly IdeaView[]; busy: boolean; onMake: (idea: IdeaView, language?: LangCode) => void }) {
  const best = bestCarouselIdea(ideas);
  // the carousel is written in the idea's language unless the person picks another (an idea without a language: LV)
  const [pick, setPick] = useState<{ id: string; lang: LangCode } | null>(null);
  if (!best?.ie) return null;
  const lang: LangCode = pick?.id === best.id ? pick.lang : best.language ?? "lv";
  const s = best.ie.scores;
  return (
    <div className="card flex flex-wrap items-center gap-3 p-3 text-small" role="region" aria-label="Пробная карусель">
      <div className="min-w-0 flex-1">
        <p className="font-semibold">Пробная карусель из лучшей идеи</p>
        <p className="truncate text-muted">{best.title}</p>
        <p className="text-micro text-muted">{SCORE_SHORT.trend} {s.trend} · {SCORE_SHORT.viral} {s.viral} · {SCORE_SHORT.sell} {s.sell} · только черновик: без вашего «Да» ничего не выйдет</p>
      </div>
      <LanguagePicker compact label={t("content.planBoard.yazykPosta")} value={lang} onChange={(l) => setPick({ id: best.id, lang: l })} />
      <button type="button" className="btn-primary px-3" disabled={busy} onClick={() => onMake(best, lang !== (best.language ?? "") ? lang : undefined)}>{busy ? "…" : "Сделать пробную карусель"}</button>
    </div>
  );
}
