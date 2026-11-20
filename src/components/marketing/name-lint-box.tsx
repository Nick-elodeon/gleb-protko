"use client";
import { useState } from "react";
import { lintName, type NameKind } from "@/lib/marketing/creative/lint";

const KINDS: { v: NameKind; l: string }[] = [{ v: "campaign", l: "Кампания" }, { v: "group", l: "Группа" }, { v: "audience", l: "Аудитория" }, { v: "utm", l: "UTM" }];

/** Check a name before it is typed into the ad cabinet: the same dictionary as the server (pure, no request). */
export function NameLintBox() {
  const [kind, setKind] = useState<NameKind>("campaign"); const [text, setText] = useState("");
  const f = text.trim() ? lintName(kind, text) : [];
  return (
    <section aria-label="Проверка названий" className="card space-y-2 p-4">
      <h2 className="h2">Проверка названия</h2>
      <p className="text-sm text-muted">Платформа читает названия кампаний, групп и аудиторий. Состояния и диагнозы в них недопустимы.</p>
      <div className="flex flex-wrap gap-2">
        <label className="sr-only" htmlFor="nl-kind">Что называем</label>
        <select id="nl-kind" className="input w-40" value={kind} onChange={(e) => setKind(e.target.value as NameKind)}>{KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}</select>
        <label className="sr-only" htmlFor="nl-text">Название</label>
        <input id="nl-text" className="input min-w-0 flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder="Polar | Запись | LV" maxLength={200} />
      </div>
      {text.trim() && f.length === 0 && <p role="status" className="text-sm text-ok-text">Название подходит.</p>}
      <ul role="status" className="space-y-1">{f.map((x) => <li key={`${x.code}${x.term}`} className={x.level === "block" ? "text-sm text-bad-text" : "text-sm text-warn-text"}><span className="font-semibold">{x.level === "block" ? "Нельзя" : "Проверьте"}:</span> {x.message}. {x.hint}</li>)}</ul>
    </section>
  );
}
