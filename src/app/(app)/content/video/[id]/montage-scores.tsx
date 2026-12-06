"use client";
/**
 * SA MG4/MG7 views with the panel's components: the three bars of the finished montage (components/montage/montage-scores.tsx — dashed and at
 * most 70 when no data backs them, «?» with the real reasons, a warning for an invented number and «Что поднять»: at most three one-tap tips)
 * and «Что снять для каждого жанра» (components/montage/genre-guide.tsx). The words are SA's (scores-copy.ts, genre-guide.ts).
 */
import { useState } from "react";
import clsx from "clsx";
import type { EntryLanguage } from "@/lib/montage/entry-language";
import { MONTAGE_GENRES, type MontageGenre } from "@/lib/montage/claude/plan";
import { MONTAGE_SCORE_KEYS, type MontageScoreSet, type Tip } from "@/lib/montage/scores";
import { anyEstimateLeft } from "@/lib/montage/outcome-scores";
import { reasonText, scaleName, scoreText, tipText } from "@/lib/montage/scores-copy";
import { genreLimits, genreName, genrePreview } from "@/lib/montage/genre-copy";
import { guideText, shootTips } from "@/lib/montage/genre-guide";
import { IE_TEXT, SOURCE_NAME } from "@/lib/content/ie/labels";

const BASIS = { hook: "basisHook", tempo: "basisTempo", sell: "basisSell" } as const;
const FILL = { hook: "bg-ink-600", tempo: "bg-ink-600", sell: "bg-warn" } as const;

export function MontageScores({ language, scores, judging = false, busy = false, readOnly = false, onApply }: {
  language: EntryLanguage; scores: MontageScoreSet; judging?: boolean; busy?: boolean; readOnly?: boolean; onApply?: (tip: Tip) => void;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const anyValue = MONTAGE_SCORE_KEYS.some((k) => scores.scores[k].value !== null);
  const caption = !anyValue ? undefined : scores.hasData ? (anyEstimateLeft(scores) ? scoreText(language, "dataCaption") : undefined) : IE_TEXT.noData;
  return (
    <div className="space-y-2" data-testid="montage-scores">
      <div role="group" aria-label={scoreText(language, "group")} className="space-y-2">
        {MONTAGE_SCORE_KEYS.map((key) => {
          const entry = scores.scores[key];
          const name = scaleName(language, key);
          const kind = entry.value === null ? scoreText(language, "none") : entry.data ? scoreText(language, entry.data.scope === "genre" ? "dataKind" : "dataKindBrand", { n: entry.data.n }) : SOURCE_NAME.ai;
          const note = key === "sell" && !scores.selling && scores.genre ? scoreText(language, "notGoal") : key === "tempo" ? scoreText(language, "tempoLater") : undefined;
          return (
            <div key={key} data-score={key} data-estimate={entry.estimate ? "true" : "false"}>
              <div className="flex items-center gap-2 text-sm">
                <span className="font-semibold">{name}</span>
                <button type="button" className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-field-line bg-white text-micro" aria-expanded={open === key} aria-label={name} onClick={() => setOpen(open === key ? null : key)}>?</button>
                <span className="ml-auto tabular-nums" aria-hidden="true">{entry.value === null ? "—" : entry.value}</span>
              </div>
              <div className={clsx("mt-1 h-2 rounded-full bg-stone-2", entry.estimate && "border border-dashed border-line")} role="meter" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={entry.value ?? 0} aria-valuetext={entry.value === null ? `${name}: ${kind}` : `${name}: ${entry.value}, ${kind}`}>
                <span className={clsx("block h-full rounded-full", FILL[key])} style={{ width: entry.value === null ? "0%" : `${Math.max(2, entry.value)}%` }} />
              </div>
              <p className="mt-0.5 text-xs text-muted">{kind}{note ? ` · ${note}` : ""}</p>
              {open === key && (
                <div className="mt-1 space-y-1 rounded-lg border border-line bg-white p-2 text-xs">
                  <p>{scoreText(language, BASIS[key])}</p>
                  {entry.data && <p>{scoreText(language, entry.data.scope === "genre" ? "basisData" : "basisDataBrand")}</p>}
                  {entry.reasons.length > 0 && <ul className="list-disc pl-4">{entry.reasons.map((r) => <li key={r.code}>{reasonText(language, r)}</li>)}</ul>}
                  {!entry.data && <p className="text-muted">{scoreText(language, "basisNote")}</p>}
                </div>
              )}
            </div>
          );
        })}
        {caption && <p className="text-xs text-muted">{caption}</p>}
      </div>
      {judging && <p role="status" className="text-xs text-muted">{scoreText(language, "judging")}</p>}
      {scores.warnings.map((w) => <p key={w.code} role="alert" className="text-sm text-bad-text" data-testid="montage-scores-warning">{scoreText(language, "numbersBanner", { numbers: w.numbers.join(", ") })}</p>)}
      <section aria-label={scoreText(language, "raise")} data-testid="montage-scores-tips">
        <h4 className="text-sm font-semibold">{scoreText(language, "raise")}</h4>
        {scores.tips.length === 0 ? <p className="text-xs text-muted">{scoreText(language, "raiseNone")}</p> : (
          <ul className="space-y-1">
            {scores.tips.map((tip) => (
              <li key={tip.id} data-tip={tip.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span>{tipText(language, tip)}{tip.ai && <em className="text-muted"> · {scoreText(language, "aiNote")}</em>}</span>
                {!readOnly && <button type="button" className="btn-ghost !min-h-[32px] !px-2 text-xs" disabled={busy} onClick={() => onApply?.(tip)} data-testid={`montage-scores-apply-${tip.id}`}>{busy ? scoreText(language, "applying") : scoreText(language, "apply")}</button>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/** Three shooting tips of one genre (SA MG7 ShootTips). */
export function ShootTips({ language, genre }: { language: EntryLanguage; genre: MontageGenre }) {
  return <ul className="list-disc space-y-0.5 pl-4 text-xs" data-testid="shoot-tips" data-genre={genre}>{shootTips(language, genre).map((tip) => <li key={tip}>{tip}</li>)}</ul>;
}

/** «Что снять для каждого жанра» (SA MG7 GenreGuideBrowser): folded; pick a chip, read its card. */
export function GenreGuideBrowser({ language }: { language: EntryLanguage }) {
  const [genre, setGenre] = useState<MontageGenre | null>(null);
  return (
    <details className="text-sm" data-testid="genre-guide">
      <summary className="cursor-pointer font-semibold">{guideText(language, "toggle")}</summary>
      <p className="mt-1 text-xs text-muted">{guideText(language, "browse")}</p>
      <div className="mt-1 flex flex-wrap gap-1.5" role="radiogroup" aria-label={guideText(language, "pickLabel")}>
        {MONTAGE_GENRES.map((g) => (
          <button key={g} type="button" role="radio" aria-checked={genre === g} onClick={() => setGenre(g)} data-genre={g}
            className={`chip min-h-[32px] border px-2.5 text-xs ${genre === g ? "border-primary bg-primary/10 text-ink" : "border-line bg-white hover:bg-stone-2"}`}>{genreName(language, g)}</button>
        ))}
      </div>
      {genre && (
        <article className="mt-2 space-y-1 rounded-lg border border-line bg-white p-2" data-testid="genre-guide-card" data-genre={genre}>
          <h4 className="font-semibold">{genreName(language, genre)}</h4>
          <p className="text-xs"><b>{guideText(language, "looksLike")}:</b> {genrePreview(language, genre)}</p>
          <p className="text-xs font-semibold">{guideText(language, "filmTitle")}:</p>
          <ShootTips language={language} genre={genre} />
          {genreLimits(language, genre) && <p className="text-xs text-muted">{genreLimits(language, genre)}</p>}
        </article>
      )}
    </details>
  );
}
