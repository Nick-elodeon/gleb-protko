"use client";
import clsx from "clsx";

export type LangCode = "lv" | "ru" | "en";
export const LANG_CODES: readonly LangCode[] = ["lv", "ru", "en"];

/** One language of the output (LV / RU / EN), as chips: the plan run's language, a post made from an idea. */
export function LanguagePicker({ label, hint, value, onChange, compact }: { label: string; hint?: string; value: LangCode; onChange: (l: LangCode) => void; compact?: boolean }) {
  return (
    <fieldset className={compact ? "flex flex-wrap items-center gap-2" : undefined}>
      <legend className={clsx("font-semibold", compact ? "float-left mr-1" : "mb-1")}>{label}</legend>
      <div className={clsx("flex gap-1.5", compact && "inline-flex")} role="group" aria-label={label}>
        {LANG_CODES.map((l) => (
          <button key={l} type="button" aria-pressed={value === l} onClick={() => onChange(l)}
            className={clsx("chip-btn rounded-full border px-3 py-1 text-small", value === l ? "border-ink bg-ink text-white" : "border-field-line bg-white")}>{l.toUpperCase()}</button>
        ))}
      </div>
      {hint && <p className="mt-1 text-micro text-muted">{hint}</p>}
    </fieldset>
  );
}
