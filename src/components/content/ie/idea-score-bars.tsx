"use client";
import { useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { levelOf, type ScoreKey } from "@/lib/content/ie/scores";
import type { IdeaEngineMeta } from "@/lib/content/ie/schema";
import { CONFIDENCE_NAME, IE_TEXT, LEVEL_NAME, PART_TEXT, SCORE_HINT, SCORE_NAME, SCORE_SHORT, SOURCE_NAME, basisSummary, enumLabel, fill } from "@/lib/content/ie/labels";

/**
 * The three forecast bars (Трендовость / Виральность / Продающая сила), «как статистика в игре» (ported from Social Assist).
 * Honest by construction: a bar without real data behind it is dashed, never above 70 and says «оценка ИИ»; the «?» lists what the
 * number was made of. The number and the level are repeated as text and as aria-valuetext. Colours are not green (owner).
 */
const KEYS: readonly ScoreKey[] = ["trend", "viral", "sell"];
const FILL: Record<ScoreKey, string> = { trend: "bg-warn", viral: "bg-ink-600", sell: "bg-ink" };
const RUBRIC_OF: Record<string, "season" | "hook" | "share" | "concrete" | "step"> = { season_ai: "season", hook_ai: "hook", share_ai: "share", offer_ai: "concrete", friction_ai: "step" };

const kindOf = (ie: IdeaEngineMeta, key: ScoreKey) => {
  const src = ie.scoreBasis[key].source;
  return SOURCE_NAME[src === "ai" && ie.scoreBasis.judge !== "ok" ? "rules" : src];
};

function partLine(part: { key: string }, ie: IdeaEngineMeta): string {
  const { analysis: a, scoreBasis: b } = ie;
  const rk = RUBRIC_OF[part.key];
  const n = rk ? b.rubric?.[rk] ?? "?" : part.key === "triggers" ? a.triggers.length : part.key === "own_posts" ? b.nOwn : "?";
  const detail = part.key === "trend_card" ? b.trends.map((t) => t.title).join(", ")
    : part.key === "own_posts" ? enumLabel("format", b.own?.format) : part.key === "stage" ? enumLabel("awareness", a.awareness) : part.key === "power" ? enumLabel("power", a.segment.buyingPower) : "";
  return fill(PART_TEXT[part.key] ?? part.key, { n, detail, lift: b.own?.lift ?? 1 });
}

/** «?» with the basis of one score: a small popover (not the native title), Esc and a tap outside close it. */
export function ScoreBasisTip({ scoreKey, ie }: { scoreKey: ScoreKey; ie: IdeaEngineMeta }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const uid = useId();
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    const away = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("keydown", key); document.addEventListener("pointerdown", away);
    return () => { document.removeEventListener("keydown", key); document.removeEventListener("pointerdown", away); };
  }, [open]);
  const entry = ie.scoreBasis[scoreKey];
  const data = Math.round(entry.dataShare * 100);
  return (
    <span ref={root} className="relative inline-flex align-middle">
      <button type="button" aria-label={`${IE_TEXT.basisTitle}: ${SCORE_NAME[scoreKey]}`} aria-expanded={open} aria-controls={`${uid}-basis`}
        onClick={(e) => { e.stopPropagation(); setOpen((v) => !v); }} className="-m-3 inline-flex h-11 w-11 items-center justify-center rounded-full">
        <span aria-hidden className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-field-line bg-white text-micro font-semibold text-ink-2">?</span>
      </button>
      {open && (
        <span id={`${uid}-basis`} role="dialog" aria-label={`${SCORE_NAME[scoreKey]} · ${IE_TEXT.basisTitle}`}
          className="fixed inset-x-3 bottom-3 z-menu max-h-[70vh] space-y-1.5 overflow-y-auto sm:absolute sm:inset-x-auto sm:bottom-auto sm:right-0 sm:top-full sm:mt-2 sm:w-72 rounded-xl border border-line bg-white p-3 text-left text-small font-normal text-ink shadow-pop">
          <span className="block font-semibold">{SCORE_NAME[scoreKey]} · {IE_TEXT.forecast.toLowerCase()} · {IE_TEXT.confidence.toLowerCase()}: {CONFIDENCE_NAME[ie.scoreBasis.confidence]}</span>
          <span className="block text-muted">{SCORE_HINT[scoreKey]}</span>
          <span className="block">{basisSummary(ie.scoreBasis.trends.length, ie.scoreBasis.nOwn)}</span>
          {scoreKey === "trend" && ie.scoreBasis.noTrends && <span className="block text-muted">{IE_TEXT.noTrends}</span>}
          {entry.capped && <span className="block text-muted">{IE_TEXT.noData}</span>}
          <ul className="list-disc space-y-0.5 pl-4">{entry.parts.map((p) => <li key={p.key}>{partLine(p, ie)}</li>)}</ul>
          <span className="block text-muted">Из чего: {data}% — данные, {100 - data}% — оценка ИИ и правила</span>
          {scoreKey !== "trend" && ie.scoreBasis.nOwn < 8 && <span className="block text-muted">Учусь на ваших публикациях: нужно ещё {8 - ie.scoreBasis.nOwn}.</span>}
          {ie.scoreBasis.judge !== "ok" && <span className="block text-muted">{IE_TEXT.judgeDown}</span>}
          <span className="block text-muted">{IE_TEXT.disclaimer}</span>
        </span>
      )}
    </span>
  );
}

function Track({ value, capped, scoreKey, label, slim }: { value: number; capped: boolean; scoreKey: ScoreKey; label: string; slim?: boolean }) {
  return (
    <span className={clsx("relative block w-full overflow-hidden rounded-full", slim ? "h-1" : "h-1.5", capped ? "border border-dashed border-field-line bg-white" : "bg-stone-2")}
      role="meter" aria-label={SCORE_NAME[scoreKey]} aria-valuemin={0} aria-valuemax={100} aria-valuenow={value} aria-valuetext={label}>
      <span className={clsx("absolute inset-y-0 left-0 rounded-full", FILL[scoreKey], capped && "opacity-50")} style={{ width: `${Math.max(2, value)}%` }} />
    </span>
  );
}
const meterText = (ie: IdeaEngineMeta, key: ScoreKey) => `${SCORE_NAME[key]}: ${ie.scores[key]} из 100, ${LEVEL_NAME[levelOf(ie.scores[key])]}, ${kindOf(ie, key)}`;

/** One thin strip under an idea: three columns, short name + number + «?» + a slim track. */
export function IdeaScoreStrip({ ie }: { ie: IdeaEngineMeta }) {
  return (
    <div role="group" aria-label={IE_TEXT.groupLabel} className="grid grid-cols-3 gap-2">
      {KEYS.map((k) => (
        <div key={k} className="min-w-0" data-score={k} data-estimate={ie.scoreBasis[k].capped ? "true" : "false"}>
          <div className="flex items-center gap-1 text-micro text-muted">
            <span className="truncate" aria-hidden>{SCORE_SHORT[k]}</span>
            <span className="num ml-auto font-semibold text-ink" aria-hidden>{ie.scores[k]}</span>
            <ScoreBasisTip scoreKey={k} ie={ie} />
          </div>
          <Track value={ie.scores[k]} capped={ie.scoreBasis[k].capped} scoreKey={k} label={meterText(ie, k)} slim />
        </div>
      ))}
    </div>
  );
}

/**
 * Three tiny bars (the day grid card); the full numbers are in the idea dialog. Round 4: `labeled` writes the short name and the number
 * over each bar («Тренд 62 · Охват 40 · Продажи 71») — where there is room (the side panel, the list), bars never stand unexplained.
 */
export function IdeaScoreMini({ ie, labeled = false }: { ie: IdeaEngineMeta; labeled?: boolean }) {
  return (
    <span role="group" aria-label={`${IE_TEXT.groupLabel}: ${KEYS.map((k) => `${SCORE_SHORT[k]} ${ie.scores[k]}`).join(", ")}`} className="mt-1 grid grid-cols-3 gap-1" data-labeled={labeled ? "" : undefined}>
      {KEYS.map((k) => labeled
        ? <span key={k} className="block min-w-0"><span className="flex items-baseline justify-between gap-1 text-micro text-muted" aria-hidden><span className="truncate">{SCORE_SHORT[k]}</span><span className="num">{ie.scores[k]}</span></span><Track value={ie.scores[k]} capped={ie.scoreBasis[k].capped} scoreKey={k} label={meterText(ie, k)} slim /></span>
        : <Track key={k} value={ie.scores[k]} capped={ie.scoreBasis[k].capped} scoreKey={k} label={meterText(ie, k)} slim />)}
    </span>
  );
}

/** The full bars: name, number, level and kind of estimate under each. */
export function IdeaScoreBars({ ie }: { ie: IdeaEngineMeta }) {
  return (
    <div role="group" aria-label={IE_TEXT.groupLabel} className="space-y-2.5">
      {KEYS.map((k) => {
        const v = ie.scores[k], e = ie.scoreBasis[k];
        return (
          <div key={k} data-score={k} data-estimate={e.capped ? "true" : "false"}>
            <div className="flex items-center gap-2 text-small">
              <span className="font-semibold">{SCORE_NAME[k]}</span>
              <ScoreBasisTip scoreKey={k} ie={ie} />
              <span className="num ml-auto font-semibold" aria-hidden>{v}</span>
            </div>
            <Track value={v} capped={e.capped} scoreKey={k} label={meterText(ie, k)} />
            <p className="mt-0.5 text-micro text-muted">{LEVEL_NAME[levelOf(v)]} · {kindOf(ie, k)}{k === "trend" && ie.scoreBasis.noTrends ? ` · ${IE_TEXT.noTrends}` : ""}</p>
          </div>
        );
      })}
      {KEYS.some((k) => ie.scoreBasis[k].capped) && <p className="text-micro text-muted">Штриховая полоса — {IE_TEXT.cappedCaption}</p>}
      <p className="text-micro text-muted">{IE_TEXT.forecast} · {IE_TEXT.confidence.toLowerCase()}: {CONFIDENCE_NAME[ie.scoreBasis.confidence]}</p>
    </div>
  );
}
