"use client";
import { useState } from "react";
import clsx from "clsx";
import { ALL_LEVELS, LEVEL_HELP, LEVEL_WORD, MAIN_LEVELS, OTHER_LEVELS, lockReason, type Level } from "@/lib/autopilot/levels";
import { t } from "@/i18n";

/**
 * Режим процесса словами: «Сам / Спросить меня / Подготовить по кнопке» и два режима под раскрытием
 * («Только напомнить», «Вручную»). Цифр нет. Закрытые потолком режимы показаны с замком и причиной.
 */
export function LevelSwitch({ value, max, risk, disabled, busy, onChange, name }: {
  value: Level; max: Level; risk?: string; disabled?: boolean; busy?: boolean; name: string; onChange: (l: Level) => void;
}) {
  const [more, setMore] = useState(OTHER_LEVELS.includes(value));
  const shown = more ? ALL_LEVELS : MAIN_LEVELS;
  return (
    <div>
      <div role="radiogroup" aria-label={t("autopilot.levelSwitch.rezhim", { name })} className="flex flex-wrap gap-1.5">
        {shown.map((l) => {
          const locked = l > max;
          const on = l === value;
          return (
            <button key={l} type="button" role="radio" aria-checked={on} disabled={disabled || busy || locked}
              title={locked ? lockReason(max, risk) : LEVEL_HELP[l]}
              onClick={() => !on && onChange(l)}
              className={clsx("min-h-[44px] rounded-control border px-3 text-[14px] transition-colors",
                on ? "border-ink bg-ink text-white" : "border-line bg-white text-ink hover:bg-surface-sunken",
                locked && "cursor-not-allowed border-dashed text-muted opacity-60 hover:bg-white")}>
              {LEVEL_WORD[l]}{locked && <span className="ml-1.5 text-[12px]">{t("autopilot.levelSwitch.zakryto")}</span>}
            </button>
          );
        })}
        <button type="button" className="btn-quiet min-h-[44px] px-2 text-[13px]" aria-expanded={more} onClick={() => setMore((v) => !v)}>
          {more ? t("autopilot.levelSwitch.skryt") : t("autopilot.levelSwitch.drugieRezhimy")}
        </button>
      </div>
      {max < 4 && <p className="mt-1.5 text-caption text-muted">{lockReason(max, risk)}</p>}
    </div>
  );
}
