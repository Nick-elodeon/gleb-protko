"use client";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { Avatar, Icon, Money } from "../ui";
import { InlineEdit } from "./inline-edit";
import { DateTimeField } from "./date-time-field";
import { fmtDate, fmtDateTime, rigaLocalToIso, toRigaLocalInput } from "./datetime";
import { centsToDecimal, parseMoney } from "@/lib/money";
import { STATUS_DOT_CLASS, type StatusTone } from "./status-pill";

export type PropertyOption = { value: string; label: string; hint?: string; tone?: StatusTone };
type Result = void | Promise<void>;

type Base = {
  label: string;
  /** Заблокировано (отправленное КП, проведённый платёж): серым, с замком и подсказкой. */
  locked?: boolean;
  lockedReason?: string;
  placeholder?: string;
  /** Свой вид значения вместо стандартного. */
  display?: ReactNode;
};
export type PropertyRowProps = Base & (
  | { kind?: "text"; value: string | null; onSave: (v: string | null) => Result; multiline?: boolean; validate?: (v: string) => string | null }
  | { kind: "money"; value: number | null; onSave: (cents: number | null) => Result }
  | { kind: "select" | "user" | "entity"; value: string | null; options: PropertyOption[]; onSave: (v: string | null) => Result; clearable?: boolean }
  | { kind: "users"; value: string[]; options: PropertyOption[]; onSave: (v: string[]) => Result }
  | { kind: "tags"; value: string[]; options?: PropertyOption[]; onSave: (v: string[]) => Result }
  | { kind: "date" | "datetime"; value: string | null; onSave: (iso: string | null) => Result }
  | { kind: "bool"; value: boolean; onSave: (v: boolean) => Result }
);

/** Список свойств: подпись 112 px + значение. Порядок строк фиксирован на стороне сущности. */
export function PropertyList({ title, children, className }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <section className={className}>
      {title && <h3 className="mb-1 text-label font-semibold text-muted">{title}</h3>}
      <dl className="divide-y divide-line/60">{children}</dl>
    </section>
  );
}

const rowCls = "group grid min-h-[32px] grid-cols-[112px_minmax(0,1fr)] items-start gap-x-3 py-1 text-sm max-sm:min-h-[44px] max-sm:items-center";

/** Строка свойства. Пустое значение — «—», при наведении «Добавить». Режима «Редактировать» нет. */
export function PropertyRow(p: PropertyRowProps) {
  const lock = p.locked;
  return (
    <div className={rowCls}>
      <dt className="pt-0.5 text-caption text-muted max-sm:pt-0">{p.label}</dt>
      <dd className="min-w-0 pt-0.5 max-sm:pt-0">
        {lock ? <Locked p={p} /> : <Editor p={p} />}
      </dd>
    </div>
  );
}

function Empty({ text = "Добавить" }: { text?: string }) {
  return <span className="text-muted/70"><span className="group-hover:hidden group-focus-within:hidden">—</span><span className="hidden group-hover:inline group-focus-within:inline">{text}</span></span>;
}

function shownValue(p: PropertyRowProps): ReactNode {
  if (p.display) return p.display;
  switch (p.kind) {
    case "money": return p.value === null ? <Empty text={p.placeholder} /> : <Money value={p.value / 100} />;
    case "date": return p.value ? fmtDate(p.value) : <Empty text={p.placeholder} />;
    case "datetime": return p.value ? fmtDateTime(p.value) : <Empty text={p.placeholder} />;
    case "bool": return p.value ? "Да" : "Нет";
    case "select": case "user": case "entity": {
      const o = p.options.find((x) => x.value === p.value);
      return o ? <OptionLabel o={o} user={p.kind === "user"} /> : <Empty text={p.placeholder} />;
    }
    case "users": case "tags": {
      if (!p.value.length) return <Empty text={p.placeholder} />;
      return <span className="flex flex-wrap items-center gap-1">{p.value.map((v) => {
        const o = p.options?.find((x) => x.value === v);
        return p.kind === "users" ? <Avatar key={v} name={o?.label ?? v} size={22} /> : <span key={v} className="chip bg-surface-sunken text-ink-2">{o?.label ?? v}</span>;
      })}</span>;
    }
    default: return p.value ? p.value : <Empty text={p.placeholder} />;
  }
}

function OptionLabel({ o, user }: { o: PropertyOption; user?: boolean }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      {user ? <Avatar name={o.label} size={22} /> : o.tone ? <span className={clsx("h-2 w-2 rounded-full", STATUS_DOT_CLASS[o.tone])} aria-hidden /> : null}
      <span>{o.label}</span>
    </span>
  );
}

function Locked({ p }: { p: PropertyRowProps }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-muted" title={p.lockedReason}>
      {shownValue(p)}<Icon name="pin" className="h-3.5 w-3.5 shrink-0" />
      <span className="sr-only">Заблокировано{p.lockedReason ? `: ${p.lockedReason}` : ""}</span>
    </span>
  );
}

function Editor({ p }: { p: PropertyRowProps }) {
  switch (p.kind) {
    case "money": return <MoneyEditor p={p} />;
    case "date": case "datetime": return <DateEditor p={p} />;
    case "bool": return <BoolEditor p={p} />;
    case "select": case "user": case "entity": return <PickEditor p={p} />;
    case "users": case "tags": return <MultiEditor p={p} />;
    default: return <InlineEdit label={p.label} value={p.value ?? ""} type={p.multiline ? "textarea" : "text"} placeholder={p.placeholder} validate={p.validate}
      display={p.display ? () => p.display : undefined} onSave={(v) => p.onSave(v === "" ? null : v)} />;
  }
}

function MoneyEditor({ p }: { p: Extract<PropertyRowProps, { kind: "money" }> }) {
  return <InlineEdit label={p.label} type="text" value={p.value === null ? "" : centsToDecimal(p.value).replace(".", ",")} placeholder={p.placeholder}
    display={() => p.display ?? (p.value === null ? <Empty /> : <Money value={p.value / 100} />)}
    validate={(v) => (v === "" || parseMoney(v) !== null ? null : "Сумма вводится числом, например 920,50")}
    onSave={(v) => p.onSave(v === "" ? null : parseMoney(v))} />;
}

function BoolEditor({ p }: { p: Extract<PropertyRowProps, { kind: "bool" }> }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <span>
      <button type="button" role="switch" aria-checked={p.value} aria-label={p.label} disabled={busy}
        onClick={async () => { setBusy(true); setErr(null); try { await p.onSave(!p.value); } catch (e) { setErr(e instanceof Error ? e.message : "Не удалось сохранить"); } finally { setBusy(false); } }}
        className={clsx("relative inline-flex h-6 w-10 items-center rounded-full transition-colors duration-fast max-sm:h-7 max-sm:w-12", p.value ? "bg-primary" : "bg-stone-3")}>
        <span className={clsx("inline-block h-5 w-5 rounded-full bg-white shadow transition-transform duration-fast", p.value ? "translate-x-[18px] max-sm:translate-x-[24px]" : "translate-x-0.5")} />
      </button>
      {err && <span role="alert" className="mt-1 block text-small text-bad-text">{err}</span>}
    </span>
  );
}

function addDays(ymd: string, n: number) {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function DateEditor({ p }: { p: Extract<PropertyRowProps, { kind: "date" | "datetime" }> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(p.value);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const dateOnly = p.kind === "date";
  const save = async (v: string | null) => {
    if ((v ?? null) === (p.value ?? null)) { setEditing(false); btn.current?.focus(); return; }
    setBusy(true); setErr(null);
    try { await p.onSave(v); setEditing(false); } catch (e) { setErr(e instanceof Error ? e.message : "Не удалось сохранить"); } finally { setBusy(false); }
  };
  const quick = (n: number) => {
    const today = (toRigaLocalInput(new Date()) || "").split("T")[0];
    const time = (toRigaLocalInput(draft ?? p.value) || "").split("T")[1] || "00:00";
    const iso = rigaLocalToIso(`${addDays(today, n)}T${dateOnly ? "00:00" : time}`);
    setDraft(iso); void save(iso);
  };
  useEffect(() => { if (editing) box.current?.querySelector("input")?.focus(); }, [editing]);
  if (!editing) {
    return <button ref={btn} type="button" aria-label={`${p.label}: изменить`} onClick={() => { setDraft(p.value); setErr(null); setEditing(true); }}
      className="-mx-1.5 rounded-chip px-1.5 py-0.5 text-left transition-colors duration-fast hover:bg-surface-sunken">{shownValue(p)}</button>;
  }
  return (
    <div ref={box} aria-busy={busy}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) void save(draft); }}
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setEditing(false); btn.current?.focus(); }
        else if (e.key === "Enter") { e.preventDefault(); void save(draft); }
      }}>
      <DateTimeField value={draft} onChange={setDraft} label={p.label} dateOnly={dateOnly} hint={false} />
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        <button type="button" className="chip bg-surface-sunken text-ink-2 hover:bg-stone-3" onClick={() => quick(0)}>Сегодня</button>
        <button type="button" className="chip bg-surface-sunken text-ink-2 hover:bg-stone-3" onClick={() => quick(1)}>Завтра</button>
        <button type="button" className="chip bg-surface-sunken text-ink-2 hover:bg-stone-3" onClick={() => quick(7)}>Через неделю</button>
        {p.value && <button type="button" className="chip text-muted hover:text-ink" onClick={() => void save(null)}>Убрать</button>}
      </div>
      {err && <span role="alert" className="mt-1 block text-small text-bad-text">{err}</span>}
    </div>
  );
}

/** Поповер со списком и поиском (если вариантов больше 7). multi = флажки, закрывается Esc или кликом снаружи. */
function OptionPopover({ options, selected, multi, onPick, onClose, label, allowClear }: {
  options: PropertyOption[]; selected: string[]; multi?: boolean; onPick: (v: string | null) => void; onClose: () => void; label: string; allowClear?: boolean;
}) {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const list = useMemo(() => options.filter((o) => !q || o.label.toLowerCase().includes(q.toLowerCase())), [options, q]);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => { setI((v) => Math.min(v, Math.max(0, list.length - 1))); }, [list.length]);
  return (
    <>
      <div className="fixed inset-0 z-menu" onClick={onClose} />
      <div role="dialog" aria-label={label} className="absolute left-0 z-menu mt-1 w-64 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-line bg-white shadow-pop"
        onKeyDown={(e) => {
          if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); onClose(); }
          else if (e.key === "ArrowDown") { e.preventDefault(); setI((v) => Math.min(list.length - 1, v + 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setI((v) => Math.max(0, v - 1)); }
          else if (e.key === "Enter" && list[i]) { e.preventDefault(); onPick(list[i].value); }
        }}>
        {options.length > 7 && <input ref={input} className="w-full border-b border-line px-3 py-2.5 text-body outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink" placeholder="Найти…" aria-label="Поиск по списку" value={q} onChange={(e) => setQ(e.target.value)} />}
        {options.length <= 7 && <input ref={input} className="sr-only" aria-label={label} readOnly aria-controls={id} />}
        <ul id={id} role="listbox" aria-multiselectable={multi} className="max-h-64 overflow-y-auto py-1">
          {allowClear && !multi && <li role="option" aria-selected={false} onClick={() => onPick(null)} className="flex min-h-[40px] cursor-pointer items-center px-3 text-sm text-muted hover:bg-stone">Очистить</li>}
          {list.map((o, k) => {
            const on = selected.includes(o.value);
            return (
              <li key={o.value} role="option" aria-selected={on} onMouseMove={() => setI(k)} onClick={() => onPick(o.value)}
                className={clsx("flex min-h-[40px] cursor-pointer items-center gap-2 px-3 text-sm", k === i && "bg-stone")}>
                {multi && <input type="checkbox" readOnly checked={on} tabIndex={-1} className="pointer-events-none" />}
                <span className="min-w-0 flex-1 truncate"><OptionLabel o={o} /></span>
                {o.hint && <span className="text-small text-muted">{o.hint}</span>}
                {!multi && on && <Icon name="check" className="h-4 w-4 text-primary" />}
              </li>
            );
          })}
          {!list.length && <li className="px-3 py-3 text-sm text-muted">Ничего не найдено</li>}
        </ul>
      </div>
    </>
  );
}

function PickEditor({ p }: { p: Extract<PropertyRowProps, { kind: "select" | "user" | "entity" }> }) {
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); btn.current?.focus(); };
  return (
    <span className="relative inline-block">
      <button ref={btn} type="button" aria-haspopup="dialog" aria-expanded={open} aria-label={`${p.label}: изменить`} onClick={() => setOpen((v) => !v)}
        className="-mx-1.5 rounded-chip px-1.5 py-0.5 text-left transition-colors duration-fast hover:bg-surface-sunken">{shownValue(p)}</button>
      {err && <span role="alert" className="block text-small text-bad-text">{err}</span>}
      {open && <OptionPopover label={p.label} options={p.options} selected={p.value ? [p.value] : []} allowClear={p.clearable}
        onClose={close} onPick={async (v) => { close(); setErr(null); if (v === p.value) return; try { await p.onSave(v); } catch (e) { setErr(e instanceof Error ? e.message : "Не удалось сохранить"); } }} />}
    </span>
  );
}

function MultiEditor({ p }: { p: Extract<PropertyRowProps, { kind: "users" | "tags" }> }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const save = async (next: string[]) => { setErr(null); try { await p.onSave(next); } catch (e) { setErr(e instanceof Error ? e.message : "Не удалось сохранить"); } };
  const toggle = (v: string) => save(p.value.includes(v) ? p.value.filter((x) => x !== v) : [...p.value, v]);
  const hasOptions = !!p.options?.length;
  return (
    <span className="relative inline-flex flex-wrap items-center gap-1">
      {p.kind === "tags" && p.value.map((v) => (
        <span key={v} className="chip bg-surface-sunken text-ink-2">{p.options?.find((o) => o.value === v)?.label ?? v}
          <button type="button" className="-mr-1 rounded-full p-0.5 text-muted hover:text-ink" aria-label={`Убрать «${v}»`} onClick={() => void toggle(v)}><Icon name="x" className="h-3 w-3" /></button>
        </span>
      ))}
      {p.kind === "users" && p.value.map((v) => <Avatar key={v} name={p.options?.find((o) => o.value === v)?.label ?? v} size={24} />)}
      {adding ? (
        <input autoFocus className="input !w-32 !py-1" aria-label={`${p.label}: новая метка`} placeholder="Метка"
          onBlur={(e) => { const v = e.target.value.trim(); setAdding(false); if (v && !p.value.includes(v)) void save([...p.value, v]); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") { e.stopPropagation(); (e.target as HTMLInputElement).value = ""; setAdding(false); } }} />
      ) : (
        <button ref={btn} type="button" aria-haspopup={hasOptions ? "dialog" : undefined} aria-label={`${p.label}: добавить`}
          onClick={() => (hasOptions ? setOpen((v) => !v) : setAdding(true))}
          className="inline-flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-muted hover:bg-surface-sunken hover:text-ink max-sm:h-8 max-sm:min-w-8">
          {p.value.length ? <Icon name="plus" className="h-3.5 w-3.5" /> : <Empty text={p.placeholder} />}
        </button>
      )}
      {err && <span role="alert" className="w-full text-small text-bad-text">{err}</span>}
      {open && hasOptions && <OptionPopover label={p.label} multi options={p.options!} selected={p.value} onClose={() => { setOpen(false); btn.current?.focus(); }} onPick={(v) => v && void toggle(v)} />}
    </span>
  );
}
