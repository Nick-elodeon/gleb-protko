"use client";
/**
 * «Правила расчёта» (Расчёт смет → next to «Прайс для смет», owner 16.12): HOW every number of an estimate is calculated, in words, per
 * product kind. Owner and estimators edit a formula right here with the same «=» words as an estimate cell, see it live on an example,
 * check it on the last 20 + every golden estimate («эталон изменится» in amber), and save it for all NEW estimates (existing ones keep
 * what they were made with). Every version: who, when, why, «Вернуть эту версию». Tabs: «Формулы», «Ждёт доработки», «Эталоны».
 */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import { checkFormula, evalFormula, FormulaError, fnum, REF_WORDS, wordsOf, type RefName } from "@/lib/estimates/formula";
import { CTX_WORDS, type CtxKey } from "@/lib/estimates/formula-ctx";
import { exampleVars, GROUPS, SLOT } from "@/lib/estimates/formulas/registry";
import { wordsFormula } from "@/lib/estimates/formulas/display";
import type { FormulaSlotView, FormulaVersion, GoldenView, Impact, MethodRequest } from "@/lib/estimates/formulas/service";
import { ImpactList } from "./assistant";
import { t } from "@/i18n";

type Tab = "formulas" | "queue" | "golden";
const eur = (c: number) => fmtMoney(c, { decimals: "always" });
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");

/** A typed formula checked in the browser: reads, only this slot's words; its value on the example. */
export function checkTyped(key: string, text: string): { ok: true; value: number } | { ok: false; error: string } {
  const src = text.trim().replace(/^=/, "");
  if (!src) return { ok: false, error: t("formulas.err.empty") };
  try {
    checkFormula(src);
    const slot = SLOT.get(key);
    const extra = wordsOf(src).filter((w) => !slot?.words.includes(w));
    const name = (w: string) => (w in REF_WORDS ? REF_WORDS[w as RefName].ru : CTX_WORDS[w as CtxKey]?.ru ?? w).replace(/_/g, " ");
    if (extra.length) return { ok: false, error: t("formulas.err.notHere", { words: extra.map(name).join(", ") }) };
    return { ok: true, value: evalFormula(src, exampleVars(key)) };
  } catch (e) {
    if (e instanceof FormulaError) return { ok: false, error: e.code === "word" ? t("formulas.err.word", { word: e.word ?? "", hint: e.hint ? t("formulas.err.hint", { hint: e.hint }) : "" }) : e.code === "div0" ? t("formulas.err.div0") : t("formulas.err.syntax", { at: e.message }) };
    return { ok: false, error: String((e as Error).message) };
  }
}

export function RulesScreen({ initialSlots, initialRequests, golden, canEdit, initialTab = "formulas", bracketsLine = false }: {
  initialSlots: FormulaSlotView[]; initialRequests: MethodRequest[]; golden: GoldenView[]; canEdit: boolean; initialTab?: Tab;
  /** «Кронштейны отдельной строкой» (owner 16.12; default no). */
  bracketsLine?: boolean;
}) {
  const toast = useToast();
  const [slots, setSlots] = useState(initialSlots);
  const [requests, setRequests] = useState(initialRequests);
  const [tab, setTab] = useState<Tab>(initialTab);
  const open = requests.filter((r) => r.status !== "done").length;
  const post = <T,>(body: Record<string, unknown>) => api<T>("/api/estimates/formulas", { method: "POST", body });

  const setStatus = async (id: string, status: MethodRequest["status"]) => {
    try { setRequests((await post<{ requests: MethodRequest[] }>({ op: "request", id, status })).requests); } catch (e) { toast.error(e); }
  };
  const TABS: [Tab, string][] = [["formulas", t("formulas.tab.formulas")], ["queue", open ? t("formulas.tab.queueN", { n: open }) : t("formulas.tab.queue")], ["golden", t("formulas.tab.golden", { n: golden.length })]];
  return (
    <div className="space-y-3">
      <div className="card border-ok/30 bg-ok/5 p-3 text-small">{t("formulas.note")}</div>
      <div className="flex flex-wrap gap-1.5" role="tablist">
        {TABS.map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
            className={clsx("chip-btn rounded-full border px-3 py-1 text-small", tab === k ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone")}>{label}</button>
        ))}
      </div>
      {tab === "formulas" && <BracketsSetting initial={bracketsLine} canEdit={canEdit} />}
      {tab === "formulas" && GROUPS.map((g) => {
        const list = slots.filter((s) => s.group === g);
        if (!list.length) return null;
        return (
          <section key={g} className="space-y-2" aria-label={t(`formulas.group.${g}`)}>
            <h2 className="text-body font-semibold">{t(`formulas.group.${g}`)}</h2>
            {list.map((s) => <SlotCard key={s.key} s={s} canEdit={canEdit} onSaved={setSlots} />)}
          </section>
        );
      })}
      {tab === "queue" && (
        <div className="space-y-2">
          {!requests.length && <p className="card p-4 text-small text-muted">{t("formulas.queue.empty")}</p>}
          {requests.map((r) => (
            <div key={r.id} className="card p-3 text-small" data-request={r.status}>
              <div className="flex flex-wrap items-center gap-2">
                {r.estimateNumber && r.estimateId ? <a href={`/orders/estimates/${r.estimateId}`} className="font-semibold underline-offset-2 hover:underline">{t("formulas.queue.estimate", { n: r.estimateNumber })}</a> : null}
                <span className="text-muted">{r.who} · {when(r.at)}</span>
                <select className="input ml-auto w-auto min-h-10" value={r.status} disabled={!canEdit} aria-label={t("formulas.queue.status")} onChange={(e) => void setStatus(r.id, e.target.value as MethodRequest["status"])}>
                  <option value="new">{t("formulas.queue.new")}</option>
                  <option value="in_progress">{t("formulas.queue.progress")}</option>
                  <option value="done">{t("formulas.queue.done")}</option>
                </select>
              </div>
              <p className="mt-1.5 whitespace-pre-wrap">{r.text}</p>
              {r.summary && <p className="mt-1 text-ink-2">{t("formulas.queue.understood", { s: r.summary })}</p>}
            </div>
          ))}
        </div>
      )}
      {tab === "golden" && (
        <div className="space-y-2">
          <p className="text-small text-muted">{t("formulas.golden.note")}</p>
          {!golden.length && <p className="card p-4 text-small text-muted">{t("formulas.golden.empty")}</p>}
          {golden.map((g) => (
            <details key={g.estimateId} className="card p-3 text-small">
              <summary className="flex cursor-pointer flex-wrap items-baseline gap-2">
                <a href={`/orders/estimates/${g.estimateId}`} className="font-semibold underline-offset-2 hover:underline">№{g.number}</a>
                <span className="min-w-0 truncate text-muted">{g.title}</span>
                <span className="ml-auto tabular-nums">{eur(g.totalCents)}</span>
                <span className="text-micro text-muted">{t("formulas.golden.edits", { n: g.edits.length })}</span>
              </summary>
              {g.edits.length ? <ul className="mt-2 list-disc space-y-0.5 pl-5">{g.edits.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p className="mt-2 text-muted">{t("formulas.golden.noEdits")}</p>}
            </details>
          ))}
        </div>
      )}
    </div>
  );
}

/** One formula: in words, its words, «Изменить» (the «=» editor with the live example and the impact check), the history. */
function SlotCard({ s, canEdit, onSaved }: { s: FormulaSlotView; canEdit: boolean; onSaved: (x: FormulaSlotView[]) => void }) {
  const toast = useToast();
  const [edit, setEdit] = useState(false);
  const [text, setText] = useState("");
  const [note, setNote] = useState("");
  const [impact, setImpact] = useState<{ text: string; impact: Impact } | null>(null);
  const [busy, setBusy] = useState(false);
  const cur = s.current;
  const typed = useMemo(() => (edit ? checkTyped(s.key, text) : null), [edit, s.key, text]);
  const now = useMemo(() => checkTyped(s.key, cur.text), [s.key, cur.text]);
  const post = <T,>(body: Record<string, unknown>) => api<T>("/api/estimates/formulas", { method: "POST", body });
  const start = () => { setText(`=${wordsFormula(cur.text).replace(/ ([×÷+]) /g, "$1").replace(/ − /g, "−")}`); setNote(""); setImpact(null); setEdit(true); };
  const check = async () => {
    setBusy(true);
    try { setImpact({ text, impact: (await post<{ impact: Impact }>({ op: "preview", key: s.key, text })).impact }); } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true);
    try {
      const r = await post<{ applied: { version: number }; slots: FormulaSlotView[] }>({ op: "apply", key: s.key, text, note });
      onSaved(r.slots); setEdit(false); toast.ok(t("formulas.saved", { v: r.applied.version }));
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const back = async (v: FormulaVersion) => {
    setBusy(true);
    try {
      const r = await post<{ applied: { version: number }; slots: FormulaSlotView[] }>({ op: "rollback", key: s.key, version: v.version, note: "" });
      onSaved(r.slots); toast.ok(t("formulas.rolledBack", { v: v.version, n: r.applied.version }));
    } catch (e) { toast.error(e); } finally { setBusy(false); }
  };
  const checked = impact !== null && impact.text === text;
  return (
    <div className="card p-3" data-slot={s.key}>
      <div className="flex flex-wrap items-baseline gap-2">
        <h3 className="text-small font-semibold">{t(`formulas.slot.${s.key}`)}</h3>
        <span className="text-micro text-muted">{cur.version === 1 ? t("formulas.v1") : t("formulas.vN", { v: cur.version, who: cur.who || "—", at: when(cur.at) })}</span>
        {canEdit && !edit && <button type="button" className="btn-ghost ml-auto min-h-10" onClick={start}>{t("formulas.edit")}</button>}
      </div>
      <p className="mt-1 font-mono text-small" data-formula="">{cur.words}</p>
      {now.ok && <p className="text-micro text-muted">{t("formulas.example", { v: fnum(now.value), u: t(`formulas.unit.${s.unit}`) })}</p>}
      <p className="mt-1 text-micro text-muted">{t("formulas.words")} {s.words.map((w) => <span key={w.key} title={w.lv} className="mr-1 inline-block rounded bg-stone px-1">{w.ru.replace(/_/g, " ")}</span>)}</p>
      {edit && (
        <div className="mt-2 space-y-2 border-t border-line pt-2">
          <textarea className="input min-h-20 w-full font-mono text-small" value={text} aria-label={t("formulas.editLabel")} onChange={(e) => setText(e.target.value)} />
          <div className="flex flex-wrap gap-1">
            {s.words.map((w) => <button key={w.key} type="button" className="rounded-full border border-line px-2 py-0.5 text-micro hover:border-ink" onClick={() => setText((x) => `${x}${/[\s(;=×÷+*/−-]$/.test(x) ? "" : " "}${w.ru}`)}>{w.ru.replace(/_/g, " ")}</button>)}
            {["округлить_вверх(", "округлить(", "макс(", "мин(", "если("].map((f) => <button key={f} type="button" className="rounded-full border border-dashed border-line px-2 py-0.5 text-micro hover:border-ink" onClick={() => setText((x) => `${x}${f}`)}>{f.replace(/_/g, " ")}</button>)}
          </div>
          {typed && (typed.ok
            ? <p className="text-small" data-live="">{t("formulas.live", { a: now.ok ? fnum(now.value) : "—", b: fnum(typed.value), u: t(`formulas.unit.${s.unit}`) })}</p>
            : <p className="text-small text-bad-text" role="alert">{typed.error}</p>)}
          <input className="input w-full" placeholder={t("formulas.why")} aria-label={t("formulas.why")} value={note} maxLength={600} onChange={(e) => setNote(e.target.value)} />
          {checked && impact && <ImpactList impact={impact.impact} />}
          <div className="flex flex-wrap gap-2">
            <button type="button" className="btn-ghost min-h-10" onClick={() => setEdit(false)}>{t("formulas.cancel")}</button>
            <button type="button" className="btn-ghost min-h-10" disabled={busy || !typed?.ok} onClick={() => void check()}>{busy && !checked ? t("formulas.checking") : t("formulas.check")}</button>
            <button type="button" className="btn-primary min-h-10" disabled={busy || !typed?.ok || !checked} title={checked ? "" : t("formulas.checkFirst")} onClick={() => void save()}>{t("formulas.save")}</button>
          </div>
        </div>
      )}
      {s.history.length > 1 && (
        <details className="mt-2 text-small">
          <summary className="cursor-pointer text-ink-2">{t("formulas.history", { n: s.history.length })}</summary>
          <ul className="mt-1 space-y-1.5">
            {s.history.map((v) => (
              <li key={v.version} className="rounded-lg bg-stone/50 px-2 py-1.5" data-version={v.version}>
                <div className="flex flex-wrap items-baseline gap-2 text-micro text-muted">
                  <b className="text-ink">{t("formulas.version", { v: v.version })}</b>
                  <span>{v.source === "seed" ? t("formulas.src.seed") : `${v.who || "—"} · ${when(v.at)} · ${t(`formulas.src.${v.source}`)}${v.estimateNumber ? ` · №${v.estimateNumber}` : ""}${v.fromVersion ? ` · ${t("formulas.fromV", { v: v.fromVersion })}` : ""}`}</span>
                  {canEdit && v.version !== cur.version && v.text.trim() !== cur.text.trim() && <button type="button" disabled={busy} className="ml-auto text-ink-2 underline underline-offset-2 hover:text-ink" onClick={() => void back(v)}>{t("formulas.rollback")}</button>}
                </div>
                <div className="font-mono">{v.words}</div>
                {v.note && <div className="text-micro text-ink-2">{t("formulas.whyWas", { why: v.note })}</div>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** «Кронштейны отдельной строкой: Да / Нет» (owner 16.12: he removed «Kronšteini» from every estimate, so the default is «Нет»). */
function BracketsSetting({ initial, canEdit }: { initial: boolean; canEdit: boolean }) {
  const toast = useToast();
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const pick = async (v: boolean) => {
    if (v === on || busy) return;
    setBusy(true); setOn(v);
    try { setOn((await api<{ bracketsLine: boolean }>("/api/estimates/formulas", { method: "POST", body: { op: "brackets", on: v } })).bracketsLine); toast.ok(t("estux.brackets.saved")); }
    catch (e) { setOn(!v); toast.error(e); } finally { setBusy(false); }
  };
  const btn = (v: boolean, label: string) => (
    <button type="button" aria-pressed={on === v} disabled={!canEdit || busy} onClick={() => void pick(v)}
      className={clsx("min-h-9 rounded-full border px-3 text-small", on === v ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone", (!canEdit || busy) && "cursor-default opacity-70")}>{label}</button>
  );
  return (
    <section className="card flex flex-wrap items-center gap-x-3 gap-y-2 p-3 text-small" data-brackets-setting={on ? "on" : "off"} aria-label={t("estux.brackets.title")}>
      <b className="text-body">{t("estux.brackets.title")}</b>
      <span className="inline-flex gap-1.5">{btn(true, t("estux.brackets.yes"))}{btn(false, t("estux.brackets.no"))}</span>
      <span className="basis-full text-micro text-muted">{on ? t("estux.brackets.onHint") : t("estux.brackets.offHint")}</span>
    </section>
  );
}
