"use client";
/**
 * Font field for the app's bundled brand fonts (no uploads): the button and every option are drawn in their own face, the list is
 * grouped (sans / serif / display) and searchable, works from the keyboard, and opens as a popover that never gets clipped by a
 * scrolling side panel (portalled to <body>, above or below the field, whichever has more room).
 * Keys: ↑ ↓ Home End move, Enter chooses, Esc closes and returns focus, Tab closes, typing filters.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Icon } from "@/components/ui";
import { loadBundledFace } from "@/lib/video-editor/client/fonts";

export type FontPickOption = { family: string; group: string };
export type FontPickGroup = { id: string; label: string };
export type FontPickerProps = {
  label: string;
  /** a family name; "" means «no font of its own» when `defaultOption` is given */
  value: string;
  options: readonly FontPickOption[];
  groups: readonly FontPickGroup[];
  onChange: (family: string) => void;
  /** an extra first choice with value "" (for example «как в монтаже») */
  defaultOption?: { label: string; hint?: string };
  testId?: string;
  disabled?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
};

type Item = { key: string; value: string; label: string; hint?: string; group?: string; face?: string };
const MAX_H = 340, GAP = 6, MARGIN = 8, MIN_W = 240;
type Place = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };
const faceStyle = (family?: string) => (family ? { fontFamily: `"${family.replace(/"/gu, "")}", sans-serif` } : undefined);

export function FontPicker({ label, value, options, groups, onChange, defaultOption, testId, disabled, searchPlaceholder = "Найти шрифт", emptyText = "Ничего не найдено" }: FontPickerProps) {
  const base = `fp-${useId().replace(/:/gu, "")}`;
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [place, setPlace] = useState<Place | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);

  const items = useMemo<Item[]>(() => [
    ...(defaultOption ? [{ key: "default", value: "", label: defaultOption.label, hint: defaultOption.hint }] : []),
    ...options.map((o) => ({ key: `${o.group}:${o.family}`, value: o.family, label: o.family, group: o.group, face: o.family })),
  ], [options, defaultOption]);
  const sections = useMemo(() => {
    const q = query.trim().toLowerCase();
    const shown = q ? items.filter((i) => i.label.toLowerCase().includes(q)) : items;
    const out = groups.map((g) => ({ id: g.id, label: g.label, items: shown.filter((i) => i.group === g.id) }));
    const loose = shown.filter((i) => !i.group);
    if (loose.length) out.unshift({ id: "", label: "", items: loose });
    return out.filter((s) => s.items.length);
  }, [items, groups, query]);
  const visible = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const current = items.find((i) => i.value === value);
  const shownLabel = current?.label ?? (value || label);
  const optionId = (n: number) => `${base}-o${n}`;

  // the current font is drawn at once; the others when the list is opened
  useEffect(() => { if (value) void loadBundledFace(value, 400); }, [value]);
  useEffect(() => { if (open) for (const o of options) void loadBundledFace(o.family, 400); }, [open, options]);

  const reposition = useCallback(() => {
    const el = trigger.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const below = window.innerHeight - r.bottom - GAP - MARGIN, above = r.top - GAP - MARGIN, up = below < 220 && above > below;
    const width = Math.min(Math.max(r.width, MIN_W), window.innerWidth - MARGIN * 2);
    const left = Math.min(Math.max(r.left, MARGIN), Math.max(MARGIN, window.innerWidth - width - MARGIN));
    const maxHeight = Math.max(160, Math.min(MAX_H, up ? above : below));
    setPlace(up ? { left, width, maxHeight, bottom: window.innerHeight - r.top + GAP } : { left, width, maxHeight, top: r.bottom + GAP });
  }, []);
  const close = useCallback((refocus: boolean) => { setOpen(false); setQuery(""); if (refocus) trigger.current?.focus(); }, []);
  const openMenu = (initial = "") => {
    if (disabled) return;
    setQuery(initial);
    setActive(initial ? 0 : Math.max(0, items.findIndex((i) => i.value === value)));
    setOpen(true);
  };

  useLayoutEffect(() => { if (open) reposition(); }, [open, reposition]);
  useEffect(() => {
    if (!open) return;
    const again = () => reposition();
    const outside = (e: PointerEvent) => { const t = e.target as Node; if (!pop.current?.contains(t) && !trigger.current?.contains(t)) close(false); };
    window.addEventListener("resize", again); window.addEventListener("scroll", again, true); document.addEventListener("pointerdown", outside);
    return () => { window.removeEventListener("resize", again); window.removeEventListener("scroll", again, true); document.removeEventListener("pointerdown", outside); };
  }, [open, reposition, close]);
  useEffect(() => { if (open && place) search.current?.focus({ preventScroll: true }); }, [open, place]);
  useEffect(() => { if (open) document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" }); }, [open, active]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (active >= visible.length) setActive(Math.max(0, visible.length - 1)); }, [visible.length, active]);

  const choose = (item: Item | undefined) => { if (!item) return; if (item.value !== value) onChange(item.value); close(true); };
  const move = (d: number) => { if (visible.length) setActive((a) => (a + d + visible.length) % visible.length); };
  const onPopKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
    else if (e.key === "Enter") { e.preventDefault(); choose(visible[active]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(true); }
    else if (e.key === "Tab") close(false);
    else if ((e.key === "Home" || e.key === "End") && e.ctrlKey) { e.preventDefault(); setActive(e.key === "Home" ? 0 : visible.length - 1); }
  };
  const onTriggerKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); openMenu(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== " ") { e.preventDefault(); openMenu(e.key); }
  };

  let n = -1;
  const labelId = `${base}-l`, listId = `${base}-list`;
  return (
    <div className="min-w-0">
      <span id={labelId} className="label !mb-0.5">{label}</span>
      <button ref={trigger} type="button" id={base} role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-labelledby={`${labelId} ${base}-v`}
        disabled={disabled} data-testid={testId} data-value={value}
        onClick={() => (open ? close(false) : openMenu())} onKeyDown={onTriggerKey}
        className="input flex min-h-[44px] w-full items-center justify-between gap-2 text-left disabled:opacity-60">
        <span id={`${base}-v`} className="min-w-0 flex-1 truncate" style={faceStyle(current?.face ?? (value || undefined))}>{shownLabel}</span>
        <span className={open ? "rotate-180" : ""} aria-hidden><Icon name="down" className="h-4 w-4 text-muted" /></span>
      </button>
      {open && place && createPortal(
        <div ref={pop} onKeyDown={onPopKey} data-testid={testId ? `${testId}-popover` : undefined}
          className="fixed z-[80] flex flex-col overflow-hidden rounded-lg border border-line bg-white shadow-lg"
          style={{ left: place.left, width: place.width, maxHeight: place.maxHeight, top: place.top, bottom: place.bottom }}>
          <div className="relative flex-none border-b border-line p-2">
            <span className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-muted"><Icon name="search" className="h-4 w-4" /></span>
            <input ref={search} type="text" role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list" aria-label={searchPlaceholder} placeholder={searchPlaceholder}
              aria-activedescendant={visible.length ? optionId(active) : undefined} autoComplete="off" spellCheck={false}
              className="input !min-h-[40px] !pl-9" value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }} />
          </div>
          <div id={listId} role="listbox" aria-label={label} tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
            {sections.map((s) => (
              <div key={s.id || "_"} role={s.label ? "group" : "presentation"} aria-label={s.label || undefined}>
                {s.label && <div className="sticky top-[-4px] bg-white px-3 pb-1 pt-2 text-micro font-semibold text-muted">{s.label}</div>}
                {s.items.map((item) => {
                  n += 1; const at = n, selected = item.value === value;
                  return (
                    <div key={item.key} id={optionId(at)} role="option" aria-selected={selected} data-testid={`${testId ?? "font"}-opt-${item.value || "default"}`}
                      onMouseDown={(e) => e.preventDefault()} onPointerMove={() => { if (active !== at) setActive(at); }} onClick={() => choose(item)}
                      className={`flex min-h-[40px] cursor-pointer select-none items-center justify-between gap-3 rounded-md px-3 py-1.5 ${selected ? "bg-primary/10" : at === active ? "bg-stone-2" : ""}`}>
                      <span className="min-w-0">
                        <span className="block truncate text-body" style={faceStyle(item.face)}>{item.label}</span>
                        {item.hint && <span className="block text-xs text-muted">{item.hint}</span>}
                      </span>
                      {selected && <span className="flex-none text-primary" aria-hidden><Icon name="check" className="h-4 w-4" /></span>}
                    </div>
                  );
                })}
              </div>
            ))}
            {!visible.length && <div role="status" className="px-3 py-4 text-center text-sm text-muted">{emptyText}</div>}
          </div>
        </div>, document.body)}
    </div>
  );
}
