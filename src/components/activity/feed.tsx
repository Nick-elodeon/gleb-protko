"use client";
/**
 * «Активность» (`EntityActivity`, SPEC §2.2, 1B.5–1B.6): chips Всё · Комментарии · Изменения · ИИ и автоматика (hidden
 * until there is something) · Клиент; oldest at the top, newest above the pinned composer; «Показать ранее» by cursor.
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import clsx from "clsx";
import { Icon } from "../ui";
import { useToast } from "../ui/toast";
import { api } from "@/lib/api-client";
import type { ActivityFilter, ActivityItem, ActivityPage, AttachmentDTO, ChangeItem, CommentItem } from "@/lib/activity/types";
import { Composer, MentionInput, type MentionValue } from "./composer";
import { Lightbox } from "./lightbox";
import { Face, FilterChip, Thumb, activityChanged, fullTime, onActivityChanged, when } from "./shared";
import type { EntityActivityProps } from "./types";

const CHIPS: { key: ActivityFilter; label: string; need?: keyof ActivityPage["has"] }[] = [
  { key: "all", label: "Всё" },
  { key: "comments", label: "Комментарии" },
  { key: "changes", label: "Изменения" },
  { key: "auto", label: "ИИ и автоматика", need: "auto" },
  { key: "client", label: "Клиент", need: "client" },
];

export function EntityActivity({ type, id, compact, defaultFilter = "all", composer = true }: EntityActivityProps) {
  const [filter, setFilter] = useState<ActivityFilter>(defaultFilter);
  const [items, setItems] = useState<ActivityItem[] | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [has, setHas] = useState<ActivityPage["has"] | null>(null);
  const [canComment, setCanComment] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [showAll, setShowAll] = useState(!compact);
  const [box, setBox] = useState<{ list: AttachmentDTO[]; i: number } | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const base = `/api/entities/${type}/${encodeURIComponent(id)}/activity`;

  const seq = useRef(0);
  const load = useCallback(async (f: ActivityFilter = filter) => {
    const my = ++seq.current;
    try {
      const p = await api<ActivityPage>(`${base}?filter=${f}`);
      if (my !== seq.current) return; // a newer request (another chip) wins
      setItems(p.items); setCursor(p.nextCursor); setHas(p.has); setCanComment(p.canComment); setErr(null);
    } catch (e) { if (my === seq.current) setErr(e instanceof Error ? e.message : "Не удалось загрузить активность"); }
  }, [base, filter]);

  useEffect(() => { setItems(null); void load(filter); }, [filter, load]);
  useEffect(() => onActivityChanged({ type, id }, () => void load()), [type, id, load]);
  useEffect(() => {
    const f = () => { if (document.visibilityState === "visible") void load(); };
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, [load]);

  async function older() {
    if (!cursor) return;
    setMore(true);
    const my = seq.current;
    try {
      const p = await api<ActivityPage>(`${base}?filter=${filter}&cursor=${encodeURIComponent(cursor)}`);
      if (my !== seq.current) return;
      setItems((l) => [...(l ?? []), ...p.items]); setCursor(p.nextCursor);
    } catch (e) { setErr(e instanceof Error ? e.message : "Не удалось загрузить"); } finally { setMore(false); }
  }

  const chronological = useMemo(() => [...(items ?? [])].reverse(), [items]);
  const visible = !showAll && chronological.length > 5 ? chronological.slice(-5) : chronological;
  const hidden = chronological.length - visible.length;

  return (
    <section aria-label="Активность" className="min-w-0" data-testid="entity-activity">
      {/* В кратком виде заголовок даёт карточка («Последняя активность»): второй заголовок «Активность» не нужен. */}
      <div className={clsx("mb-2 flex items-center gap-2", compact && "justify-end")}>
        {!compact && <h3 className="text-body font-semibold text-ink">Активность</h3>}
        <WatchButton type={type} id={id} />
      </div>
      <div className="-mx-1 mb-3 flex gap-1 overflow-x-auto px-1 pb-1" role="group" aria-label="Фильтр активности">
        {CHIPS.filter((c) => !c.need || has?.[c.need] || filter === c.key).map((c) => (
          <FilterChip key={c.key} on={filter === c.key} onClick={() => setFilter(c.key)} testId={`chip-${c.key}`}>{c.label}</FilterChip>
        ))}
      </div>
      {err && <p className="mb-2 text-sm text-bad-text">{err} <button type="button" className="underline" onClick={() => void load()}>Повторить</button></p>}
      {!items && !err && <div className="space-y-3">{[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-surface-sunken" />)}</div>}
      {items && (
        <ol className="space-y-3" aria-live="polite">
          {(cursor || hidden > 0) && (
            <li>
              <button type="button" className="text-sm text-primary hover:underline" disabled={more}
                onClick={() => (hidden > 0 ? setShowAll(true) : void older())}>
                {more ? "Загрузка…" : hidden > 0 ? `Показать ранее (${hidden}${cursor ? "+" : ""})` : "Показать ранее"}
              </button>
            </li>
          )}
          {!items.length && (
            <li className="rounded-lg border border-dashed border-line px-3 py-4 text-sm text-muted">
              {filter === "all" ? "Пока тихо. Напишите комментарий — коллеги с @ получат уведомление." : "Здесь пока ничего нет."}
            </li>
          )}
          {visible.map((it) => (
            <li key={it.id} id={it.kind === "comment" ? `c-${it.id}` : undefined}>
              <Row it={it} type={type} id={id} canComment={canComment} onOpen={(list, i) => setBox({ list, i })} reload={() => void load()} />
            </li>
          ))}
        </ol>
      )}
      <div ref={bottom} />
      {composer && canComment && <div className={clsx("mt-3", !compact && "sticky bottom-0 z-sticky bg-gradient-to-t from-white via-white pt-2")}><Composer type={type} id={id} /></div>}
      {composer && items && !canComment && <p className="mt-3 text-xs text-muted">Только просмотр: комментировать здесь вы не можете.</p>}
      {box && <Lightbox items={box.list} index={box.i} onIndex={(i) => setBox({ ...box, i })} onClose={() => setBox(null)} onChanged={() => activityChanged({ type, id })} />}
    </section>
  );
}

function Row({ it, type, id, canComment, onOpen, reload }: { it: ActivityItem; type: string; id: string; canComment: boolean; onOpen: (l: AttachmentDTO[], i: number) => void; reload: () => void }) {
  if (it.kind === "comment") return <CommentRow c={it} type={type} id={id} canComment={canComment} onOpen={onOpen} reload={reload} />;
  if (it.kind === "change") return <ChangeRow c={it} />;
  if (it.kind === "attachment") {
    const list = [it.attachment, ...(it.more ?? [])].reverse();
    const n = list.length;
    const what = list.every((a) => a.kind === "image") ? (n > 1 ? `${n} фото` : "фото") : n > 1 ? `${n} файла(ов)` : "файл";
    return (
      <div className="flex items-start gap-2 text-sm text-ink-2">
        <span className="mt-0.5 w-7 text-center text-muted" aria-hidden>📎</span>
        <div className="min-w-0">
          <p><span className="font-medium text-ink">{it.actor.name}</span> добавил(а) {what}{n === 1 && it.attachment.tag ? ` · ${it.attachment.tag}` : ""} <time className="text-xs text-muted" title={fullTime(it.at)}>· {when(it.at)}</time></p>
          <div className="mt-1 flex flex-wrap gap-1.5">{list.slice(0, 8).map((a, i) => <Thumb key={a.id} a={a} size={64} onClick={() => onOpen(list, i)} />)}
            {n > 8 && <button type="button" className="flex h-16 w-16 items-center justify-center rounded-lg border border-line text-xs text-muted" onClick={() => onOpen(list, 8)}>+{n - 8}</button>}</div>
        </div>
      </div>
    );
  }
  if (it.kind === "client_message") {
    return (
      <div className={clsx("flex items-start gap-2 rounded-xl px-3 py-2 text-sm", it.direction === "in" ? "bg-surface-sunken" : "bg-surface")}>
        <span className="mt-0.5 text-muted" aria-hidden>✉</span>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-muted"><span className="font-medium text-ink">{it.direction === "in" ? it.actor.name : `${it.actor.name} → клиенту`}</span> · {it.channel} · <time title={fullTime(it.at)}>{when(it.at)}</time></p>
          <p className="mt-0.5 whitespace-pre-wrap break-words text-ink">{it.text ? `«${it.text}»` : "—"}</p>
          {it.direction === "in" && <Link href={it.href} className="mt-1 inline-block text-xs font-medium text-primary hover:underline">Ответить в Переписке</Link>}
        </div>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2 text-sm text-ink-2">
      <span className={clsx("mt-0.5 w-7 text-center", it.kind === "ai" ? "text-ai" : "text-muted")} aria-hidden>{it.kind === "ai" ? "✦" : "⟳"}</span>
      <p className="min-w-0"><span className="font-medium text-ink">{it.actor.name}</span> {it.text} <time className="text-xs text-muted" title={fullTime(it.at)}>· {when(it.at)}</time></p>
    </div>
  );
}

function ChangeRow({ c }: { c: ChangeItem }) {
  const [open, setOpen] = useState(false);
  const first = c.changes[0];
  const rest = c.changes.length - 1;
  if (c.action === "note") {
    // Событие истории («Сделка «…»: Замер выполнен», «Оплата 600 €») или изменение без человека: фраза, потом кто и когда.
    const one = c.changes.length === 1 && !first.field.startsWith("consent.") ? first : null;
    return (
      <div className="flex items-start gap-2 text-sm text-ink-2" data-testid="change-row">
        <span className="mt-0.5 w-7 text-center text-muted" aria-hidden>·</span>
        <p className="min-w-0">
          {c.summary}{one && <>: <Val v={one.from} /> → <Val v={one.to} strong /></>}
          {" "}<time className="text-xs text-muted" title={fullTime(c.at)}>· {c.actor.name ? `${c.actor.name}, ` : ""}{when(c.at)}</time>
        </p>
      </div>
    );
  }
  return (
    <div className="flex items-start gap-2 text-sm text-ink-2" data-testid="change-row">
      <span className="mt-0.5 w-7 text-center text-muted" aria-hidden>·</span>
      <div className="min-w-0">
        <p>
          <span className="font-medium text-ink">{c.actor.name}</span>{" "}
          {c.action === "update" && first ? <>изменил(а) «{first.label}» <Val v={first.from} /> → <Val v={first.to} strong /></> : c.summary}
          {" "}<time className="text-xs text-muted" title={fullTime(c.at)}>· {when(c.at)}</time>
        </p>
        {c.action !== "update" && c.changes.length > 0 && c.action !== "create" && (
          <ul className="text-xs text-muted">{c.changes.slice(0, 3).map((x) => <li key={x.field}>«{x.label}» {x.from} → {x.to}</li>)}</ul>
        )}
        {c.action === "update" && rest > 0 && (
          <>
            <button type="button" className="text-xs text-primary hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? "Свернуть" : `+ ещё ${rest} ${rest === 1 ? "изменение" : rest < 5 ? "изменения" : "изменений"} ▸`}
            </button>
            {open && <ul className="mt-1 space-y-0.5 text-xs">{c.changes.slice(1).map((x) => <li key={x.field}>«{x.label}» <Val v={x.from} /> → <Val v={x.to} strong /></li>)}</ul>}
          </>
        )}
      </div>
    </div>
  );
}

const Val = ({ v, strong }: { v: string; strong?: boolean }) => <span className={clsx("tabular-nums", strong ? "font-medium text-ink" : "text-muted line-through decoration-muted/40")}>{v}</span>;

/** Body with @mentions and #refs highlighted (only the ones recorded on the comment). */
function Body({ c }: { c: CommentItem }) {
  const parts: ReactNode[] = [];
  const tokens = [
    ...c.mentions.map((m) => ({ t: `@${m.name}`, node: <span className="rounded bg-primary/10 px-0.5 font-medium text-primary">@{m.name}</span> })),
    ...c.refs.map((r) => ({ t: `#${r.title}`, node: <Link href={r.href} className="rounded bg-surface-sunken px-1 font-medium text-ink hover:underline">#{r.title}</Link> })),
  ].sort((a, b) => b.t.length - a.t.length);
  let rest = c.body;
  let k = 0;
  while (rest) {
    let best: { i: number; tok: (typeof tokens)[number] } | null = null;
    for (const tok of tokens) {
      const i = rest.indexOf(tok.t);
      if (i >= 0 && (!best || i < best.i)) best = { i, tok };
    }
    if (!best) { parts.push(rest); break; }
    parts.push(rest.slice(0, best.i));
    parts.push(<Fragment key={k++}>{best.tok.node}</Fragment>);
    rest = rest.slice(best.i + best.tok.t.length);
  }
  return <p className="whitespace-pre-wrap break-words text-sm text-ink">{parts}</p>;
}

function CommentRow({ c, type, id, canComment, onOpen, reload, reply }: { c: CommentItem; type: string; id: string; canComment: boolean; onOpen: (l: AttachmentDTO[], i: number) => void; reload: () => void; reply?: boolean }) {
  const toast = useToast();
  const [replying, setReplying] = useState(false);
  const [editing, setEditing] = useState<MentionValue | null>(null);
  const [menu, setMenu] = useState(false);
  const seen = c.seenBy.length;
  const iSaw = c.seenByMe;

  async function seenIt() {
    try { await api(`/api/comments/${c.id}/seen`, { method: "POST" }); reload(); } catch (e) { toast.error(e); }
  }
  async function remove() {
    setMenu(false);
    try {
      await api(`/api/comments/${c.id}`, { method: "DELETE" });
      activityChanged({ type, id });
      toast.show({ text: "Комментарий удалён", tone: "ok", ms: 8000, action: { label: "Вернуть", onClick: () => { void api(`/api/comments/${c.id}/restore`, { method: "POST" }).then(() => activityChanged({ type, id }), (e) => toast.error(e)); } } });
    } catch (e) { toast.error(e); }
  }
  async function saveEdit() {
    if (!editing) return;
    try {
      await api(`/api/comments/${c.id}`, { method: "PATCH", body: { body: editing.text, mentions: editing.mentions.filter((m) => editing.text.includes(`@${m.name}`)).map((m) => m.id) } });
      setEditing(null); reload();
    } catch (e) { toast.error(e); }
  }
  async function toTask() {
    setMenu(false);
    try {
      await api("/api/tasks", { method: "POST", body: { title: c.body.split("\n")[0].slice(0, 200) || "Задача из комментария", sourceCommentId: c.id } });
      toast.ok("Задача создана");
      activityChanged({ type, id });
    } catch (e) { toast.error(e, "Не удалось создать задачу из комментария"); }
  }
  function copyLink() {
    setMenu(false);
    const url = `${location.origin}${location.pathname}${location.search}#c-${c.id}`;
    void navigator.clipboard?.writeText(url).then(() => toast.ok("Ссылка скопирована"), () => toast.show({ text: url, tone: "neutral" }));
  }

  return (
    <div className={clsx("flex items-start gap-2", reply && "mt-2")} data-testid="comment">
      <Face name={c.actor.name} size={reply ? 24 : 28} />
      <div className="min-w-0 flex-1">
        <p className="text-xs text-muted">
          <span className="text-sm font-semibold text-ink">{c.actor.name}</span> · <time title={fullTime(c.at)}>{when(c.at)}</time>{c.editedAt && !c.deleted ? " · изменено" : ""}
        </p>
        {c.deleted
          ? <p className="text-sm italic text-muted">Комментарий удалён</p>
          : editing
            ? (
              <div className="mt-1 rounded-xl border border-primary px-2">
                <MentionInput type={type} id={id} value={editing} onChange={setEditing} onSubmit={saveEdit} autoFocus onEscape={() => setEditing(null)} />
                <div className="flex justify-end gap-2 pb-2 text-xs"><button type="button" className="btn-quiet" onClick={() => setEditing(null)}>Отмена</button><button type="button" className="btn-primary !min-h-[32px]" onClick={saveEdit}>Сохранить</button></div>
              </div>
            )
            : <Body c={c} />}
        {c.attachments.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">{c.attachments.map((a, i) => <Thumb key={a.id} a={a} size={96} onClick={() => onOpen(c.attachments, i)} />)}</div>
        )}
        {!c.deleted && (
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-muted">
            <button type="button" onClick={seenIt} disabled={iSaw || c.mine} aria-pressed={iSaw}
              className={clsx("min-h-[28px] hover:text-ink", iSaw && "text-ok-text")} title={seen ? `Видели: ${c.seenBy.map((s) => s.name).join(", ")}` : "Отметить, что видели"}>
              ✓ {seen ? seen : "Видел"}
            </button>
            {!reply && canComment && <button type="button" className="min-h-[28px] hover:text-ink" onClick={() => setReplying(true)}>Ответить</button>}
            <span className="relative">
              <button type="button" className="min-h-[28px] px-1 hover:text-ink" aria-label="Действия с комментарием" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><Icon name="more" className="h-4 w-4" /></button>
              {menu && (
                <div role="menu" className="absolute left-0 z-menu mt-1 w-48 overflow-hidden rounded-xl border border-line bg-white py-1 text-sm text-ink shadow-pop" onMouseLeave={() => setMenu(false)}>
                  {canComment && <button role="menuitem" type="button" className="block w-full px-3 py-2 text-left hover:bg-surface" onClick={toTask}>Сделать задачей</button>}
                  {c.canEdit && <button role="menuitem" type="button" className="block w-full px-3 py-2 text-left hover:bg-surface" onClick={() => { setMenu(false); setEditing({ text: c.body, mentions: c.mentions, refs: c.refs }); }}>Изменить</button>}
                  <button role="menuitem" type="button" className="block w-full px-3 py-2 text-left hover:bg-surface" onClick={copyLink}>Ссылка</button>
                  {c.canDelete && <button role="menuitem" type="button" className="block w-full px-3 py-2 text-left text-bad-text hover:bg-surface" onClick={remove}>Удалить</button>}
                </div>
              )}
            </span>
          </div>
        )}
        {c.replies.length > 0 && (
          <div className="mt-1 border-l-2 border-line pl-3">
            {c.replies.map((r) => <CommentRow key={r.id} c={r} type={type} id={id} canComment={canComment} onOpen={onOpen} reload={reload} reply />)}
          </div>
        )}
        {replying && <Composer type={type as EntityActivityProps["type"]} id={id} parentId={c.id} autoFocus onPosted={() => setReplying(false)} onCancel={() => setReplying(false)} />}
      </div>
    </div>
  );
}

/** «Следить / Не следить» + watcher avatars (1B.7). */
export function WatchButton({ type, id }: { type: string; id: string }) {
  const toast = useToast();
  const [st, setSt] = useState<{ watching: boolean; muted: boolean; watchers: { id: string; name: string }[] } | null>(null);
  const url = `/api/entities/${type}/${encodeURIComponent(id)}/subscription`;
  const load = useCallback(() => { void api<typeof st>(url).then(setSt, () => setSt(null)); }, [url]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => onActivityChanged({ type, id }, (w) => { if (w !== "files") load(); }), [type, id, load]);
  if (!st) return null;
  async function toggle() {
    try { setSt(await api<NonNullable<typeof st>>(url, { method: st!.watching ? "DELETE" : "POST" })); } catch (e) { toast.error(e); }
  }
  return (
    <div className="ml-auto flex items-center gap-2" data-testid="watchers">
      <span className="flex -space-x-1.5" title={st.watchers.length ? `Следят: ${st.watchers.map((w) => w.name).join(", ")}` : "Никто не следит"}>
        {st.watchers.slice(0, 4).map((w) => <Face key={w.id} name={w.name} size={22} className="ring-2 ring-white" />)}
        {st.watchers.length > 4 && <span className="inline-flex h-[22px] items-center rounded-full bg-surface-sunken px-1.5 text-micro text-muted ring-2 ring-white">+{st.watchers.length - 4}</span>}
      </span>
      <button type="button" className="btn-quiet !min-h-[32px] !px-2 text-xs" onClick={toggle} aria-pressed={st.watching}>
        <Icon name="bell" className="h-3.5 w-3.5" /> {st.watching ? "Не следить" : "Следить"}
      </button>
    </div>
  );
}
