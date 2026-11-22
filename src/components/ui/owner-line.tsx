"use client";
import { useId, useState } from "react";
import { Num, type NumModel } from "./num";
import { BizDot, Icon, type Biz } from "../ui";
import { t as tl } from "@/i18n";

/** Строка-итог владельца: 4–5 чисел, тап раскрывает числа по бизнесам (SPEC §4.2). Данные даёт `ownerLine()` (П4). */
export type OwnerLineModel = {
  items: NumModel[];
  breakdown?: { biz: Biz; name: string; items: NumModel[] }[];
};

export function OwnerLine({ line }: { line: OwnerLineModel }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const items = line.items.filter((n) => n.period?.trim());
  if (!items.length) return null;
  const can = !!line.breakdown?.length;
  return (
    <section aria-label={tl("today.ownerLine.title")} className="card p-4">
      <div className="grid grid-cols-2 items-start gap-x-4 gap-y-4 sm:grid-cols-4 lg:grid-cols-5">
        {items.slice(0, 5).map((n, i) => <Num key={i} n={n} size="display" />)}
      </div>
      {can && (
        <>
          <button type="button" className="btn-quiet mt-3 -ml-2.5" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <Icon name="chevron" className={open ? "h-4 w-4 rotate-90" : "h-4 w-4"} />{open ? tl("today.ownerLine.collapse") : tl("today.ownerLine.byBusiness")}
          </button>
          <div id={id} hidden={!open} className="mt-2 space-y-4 border-t border-line pt-4">
            {line.breakdown!.map((b) => (
              <div key={b.biz}>
                <div className="mb-2 flex items-center gap-2 text-small font-semibold text-ink"><BizDot biz={b.biz} />{b.name}</div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4 lg:grid-cols-5">{b.items.map((n, i) => <Num key={i} n={n} />)}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
