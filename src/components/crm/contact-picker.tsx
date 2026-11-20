"use client";
import { useEffect, useId, useRef, useState } from "react";
import clsx from "clsx";
import { Avatar, Icon } from "@/components/ui";
import { api as request } from "@/lib/api-client";
import { t as tl } from "@/i18n";

export type PickedContact = { id: string; name: string; phone: string | null; email: string | null; igUsername: string | null; businesses: ("polar" | "homestory")[] };

/** Search a client by name / phone / email / Instagram (diacritics ignored). Selecting shows a compact chip with «Сменить». */
export function ContactPicker({ value, onChange, autoFocus, label = tl("common.common.klient"), onNew }: {
  value: PickedContact | null; onChange: (c: PickedContact | null) => void; autoFocus?: boolean; label?: string; onNew?: (name: string) => void;
}) {
  const id = useId();
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<PickedContact[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (q.trim().length < 2) { setRows([]); return; }
    setLoading(true);
    const t = setTimeout(async () => {
      try { setRows((await request<{ contacts: PickedContact[] }>(`/api/contacts?q=${encodeURIComponent(q.trim())}`)).contacts); setActive(0); }
      catch { setRows([]); } finally { setLoading(false); }
    }, 220);
    return () => clearTimeout(t);
  }, [q]);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  if (value) {
    return (
      <div>
        <span className="label">{label}</span>
        <div className="flex items-center gap-3 rounded-[10px] border border-line bg-white px-3 py-2">
          <Avatar name={value.name} size={32} />
          <div className="min-w-0 flex-1"><div className="truncate text-sm font-semibold">{value.name}</div><div className="num truncate text-xs text-muted">{value.phone ?? value.email ?? (value.igUsername ? `@${value.igUsername}` : "—")}</div></div>
          <button type="button" className="btn-quiet min-h-[40px]" onClick={() => { onChange(null); setQ(""); }}>{tl("clients.contactPicker.smenit")}</button>
        </div>
      </div>
    );
  }
  return (
    <div ref={box} className="relative">
      <label htmlFor={id} className="label">{label}</label>
      <div className="relative">
        <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        <input id={id} autoFocus={autoFocus} autoComplete="off" role="combobox" aria-expanded={open} aria-controls={`${id}-l`} aria-autocomplete="list" className="input pl-9"
          placeholder={tl("clients.common.imyaTelefonPochtaIli")} value={q} maxLength={80}
          onChange={(e) => { setQ(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(rows.length - 1, a + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
            else if (e.key === "Enter" && open && rows[active]) { e.preventDefault(); onChange(rows[active]); setOpen(false); }
            else if (e.key === "Escape") setOpen(false);
          }} />
      </div>
      {open && q.trim().length >= 2 && (
        <ul id={`${id}-l`} role="listbox" className="absolute z-30 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-line bg-white py-1 shadow-pop">
          {rows.map((r, i) => (
            <li key={r.id} role="option" aria-selected={i === active}>
              <button type="button" className={clsx("flex min-h-[48px] w-full items-center gap-3 px-3 py-2 text-left", i === active ? "bg-stone" : "hover:bg-stone")} onClick={() => { onChange(r); setOpen(false); }}>
                <Avatar name={r.name} size={30} />
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{r.name || tl("clients.common.bezImeni")}</span><span className="num block truncate text-xs text-muted">{r.phone ?? r.email ?? (r.igUsername ? `@${r.igUsername}` : "")}</span></span>
              </button>
            </li>
          ))}
          {!rows.length && !loading && <li className="px-3 py-3 text-sm text-muted">{tl("clients.contactPicker.nikogoNeNashliPo", { q: q.trim() })}</li>}
          {onNew && <li><button type="button" className="flex min-h-[48px] w-full items-center gap-2 border-t border-line px-3 py-2 text-left text-sm font-semibold text-primary hover:bg-stone" onClick={() => { onNew(q.trim()); setOpen(false); }}><Icon name="plus" className="h-4 w-4" />{tl("clients.contactPicker.novyyKlient", { q: q.trim() })}</button></li>}
        </ul>
      )}
    </div>
  );
}
