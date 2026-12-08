"use client";
/**
 * «Язык видео» + «Язык титров» right next to «Сделать титры» (start screen and the editor's «Титры»): two short switches, visible before
 * the first press. Changing them and pressing «Сделать титры» / «Повторить» again runs with the new pair.
 */
import clsx from "clsx";
import { t } from "@/i18n";
import { CAP_LANGS, type CapLangCode, type LangPair } from "@/lib/video-editor/caption-langs";

const CODE: Record<CapLangCode, string> = { ru: "RU", lv: "LV", en: "EN" };

function Switch({ label, value, onChange, disabled, testId }: { label: string; value: CapLangCode; onChange: (v: CapLangCode) => void; disabled?: boolean; testId: string }) {
  return (
    <span className="inline-flex items-center gap-2">
      <span className="text-sm font-semibold">{label}</span>
      <span className="inline-flex overflow-hidden rounded-full border border-line" role="radiogroup" aria-label={label} data-testid={testId}>
        {CAP_LANGS.map((v) => (
          <button key={v} type="button" role="radio" aria-checked={value === v} disabled={disabled} onClick={() => onChange(v)} data-testid={`${testId}-${v}`}
            className={clsx("min-h-[36px] px-3 text-sm font-semibold", value === v ? "bg-ink text-white" : "bg-white text-muted hover:bg-stone")}>{CODE[v]}</button>
        ))}
      </span>
    </span>
  );
}

export function LangPairPicker({ value, onChange, disabled, className }: { value: LangPair; onChange: (p: LangPair) => void; disabled?: boolean; className?: string }) {
  return (
    <div className={clsx("flex flex-wrap items-center gap-x-4 gap-y-2", className)} data-testid="lang-pair">
      <Switch label={t("montage.langs.video")} value={value.speech} disabled={disabled} testId="video-lang" onChange={(speech) => onChange({ ...value, speech })} />
      <Switch label={t("montage.langs.captions")} value={value.captions} disabled={disabled} testId="caption-lang-pick" onChange={(captions) => onChange({ ...value, captions })} />
    </div>
  );
}
