"use client";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import clsx from "clsx";
import { Avatar, Icon } from "@/components/ui";
import { Sheet } from "@/components/ui/sheet";
import { EmptyState } from "@/components/ui/empty-state";
import { useToast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api-client";
import { taskApi } from "./api";
import { QuickAdd } from "./quick-add";
import { TaskCardBody, TaskMenu, useTaskCard } from "./task-card";
import { DUE_GROUPS, dueGroup, dueText } from "./due";
import { BIZ_LABEL, STATUS_OPTIONS, statusLabel, type Person, type TaskRowV, type TaskStatusV } from "./types";
import { t as tl } from "@/i18n";

type View = "mine" | "assigned" | "overdue" | "open" | "outbox" | "done";
const VIEWS: { key: View; label: string }[] = [
  { key: "mine", get label() { return tl("tasks.taskList.moiSegodnya"); } }, { key: "assigned", get label() { return tl("tasks.taskList.yaPostavil"); } }, { key: "overdue", get label() { return tl("tasks.taskList.prosrochennyeUKomandy"); } }, { key: "open", get label() { return tl("tasks.taskList.vseOtkrytye"); } },
];
const MODES = [{ key: "list", get label() { return tl("tasks.taskList.spisok"); } }, { key: "board", get label() { return tl("tasks.taskList.doska"); } }, { key: "people", get label() { return tl("tasks.taskList.poLyudyam"); } }] as const;
type Mode = (typeof MODES)[number]["key"];

export type TaskListProps = {
  rows: TaskRowV[]; total: number; people: Person[]; meId: string; view: View; mode: Mode; isManager: boolean; showBizRail: boolean;
  labels: string[];
};

/** /tasks: ViewBar · quick add · list grouped by due / board by status / «По людям» · BulkBar · Sheet `?open=N`. */
export function TaskList(p: TaskListProps) {
  const router = useRouter();
  const path = usePathname();
  const sp = useSearchParams();
  const toast = useToast();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const open = sp.get("open") ?? sp.get("task");

  const setParam = useCallback((patch: Record<string, string | null>, push = false) => {
    const q = new URLSearchParams(sp.toString());
    for (const [k, v] of Object.entries(patch)) { if (v === null || v === "") q.delete(k); else q.set(k, v); }
    const url = q.toString() ? `${path}?${q}` : path;
    if (push) router.push(url, { scroll: false }); else router.replace(url, { scroll: false });
  }, [sp, path, router]);
  const openTask = (n: number) => setParam({ open: String(n), task: null }, true);
  const closeTask = () => setParam({ open: null, task: null }, true);

  // J/K over the visible order (also when the Sheet is closed: J opens the first).
  const order = useMemo(() => {
    if (p.mode !== "list") return p.rows;
    return DUE_GROUPS.flatMap((g) => p.rows.filter((r) => (p.view === "done" ? g.key === "none" : dueGroup(r.dueAt) === g.key)));
  }, [p.rows, p.mode, p.view]);
  const idx = order.findIndex((r) => String(r.number) === open || r.id === open);

  const toggleDone = async (r: TaskRowV) => {
    const status: TaskStatusV = r.status === "done" ? "todo" : "done";
    try {
      await taskApi(`/api/tasks/${r.id}/status`, "POST", { status });
      router.refresh();
      toast.undo(status === "done" ? tl("tasks.taskList.tGotovo", { number: r.number }) : tl("tasks.taskList.tSnovaOtkryta", { number: r.number }), async () => { await taskApi(`/api/tasks/${r.id}/status`, "POST", { status: r.status }); router.refresh(); });
    } catch (e) {
      toast.show({ text: errorMessage(e, tl("tasks.common.neUdalos")), tone: "bad", action: { label: tl("tasks.common.otkryt"), onClick: () => openTask(r.number) } });
    }
  };
  const reassign = async (r: TaskRowV, assigneeId: string | null) => {
    if (r.assigneeId === assigneeId) return;
    try {
      await taskApi(`/api/tasks/${r.id}`, "PATCH", { assigneeId });
      router.refresh();
      toast.undo(tl("tasks.taskList.t", { number: r.number, name: p.people.find((x) => x.id === assigneeId)?.name ?? tl("tasks.taskList.bezIspolnitelya") }), async () => { await taskApi(`/api/tasks/${r.id}`, "PATCH", { assigneeId: r.assigneeId }); router.refresh(); });
    } catch (e) { toast.show({ text: errorMessage(e, tl("tasks.taskList.neUdalosPerenaznachit")), tone: "bad" }); }
  };
  const moveStatus = async (r: TaskRowV, status: TaskStatusV) => {
    if (r.status === status) return;
    try {
      await taskApi(`/api/tasks/${r.id}/status`, "POST", { status });
      router.refresh();
      toast.undo(`T-${r.number}: ${statusLabel(status)}`, async () => { await taskApi(`/api/tasks/${r.id}/status`, "POST", { status: r.status }); router.refresh(); });
    } catch (e) { toast.show({ text: errorMessage(e, tl("tasks.taskList.neUdalosSmenitStatus")), tone: "bad", action: { label: tl("tasks.common.otkryt"), onClick: () => openTask(r.number) } }); }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [contenteditable=true]") || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!open && (e.key === "j" || e.key === "J") && order[0]) { e.preventDefault(); openTask(order[0].number); }
      if (e.key === "Escape" && selected.size && !open) setSelected(new Set());
      if ((e.key === "x" || e.key === "X") && !open) {
        const row = el.closest<HTMLElement>("[data-task-id]");
        if (row) { e.preventDefault(); toggleSel(row.dataset.taskId!); }
      }
      if (e.key === "n" && !open) { e.preventDefault(); document.querySelector<HTMLInputElement>("[data-quickadd]")?.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });
  const toggleSel = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const filters = { assignee: sp.get("assignee"), business: sp.get("business"), status: sp.get("status"), due: sp.get("due"), label: sp.get("label"), sort: sp.get("sort") };
  const activeFilters = Object.entries(filters).filter(([k, v]) => v && k !== "sort").length;
  const rowProps = { people: p.people, showBizRail: p.showBizRail, selected, onSelect: toggleSel, onDone: toggleDone, onOpen: openTask, openKey: open };

  return (
    <div className="space-y-4">
      {/* ViewBar */}
      <div className="flex flex-wrap items-center gap-x-1 gap-y-2 border-b border-line">
        <nav className="-mb-px flex flex-1 gap-1 overflow-x-auto" aria-label={tl("tasks.taskList.vidyZadach")}>
          {VIEWS.map((v) => (
            <Link key={v.key} href={`?view=${v.key}${p.mode !== "list" ? `&mode=${p.mode}` : ""}`} scroll={false} aria-current={p.view === v.key ? "page" : undefined}
              className={clsx("whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold", p.view === v.key ? "border-primary text-ink" : "border-transparent text-muted hover:text-ink")}>{v.label}</Link>
          ))}
          <Link href="?view=done" scroll={false} aria-current={p.view === "done" ? "page" : undefined} className={clsx("whitespace-nowrap border-b-2 px-3 py-2 text-sm", p.view === "done" ? "border-primary font-semibold text-ink" : "border-transparent text-muted hover:text-ink")}>{tl("common.common.zakrytye")}</Link>
        </nav>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <div className="inline-flex rounded-lg border border-line p-0.5" role="group" aria-label={tl("common.common.vid")}>
          {MODES.map((m) => (
            <button key={m.key} type="button" onClick={() => setParam({ mode: m.key === "list" ? null : m.key })} aria-pressed={p.mode === m.key}
              className={clsx("min-h-[32px] rounded-md px-2.5 text-sm", p.mode === m.key ? "bg-surface-sunken font-semibold" : "text-muted hover:text-ink")}>{m.label}</button>
          ))}
        </div>
        <div className="contents max-sm:hidden">
        <FilterSelect label={tl("common.common.ispolnitel")} value={filters.assignee} onChange={(v) => setParam({ assignee: v })}
          options={[{ value: "me", label: tl("common.common.ya") }, { value: "none", label: tl("tasks.taskList.bezIspolnitelya2") }, ...p.people.map((x) => ({ value: x.id, label: x.name }))]} />
        <FilterSelect label={tl("common.more.biznes")} value={filters.business} onChange={(v) => setParam({ business: v })} options={[{ value: "polar", label: "Polar" }, { value: "homestory", label: "HomeStory" }]} />
        <FilterSelect label={tl("tasks.common.status")} value={filters.status} onChange={(v) => setParam({ status: v })} options={STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
        <FilterSelect label={tl("common.common.srok")} value={filters.due} onChange={(v) => setParam({ due: v })}
          options={[{ value: "overdue", label: tl("tasks.common.prosrocheno") }, { value: "today", label: tl("common.common.segodnya") }, { value: "tomorrow", label: tl("tasks.common.zavtra") }, { value: "week", label: tl("tasks.taskList.dney") }, { value: "none", label: tl("tasks.common.bezSroka") }]} />
        {p.labels.length > 0 && <FilterSelect label={tl("tasks.taskList.metka")} value={filters.label} onChange={(v) => setParam({ label: v })} options={p.labels.map((l) => ({ value: l, label: l }))} />}
        <FilterSelect label={tl("tasks.taskList.sort")} value={filters.sort} placeholder={tl("tasks.taskList.srok")} onChange={(v) => setParam({ sort: v })} options={[{ value: "priority", label: tl("tasks.common.prioritet") }, { value: "created", label: tl("tasks.taskList.novye") }]} />
        </div>
        <details className="w-full sm:hidden">
          <summary className="flex min-h-[40px] cursor-pointer list-none items-center rounded-full border border-line px-3 text-sm">{tl("tasks.taskList.filtry")}{activeFilters ? ` (${activeFilters})` : ""} ▾</summary>
          <div className="mt-2 flex flex-wrap gap-2">
        <FilterSelect label={tl("common.common.ispolnitel")} value={filters.assignee} onChange={(v) => setParam({ assignee: v })}
          options={[{ value: "me", label: tl("common.common.ya") }, { value: "none", label: tl("tasks.taskList.bezIspolnitelya2") }, ...p.people.map((x) => ({ value: x.id, label: x.name }))]} />
        <FilterSelect label={tl("common.more.biznes")} value={filters.business} onChange={(v) => setParam({ business: v })} options={[{ value: "polar", label: "Polar" }, { value: "homestory", label: "HomeStory" }]} />
        <FilterSelect label={tl("tasks.common.status")} value={filters.status} onChange={(v) => setParam({ status: v })} options={STATUS_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} />
        <FilterSelect label={tl("common.common.srok")} value={filters.due} onChange={(v) => setParam({ due: v })}
          options={[{ value: "overdue", label: tl("tasks.common.prosrocheno") }, { value: "today", label: tl("common.common.segodnya") }, { value: "tomorrow", label: tl("tasks.common.zavtra") }, { value: "week", label: tl("tasks.taskList.dney") }, { value: "none", label: tl("tasks.common.bezSroka") }]} />
        {p.labels.length > 0 && <FilterSelect label={tl("tasks.taskList.metka")} value={filters.label} onChange={(v) => setParam({ label: v })} options={p.labels.map((l) => ({ value: l, label: l }))} />}
        <FilterSelect label={tl("tasks.taskList.sort")} value={filters.sort} placeholder={tl("tasks.taskList.srok")} onChange={(v) => setParam({ sort: v })} options={[{ value: "priority", label: tl("tasks.common.prioritet") }, { value: "created", label: tl("tasks.taskList.novye") }]} />
          </div>
        </details>
        {activeFilters > 0 && <button type="button" className="text-sm text-primary" onClick={() => setParam({ assignee: null, business: null, status: null, due: null, label: null })}>{tl("tasks.taskList.sbrosit", { activeFilters })}</button>}
        <span className="ml-auto text-caption text-muted">{p.total > p.rows.length ? tl("tasks.taskList.iz", { length: p.rows.length, total: p.total }) : p.total}</span>
      </div>

      {p.view !== "done" && <QuickAdd defaults={filters.business ? { business: filters.business } : undefined} />}

      {p.rows.length === 0 ? (
        activeFilters ? <EmptyState type="filtered" action={<button className="btn-ghost" onClick={() => setParam({ assignee: null, business: null, status: null, due: null, label: null })}>{tl("tasks.taskList.sbrositFiltry")}</button>} />
          : p.view === "mine" ? <EmptyState type="done" text={tl("tasks.taskList.naSegodnyaUVas")} action={<Link className="btn-ghost" href="?view=open">{tl("tasks.taskList.vseOtkrytye")}</Link>} />
          : <EmptyState type="first" title={tl("tasks.taskList.zadachPokaNet")} text={tl("tasks.taskList.oniPoyavyatsyaSamiKogda")} action={<button type="button" className="btn-primary min-h-[44px]" onClick={() => document.querySelector<HTMLInputElement>("[data-quickadd]")?.focus()}>{tl("common.common.sozdatZadachu")}</button>} link={<Link href="/settings#rules" className="text-primary">{tl("tasks.taskList.kakieZadachiSozdayutsyaSami")}</Link>} />
      ) : p.mode === "board" ? (
        <Board rows={p.rows} {...rowProps} onMove={moveStatus} />
      ) : p.mode === "people" ? (
        <People rows={p.rows} {...rowProps} onAssign={reassign} />
      ) : (
        <div className="space-y-5">
          {(p.view === "done" ? [{ key: "none", label: tl("common.common.zakrytye") }] : DUE_GROUPS).map((g) => {
            const items = p.view === "done" ? p.rows : p.rows.filter((r) => dueGroup(r.dueAt) === g.key);
            if (!items.length) return null;
            return (
              <section key={g.key} aria-label={g.label}>
                <h2 className={clsx("mb-1.5 text-sm font-semibold", g.key === "overdue" && "text-bad-text")}>{g.label} <span className="num font-normal text-muted">{items.length}</span></h2>
                <div className="card divide-y divide-line overflow-hidden">{items.map((r) => <Row key={r.id} r={r} {...rowProps} />)}</div>
              </section>
            );
          })}
        </div>
      )}

      {selected.size > 0 && <BulkBar ids={[...selected]} people={p.people} isManager={p.isManager} onClear={() => setSelected(new Set())} labels={p.labels} />}

      <TaskSheet id={open} people={p.people} isManager={p.isManager} onClose={closeTask}
        onPrev={idx > 0 ? () => openTask(order[idx - 1].number) : undefined}
        onNext={idx >= 0 && idx < order.length - 1 ? () => openTask(order[idx + 1].number) : undefined} />
    </div>
  );
}

function FilterSelect({ label, value, options, onChange, placeholder = tl("tasks.taskList.vse") }: { label: string; value: string | null; options: { value: string; label: string }[]; onChange: (v: string | null) => void; placeholder?: string }) {
  const cur = options.find((o) => o.value === value);
  return (
    <label className={clsx("inline-flex min-h-[32px] items-center gap-1 rounded-full border px-2.5 text-sm", cur ? "border-primary/40 bg-primary/5" : "border-line")}>
      <span className="text-muted">{label}:</span>
      <select className="max-w-[140px] bg-transparent font-medium outline-none focus-visible:ring-2 focus-visible:ring-ink" value={value ?? ""} onChange={(e) => onChange(e.target.value || null)} aria-label={label}>
        <option value="">{placeholder}</option>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      {cur && <button type="button" aria-label={tl("tasks.taskList.ubratFiltr", { label })} className="text-muted hover:text-ink" onClick={() => onChange(null)}>✕</button>}
    </label>
  );
}

type RowProps = {
  people: Person[]; showBizRail: boolean; selected: Set<string>; onSelect: (id: string) => void; onDone: (r: TaskRowV) => void; onOpen: (n: number) => void; openKey: string | null;
};

function Row({ r, showBizRail, selected, onSelect, onDone, onOpen, openKey, compact }: RowProps & { r: TaskRowV; compact?: boolean }) {
  const due = dueText(r.dueAt);
  const closed = r.status === "done" || r.status === "cancelled";
  const isOpen = openKey === String(r.number) || openKey === r.id;
  const sel = selected.has(r.id);
  return (
    <div data-task-id={r.id} tabIndex={0} draggable onDragStart={(e) => e.dataTransfer.setData("text/task", r.id)}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) onOpen(r.number); }}
      className={clsx("group relative flex min-h-[44px] items-center gap-2 bg-white px-2 text-sm outline-none focus-visible:bg-primary/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink max-sm:min-h-[56px]",
        showBizRail && r.business && (r.business === "polar" ? "rail rail-polar" : "rail rail-homestory"), isOpen && "bg-primary/5 ring-2 ring-inset ring-primary", sel && "bg-primary/5")}>
      <input type="checkbox" checked={sel} onChange={() => onSelect(r.id)} aria-label={tl("tasks.taskList.vybratT", { number: r.number })}
        className={clsx("h-4 w-4 shrink-0", !sel && "opacity-0 group-hover:opacity-100 focus:opacity-100 max-sm:hidden")} />
      <button type="button" onClick={() => onDone(r)} aria-label={closed ? tl("tasks.taskList.otkrytSnovaT", { number: r.number }) : tl("tasks.taskList.gotovoT", { number: r.number })}
        className={clsx("flex h-5 w-5 shrink-0 items-center justify-center rounded border", r.status === "done" ? "border-ok bg-ok text-white" : "border-stone-3 hover:border-ok")}>
        {r.status === "done" && <Icon name="check" className="h-3.5 w-3.5" />}
      </button>
      <button type="button" onClick={() => onOpen(r.number)} className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left">
        {!compact && <span className="num shrink-0 text-xs text-muted">T-{r.number}</span>}
        <span className={clsx("min-w-0 truncate", closed && "text-muted line-through")} title={`T-${r.number} ${r.title}`}>{r.title}</span>
        {r.priority === "urgent" && <span className="chip shrink-0 bg-bad/10 text-bad-text">{tl("common.common.srochno")}</span>}
        {r.priority === "high" && <span className="chip shrink-0 bg-warn/15" title={tl("tasks.taskList.vysokiyPrioritet")}>!</span>}
        {r.reviewState === "requested" && !compact && <span className="chip shrink-0 bg-warn/15">{tl("tasks.taskList.naProverke")}</span>}
        {r.kind === "outbox" && !compact && <span className="chip shrink-0 bg-primary/10 text-primary">{tl("tasks.taskList.kOtpravke")}</span>}
      </button>
      {!compact && (
        <span className="hidden shrink-0 items-center gap-2 text-xs text-muted sm:flex">
          {r.refKey?.startsWith("rule:") && <span title={tl("tasks.taskList.sozdanoPravilom")}>⟳</span>}
          {r.contactName && <span className="max-w-[120px] truncate">{r.contactName}</span>}
          {r.orderNumber && <span>№{r.orderNumber}</span>}
          {r.comments > 0 && <span>💬{r.comments}</span>}
          {r.files > 0 && <span>📎{r.files}</span>}
          {r.checkTotal > 0 && <span className={r.checkDone === r.checkTotal ? "text-ok-text" : ""}>☑ {r.checkDone}/{r.checkTotal}</span>}
          {r.subtasks > 0 && <span>↳{r.subtasks}</span>}
          {showBizRail && r.business && <span>{BIZ_LABEL[r.business]}</span>}
        </span>
      )}
      {r.assigneeName && !compact && <span className="hidden shrink-0 sm:inline" title={r.assigneeName}><Avatar name={r.assigneeName} size={22} /></span>}
      {r.dueAt && <span suppressHydrationWarning className={clsx("shrink-0 text-right text-xs", compact ? "max-w-[84px] truncate" : "w-[104px] max-sm:w-auto", due.overdue && !closed ? "font-semibold text-bad-text" : "text-muted")}>{compact ? (due.overdue ? due.text.replace(/^\S+ /, "−") : due.text) : due.text}</span>}
    </div>
  );
}

function Board({ rows, onMove, ...rp }: RowProps & { rows: TaskRowV[]; onMove: (r: TaskRowV, s: TaskStatusV) => void }) {
  const cols = STATUS_OPTIONS.filter((s) => s.value !== "cancelled");
  const [over, setOver] = useState<string | null>(null);
  return (
    <>
      <div className="hidden gap-3 sm:grid sm:grid-cols-4">
        {cols.map((c) => {
          const items = rows.filter((r) => r.status === c.value);
          return (
            <section key={c.value} aria-label={c.label} data-column={c.value}
              onDragOver={(e) => { e.preventDefault(); setOver(c.value); }} onDragLeave={() => setOver(null)}
              onDrop={(e) => { e.preventDefault(); setOver(null); const r = rows.find((x) => x.id === e.dataTransfer.getData("text/task")); if (r) onMove(r, c.value); }}
              className={clsx("min-h-[200px] rounded-xl bg-surface-sunken p-2", over === c.value && "ring-2 ring-primary")}>
              <h2 className="mb-2 px-1 text-sm font-semibold">{c.label} <span className="num font-normal text-muted">{items.length}</span></h2>
              <div className="space-y-1.5">{items.map((r) => <div key={r.id} className="overflow-hidden rounded-lg border border-line"><Row r={r} {...rp} compact /></div>)}</div>
            </section>
          );
        })}
      </div>
      {/* <640 px: accordion by status, status changed through the card */}
      <div className="space-y-2 sm:hidden">
        {cols.map((c) => {
          const items = rows.filter((r) => r.status === c.value);
          return (
            <details key={c.value} open={c.value !== "done"} className="card overflow-hidden">
              <summary className="flex min-h-[48px] cursor-pointer items-center px-3 text-sm font-semibold">{c.label} <span className="num ml-1 font-normal text-muted">{items.length}</span></summary>
              <div className="divide-y divide-line">{items.map((r) => <Row key={r.id} r={r} {...rp} compact />)}</div>
            </details>
          );
        })}
      </div>
    </>
  );
}

function People({ rows, onAssign, ...rp }: RowProps & { rows: TaskRowV[]; onAssign: (r: TaskRowV, id: string | null) => void }) {
  const [over, setOver] = useState<string | null>(null);
  const cols: { id: string | null; name: string }[] = [...rp.people.map((x) => ({ id: x.id, name: x.name })), { id: null, name: tl("tasks.taskList.bezIspolnitelya2") }];
  const now = new Date();
  const part = (items: TaskRowV[]) => ({
    overdue: items.filter((r) => r.dueAt && new Date(r.dueAt) < now && r.reviewState !== "requested"),
    today: items.filter((r) => r.reviewState !== "requested" && (!r.dueAt || new Date(r.dueAt) >= now) && dueGroup(r.dueAt) === "today"),
    review: items.filter((r) => r.reviewState === "requested"),
    later: items.filter((r) => r.reviewState !== "requested" && (!r.dueAt || (new Date(r.dueAt) >= now && dueGroup(r.dueAt) !== "today"))),
  });
  const block = (title: string, items: TaskRowV[], tone?: string): ReactNode => items.length ? (
    <div>
      <h3 className={clsx("px-1 pb-1 pt-2 text-micro font-semibold", tone ?? "text-muted")}>{title} {items.length}</h3>
      <div className="space-y-1">{items.map((r) => <div key={r.id} className="overflow-hidden rounded-lg border border-line"><Row r={r} {...rp} compact /></div>)}</div>
    </div>
  ) : null;
  return (
    <div className="flex gap-3 overflow-x-auto pb-2 max-sm:flex-col">
      {cols.map((c) => {
        const items = rows.filter((r) => r.assigneeId === c.id && r.status !== "done" && r.status !== "cancelled");
        const g = part(items);
        const key = c.id ?? "none";
        return (
          <section key={key} aria-label={c.name} data-person={key}
            onDragOver={(e) => { e.preventDefault(); setOver(key); }} onDragLeave={() => setOver(null)}
            onDrop={(e) => { e.preventDefault(); setOver(null); const r = rows.find((x) => x.id === e.dataTransfer.getData("text/task")); if (r) onAssign(r, c.id); }}
            className={clsx("min-h-[160px] w-[300px] shrink-0 rounded-xl bg-surface-sunken p-2 max-sm:w-full", over === key && "ring-2 ring-primary")}>
            <h2 className="flex items-center gap-2 px-1 text-sm font-semibold">{c.id ? <Avatar name={c.name} size={24} /> : null}{c.name} <span className="num font-normal text-muted">{items.length}</span></h2>
            {block(tl("tasks.common.prosrocheno"), g.overdue, "text-bad-text")}
            {block(tl("common.common.segodnya"), g.today)}
            {block(tl("tasks.common.zhdetProverki"), g.review)}
            {block(tl("tasks.taskList.dalshe"), g.later)}
            {!items.length && <p className="px-1 pt-3 text-caption text-muted">{tl("tasks.taskList.peretaschiteZadachuSyudaChtoby")}</p>}
          </section>
        );
      })}
    </div>
  );
}

/** «Выбрано 6 · Исполнитель ▾ · Срок ▾ · Статус ▾ · ⋯ · ✕» + «Отменить» 8 с. */
function BulkBar({ ids, people, isManager, onClear, labels }: { ids: string[]; people: Person[]; isManager: boolean; onClear: () => void; labels: string[] }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = async (op: Record<string, unknown>, text: string) => {
    setBusy(true);
    try {
      const r = await taskApi<{ done: number; failed: { id: string; error: string }[]; before: unknown[] }>("/api/tasks/bulk", "POST", { ids, op });
      router.refresh(); onClear();
      toast.undo(tl("tasks.taskList.t2", { text, done: r.done, length: r.failed.length ? tl("tasks.taskList.neIzmeneno", { length: r.failed.length, error: r.failed[0].error }) : "" }), async () => {
        await taskApi("/api/tasks/bulk", "POST", { restore: r.before }); router.refresh();
      });
    } catch (e) { toast.show({ text: errorMessage(e, tl("tasks.taskList.neUdalosIzmenitZadachi")), tone: "bad" }); } finally { setBusy(false); }
  };
  const inDays = (n: number) => { const d = new Date(Date.now() + n * 86400_000); d.setHours(18, 0, 0, 0); return d.toISOString(); };
  const sel = "min-h-[36px] rounded-lg bg-white/10 px-2 text-sm text-white outline-none focus-visible:ring-2 focus-visible:ring-white [&>option]:text-ink";
  return (
    <div role="toolbar" aria-label={tl("tasks.taskList.massovyeDeystviya")} className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] z-fab mx-auto flex max-w-3xl flex-wrap items-center gap-2 rounded-2xl bg-ink px-3 py-2 text-sm text-white shadow-pop lg:bottom-6">
      <span className="font-semibold">{tl("tasks.taskList.vybrano", { length: ids.length })}</span>
      <select disabled={busy} className={sel} value="" aria-label={tl("common.common.ispolnitel")} onChange={(e) => { const v = e.target.value; if (v) void run({ assigneeId: v === "none" ? null : v }, tl("tasks.taskList.ispolnitelIzmenen")); }}>
        <option value="">{tl("tasks.taskList.ispolnitel")}</option>{people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}<option value="none">{tl("tasks.taskList.bezIspolnitelya2")}</option>
      </select>
      <select disabled={busy} className={sel} value="" aria-label={tl("common.common.srok")} onChange={(e) => { const v = e.target.value; if (v) void run({ dueAt: v === "none" ? null : inDays(Number(v)) }, tl("tasks.taskList.srokIzmenen")); }}>
        <option value="">{tl("tasks.taskList.srok2")}</option><option value="0">{tl("common.common.segodnya")}</option><option value="1">{tl("tasks.common.zavtra")}</option><option value="7">{tl("tasks.taskList.cherezNedelyu")}</option><option value="none">{tl("tasks.common.bezSroka")}</option>
      </select>
      <select disabled={busy} className={sel} value="" aria-label={tl("tasks.common.status")} onChange={(e) => { const v = e.target.value; if (v) void run({ status: v }, tl("tasks.taskList.status", { v: statusLabel(v) })); }}>
        <option value="">{tl("tasks.taskList.status2")}</option>{STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
      <select disabled={busy} className={sel} value="" aria-label={tl("tasks.taskList.esche")} onChange={(e) => {
        const v = e.target.value;
        if (v === "archive") void run({ archive: true }, tl("tasks.common.vArhive"));
        else if (v === "label") { const l = prompt(tl("tasks.taskList.metka2"), labels[0] ?? ""); if (l?.trim()) void run({ addLabel: l.trim() }, tl("tasks.taskList.metka3", { l: l.trim() })); }
      }}>
        <option value="">⋯</option><option value="label">{tl("tasks.taskList.dobavitMetku")}</option>{isManager && <option value="archive">{tl("tasks.common.vArhiv")}</option>}
      </select>
      <button type="button" className="ml-auto min-h-[36px] px-2" onClick={onClear} aria-label={tl("tasks.taskList.snyatVybor")}>✕</button>
    </div>
  );
}

/** The card in a non-modal Sheet (`?open=N`); «⤢» → /tasks/N. */
export function TaskSheet({ id, people, isManager, onClose, onPrev, onNext }: { id: string | null; people: Person[]; isManager: boolean; onClose: () => void; onPrev?: () => void; onNext?: () => void }) {
  const { data, error, reload } = useTaskCard(id);
  const t = data?.task;
  return (
    <Sheet open={!!id} onClose={onClose} onPrev={onPrev} onNext={onNext}
      title={t ? <span><Link href="/tasks" className="text-muted hover:text-ink">{tl("common.common.zadachi")}</Link> <span className="text-muted">/</span> T-{t.number}</span> : tl("common.common.zadacha")}
      expandHref={t ? `/tasks/${t.number}` : undefined}
      actions={data ? <TaskMenu data={data} reload={reload} isManager={isManager} /> : null}
>
      {error ? <EmptyState type="error" text={error} action={<button className="btn-ghost" onClick={() => void reload()}>{tl("common.common.povtorit")}</button>} bare />
        : !data ? <EmptyState type="loading" rows={6} bare />
        : <TaskCardBody data={data} people={people} reload={reload} isManager={isManager} />}
    </Sheet>
  );
}
