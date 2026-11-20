"use client";
import { useEffect, useState } from "react";
import { SetupItem } from "@/components/ui/setup-item";
import type { SetupRow } from "@/lib/today/setup";
import { t } from "@/i18n";

const KEY = "today.setup.hiddenUntil";
const dayKey = (d: Date) => new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);

/** «Настройка · K из 8» (03-spec §4.6): сворачивается, прячется «до завтра», исчезает при 8 из 8 (тогда блок не рисуется вовсе). */
export function SetupBlock({ rows, done }: { rows: SetupRow[]; done: number }) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState(false);
  useEffect(() => { try { const until = localStorage.getItem(KEY); if (until && until > dayKey(new Date())) setHidden(true); } catch { /* storage unavailable */ } }, []);
  if (hidden || done >= rows.length) return null;
  const todo = rows.filter((r) => r.status !== "done");
  return (
    <section aria-label={t("today.setupBlock.nastroyka")} className="card px-4">
      <div className="flex items-center gap-x-3">
        <button type="button" className="flex min-h-11 min-w-0 flex-1 items-center gap-2 text-left text-body font-semibold text-ink" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t("today.setupBlock.nastroykaIz", { done, length: rows.length })}<span aria-hidden className={open ? "rotate-90" : ""}>▸</span>
        </button>
        <button type="button" className="btn-quiet min-h-11" onClick={() => {
          try { localStorage.setItem(KEY, dayKey(new Date(Date.now() + 86_400_000))); } catch { /* ignore */ }
          setHidden(true);
        }}>{t("today.setupBlock.skrytDoZavtra")}</button>
      </div>
      {open && (
        <ul className="divide-y divide-line pb-2">
          {todo.map((r) => <SetupItem key={r.key} title={r.title} gives={r.gives} status={r.status} note={r.note} action={r.action} />)}
        </ul>
      )}
    </section>
  );
}
