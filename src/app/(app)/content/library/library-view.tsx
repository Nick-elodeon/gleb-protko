"use client";
import { newCarouselHref } from "@/lib/content/carousel/quick-start";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import clsx from "clsx";
import { t } from "@/i18n";
import { api, errorMessage } from "@/lib/api-client";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm";
import { useToast } from "@/components/ui/toast";
import { DateSections } from "@/components/ui/date-sections";
import { withReturnTo } from "@/lib/ui/return-to";
import { HIDDEN_WHEN_EMPTY, LIBRARY_SORTS, SHOWN_STATUSES } from "@/lib/content/d/library-status";
import { countsHeadline } from "@/lib/content/counts-text";
import { LibraryToolbar } from "./library-toolbar";
import { LibraryBulkBar } from "./library-bulk";
import { ManageTags } from "./library-tags";
import { LibraryCard } from "./library-card";
import { VideoDrafts, type VideoDraftProject } from "./video-drafts";
import { LAYOUT_KEY, PAGE, bizName, formatLabel, libraryUrl, reelGroups, settledText, statusLabel, titleOf, type Best, type Item, type Layout, type LibrarySort, type Resp, type Tag } from "./library-types";

type Post = { changed?: number; skipped?: number; note?: string; tag?: Tag; changedIds?: string[] };
type Settled = { id: string; title: string; format: Item["format"]; outcome: "ready" | "failed" | "stopped" };
type DraftCount = { n: number; projects: VideoDraftProject[] } | { error: true } | null;

/** Показывает детей, только если ожидание затянулось: обновление быстрее ~300 мс не мигает скелетом (SA AfterDelay). */
function AfterDelay({ children }: { children: React.ReactNode }) {
  const [shown, setShown] = useState(false);
  useEffect(() => { const x = window.setTimeout(() => setShown(true), 300); return () => window.clearTimeout(x); }, []);
  return shown ? <>{children}</> : null;
}

export function LibraryView({ businesses, writable, scope = "all", threads = false, video = false, initial = null }: { businesses: string[]; writable: string[]; scope?: string; threads?: boolean; video?: boolean;
  /** Round 7: the first answer, rendered on the server — the filter counts are there in the first paint (they appeared after a delay). */
  initial?: Resp | null }) {
  const canWrite = writable.length > 0;
  const canWriteIn = (b: string) => writable.includes(b);
  const toast = useToast();
  const router = useRouter();
  const sp = useSearchParams();
  // Бизнес — из общего переключателя в шапке: своего второго фильтра «Оба бизнеса» здесь нет.
  const biz = scope === "polar" || scope === "homestory" ? scope : "";
  const [data, setData] = useState<Resp | null>(initial);
  const [best, setBest] = useState<Best[]>([]);
  const [q, setQ] = useState(sp.get("q") ?? ""), [status, setStatus] = useState(sp.get("status") ?? ""), [format, setFormat] = useState(sp.get("format") ?? "");
  const [fav, setFav] = useState(sp.get("fav") === "1"), [tag, setTag] = useState(sp.get("tag") ?? "");
  const [sort, setSort] = useState<LibrarySort>((LIBRARY_SORTS as readonly string[]).includes(sp.get("sort") ?? "") ? (sp.get("sort") as LibrarySort) : "new");
  const [layout, setLayout] = useState<Layout>("grid");
  const [selecting, setSelecting] = useState(false);
  // Выбор переживает смену фильтра (SA): отмеченное остаётся отмеченным, пока человек сам не снимет.
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [bulk, setBulk] = useState({ busy: false, result: "" });
  const [err, setErr] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [delIds, setDelIds] = useState<string[] | null>(null);
  // «⋯ → Удалить» of one card: a dialog naming it, then a soft delete with «Отменить» (owner 13.12)
  const [delOne, setDelOne] = useState<Item | null>(null);
  const [archived, setArchived] = useState(sp.get("archived") === "1");
  const [delTag, setDelTag] = useState<Tag | null>(null);
  const [live, setLive] = useState<Record<string, number | null>>({});
  const [settled, setSettled] = useState<Settled[]>([]);
  const searchRef = useRef<HTMLInputElement>(null);
  // другой бизнес в шапке: отмеченное в прежнем списке больше не видно и не должно попасть под массовое действие
  useEffect(() => { setPicked(new Set()); }, [biz]);
  const seq = useRef(0);
  const anotherLock = useRef(false);
  const launchKeys = useRef(new Map<string, string>());

  useEffect(() => { try { const v = localStorage.getItem(LAYOUT_KEY); if (v === "list" || v === "grid") setLayout(v); } catch { /* необязательно */ } }, []);
  const chooseLayout = (v: Layout) => { setLayout(v); try { localStorage.setItem(LAYOUT_KEY, v); } catch { /* необязательно */ } };

  // Фильтры живут в адресе: «Назад» из карточки возвращает на те же фильтры (returnTo), ссылкой можно поделиться.
  const here = libraryUrl({ q, status, format, fav, tag, sort, archived });
  useEffect(() => { try { window.history.replaceState(window.history.state, "", here); } catch { /* только адресная строка */ } }, [here]);

  const params = useCallback((offset: number) => {
    const p = new URLSearchParams();
    if (q.trim()) p.set("q", q.trim());
    if (status) p.set("status", status);
    if (format) p.set("format", format);
    if (biz) p.set("business", biz);
    if (fav) p.set("favorite", "1");
    if (tag) p.set("tag", tag);
    if (sort !== "new") p.set("sort", sort);
    if (archived) p.set("archived", "1");
    if (offset) p.set("offset", String(offset));
    p.set("limit", String(PAGE));
    return p;
  }, [q, status, format, biz, fav, tag, sort, archived]);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try { const r = await api<Resp>(`/api/content/library?${params(0)}`); if (mine === seq.current) { setData(r); setErr(null); } }
    catch (e) { if (mine === seq.current) setErr(errorMessage(e, t("content.libraryView.neZagruzilos"))); }
  }, [params]);
  useEffect(() => { const x = setTimeout(() => void load(), q ? 250 : 0); return () => clearTimeout(x); }, [load, q]);
  // montage drafts (projects not yet in a post) — counted here so «Видео» knows whether to say «черновики выше», and «Все» can show them too
  const [drafts, setDrafts] = useState<DraftCount>(null);
  const loadDrafts = useCallback(async () => {
    if (!video) return;
    try { const r = await api<{ projects: VideoDraftProject[] }>("/api/video/projects"); const mine = r.projects.filter((p) => !p.postId && (!biz || p.business === biz)); setDrafts({ n: mine.length, projects: mine }); }
    catch { setDrafts({ error: true }); }
  }, [video, biz]);
  useEffect(() => { void loadDrafts(); }, [loadDrafts]);
  const draftN = drafts && "n" in drafts ? drafts.n : 0;
  // one read of the projects for the whole page: VideoDrafts gets the list (null = still loading) instead of fetching it again
  const draftList: VideoDraftProject[] | null = drafts && "projects" in drafts ? drafts.projects : drafts && "error" in drafts ? [] : null;
  useEffect(() => { api<{ best: Best[] }>(`/api/content/library?view=best${biz ? `&business=${biz}` : ""}`).then((r) => setBest(r.best)).catch(() => setBest([])); }, [biz]);

  async function loadMore() {
    if (!data) return;
    setMore(true);
    try { const r = await api<Resp>(`/api/content/library?${params(data.items.length)}`); setData((d) => d && { ...r, items: [...d.items, ...r.items.filter((i) => !d.items.some((x) => x.id === i.id))] }); }
    catch (e) { toast.error(e); } finally { setMore(false); }
  }

  // Карточки «создаётся N%»: ход работы читается раз в 4 с, пока вкладка видна; когда сборка закончилась — тост с итогом (готова / не создалась / остановлена).
  // Пост, который пропал из ответа (удалён), больше не опрашивается: страница перечитывается.
  const building = useMemo(() => (data?.items ?? []).filter((i) => i.shown === "generating").map((i) => i.id), [data]);
  const itemsRef = useRef<Item[]>([]);
  itemsRef.current = data?.items ?? [];
  useEffect(() => {
    if (!building.length) return;
    let stop = false;
    const tick = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const r = await api<{ progress: Record<string, { status: string; shown: string; hasOutput: boolean; percent: number | null }> }>(`/api/content/library?view=progress&ids=${building.join(",")}`);
        if (stop) return;
        setLive((cur) => { const n = { ...cur }; for (const [id, v] of Object.entries(r.progress)) n[id] = v.percent; return n; });
        const gone = building.filter((id) => !r.progress[id]);
        const done = Object.entries(r.progress).filter(([, v]) => v.status !== "generating");
        if (done.length) setSettled((cur) => [...cur, ...done.map(([id, v]) => ({ id, title: itemsRef.current.find((i) => i.id === id) ? titleOf(itemsRef.current.find((i) => i.id === id)!) : "", format: itemsRef.current.find((i) => i.id === id)?.format ?? "carousel", outcome: (v.shown === "failed" || v.shown === "creation_failed" ? "failed" : v.hasOutput ? "ready" : "stopped") as Settled["outcome"] }))]);
        if (done.length || gone.length) await load();
      } catch { /* следующий опрос */ }
    };
    const x = window.setInterval(() => void tick(), 4000);
    const vis = () => { if (document.visibilityState === "visible") void tick(); };
    document.addEventListener("visibilitychange", vis);
    return () => { stop = true; window.clearInterval(x); document.removeEventListener("visibilitychange", vis); };
  }, [building, load]);

  // «/» — в поиск, как в SA (не из полей ввода и не с модификаторами)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target;
      if (el instanceof HTMLElement && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/u.test(el.tagName))) return;
      e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const items = data?.items ?? [];
  const tags = data?.tags ?? [];
  const tagName = (id: string) => tags.find((x) => x.id === id)?.name ?? "";
  // the format chips are sections, not a filter: an empty «Видео» says «no video posts yet», never «nothing found / reset filters» (P1-16)
  const filtered = Boolean(q.trim() || status || fav || tag || archived);
  const byId = (id: string) => items.find((i) => i.id === id);
  const post = useCallback(async (body: Record<string, unknown>) => api<Post>("/api/content/library", { method: "POST", body }), []);
  const chunks = (ids: string[]) => Array.from({ length: Math.ceil(ids.length / 100) }, (_, k) => ids.slice(k * 100, k * 100 + 100));

  /** Обратимое действие над постами (избранное, тег): откат трогает только то, что действие реально изменило (`changedIds` с сервера). */
  async function reversible(ids: string[], forward: Record<string, unknown>, back: Record<string, unknown>, ok: string) {
    if (!ids.length || bulk.busy) return;
    setBulk({ busy: true, result: "" });
    try {
      let skipped = 0; const changed: string[] = [];
      for (const c of chunks(ids)) { const r = await post({ ...forward, ids: c }); skipped += r.skipped ?? 0; changed.push(...(r.changedIds ?? [])); }
      const text = skipped ? `${ok} ${t("content.libraryView.propushenoDrugogoBiznesa", { n: skipped })}` : ok;
      setBulk({ busy: false, result: text });
      if (changed.length) toast.undo(text, async () => { for (const c of chunks(changed)) await post({ ...back, ids: c }); await load(); });
      await load();
    } catch (e) { setBulk({ busy: false, result: "" }); toast.error(e); }
  }
  const favorite = (ids: string[], on: boolean) => reversible(ids, { action: "favorite", on }, { action: "favorite", on: !on }, on ? t("content.libraryView.dobavlenoVIzbrannoe", { n: ids.length }) : t("content.libraryView.ubranoIzIzbrannogo", { n: ids.length }));
  const pickedVisible = () => items.filter((i) => picked.has(i.id)).map((i) => i.id);
  const tagIds = (tagId: string, mode: "add" | "remove") => reversible(pickedVisible(), { action: mode === "add" ? "addTag" : "removeTag", tagId }, { action: mode === "add" ? "removeTag" : "addTag", tagId }, t("content.libraryView.tegiObnovleny", { n: pickedVisible().length }));
  async function createAndAdd(name: string) {
    const first = byId(pickedVisible()[0]);
    const business = biz || first?.business || businesses[0];
    setBulk({ busy: true, result: "" });
    try { const r = await post({ action: "createTag", business, name }); setBulk({ busy: false, result: "" }); if (r.tag) { await load(); await tagIds(r.tag.id, "add"); } }
    catch (e) { setBulk({ busy: false, result: "" }); toast.error(e); }
  }
  async function remove(ids: string[]) {
    setBulk({ busy: true, result: "" });
    try {
      let changed = 0, skipped = 0; const gone: string[] = [];
      for (const c of chunks(ids)) { const r = await post({ action: "delete", ids: c }); changed += r.changed ?? 0; skipped += r.skipped ?? 0; gone.push(...(r.changedIds ?? [])); }
      const text = [changed ? t("content.libraryView.udaleno", { n: changed }) : "", skipped ? t("content.libraryView.neUdaleno", { n: skipped }) : ""].filter(Boolean).join(" ");
      // всё удалено — отметки снимаются; что-то осталось — выбор сохраняется, чтобы было видно, что именно не удалилось
      if (!skipped) setPicked((cur) => new Set([...cur].filter((id) => !ids.includes(id))));
      setBulk({ busy: false, result: text });
      // soft delete (owner 13.12): «Отменить» brings back exactly what was deleted
      if (gone.length) toast.undo(text, async () => { for (const c of chunks(gone)) await post({ action: "restore", ids: c }); await load(); }, 10_000); else toast.ok(text);
      await load();
    } catch (e) { setBulk({ busy: false, result: "" }); toast.error(e); await load(); }
    setDelIds(null);
  }
  /** One card's delete from «⋯»: soft on the server, the toast's «Отменить» (10 s) brings it back. */
  async function removeOne(it: Item) {
    setBulk({ busy: true, result: "" });
    try {
      await post({ action: "delete", ids: [it.id] });
      setBulk({ busy: false, result: "" });
      toast.undo(t("content.libMenu.deleted", { title: titleOf(it) }), async () => { await post({ action: "restore", ids: [it.id] }); await load(); }, 10_000);
      setPicked((cur) => { const n = new Set(cur); n.delete(it.id); return n; });
      await load();
    } catch (e) { setBulk({ busy: false, result: "" }); toast.error(e); await load(); }
    setDelOne(null);
  }
  async function archiveOne(it: Item, on: boolean) {
    if (bulk.busy) return;
    setBulk({ busy: true, result: "" });
    try {
      await post({ action: "archive", ids: [it.id], on });
      setBulk({ busy: false, result: "" });
      toast.undo(t(on ? "content.libMenu.archived" : "content.libMenu.unarchived", { title: titleOf(it) }), async () => { await post({ action: "archive", ids: [it.id], on: !on }); await load(); }, 10_000);
      await load();
    } catch (e) { setBulk({ busy: false, result: "" }); toast.error(e); }
  }
  async function renameTag(id: string, name: string) {
    setBulk((b) => ({ ...b, busy: true }));
    try { await post({ action: "renameTag", id, name }); setBulk({ busy: false, result: t("content.libraryView.tegPereimenovan") }); await load(); return true; }
    catch (e) { setBulk((b) => ({ ...b, busy: false })); toast.error(e); return false; }
  }
  async function createTag(business: string, name: string) {
    setBulk((b) => ({ ...b, busy: true }));
    try { await post({ action: "createTag", business, name }); setBulk({ busy: false, result: "" }); await load(); return true; }
    catch (e) { setBulk((b) => ({ ...b, busy: false })); toast.error(e); return false; }
  }
  async function dropTag(tg: Tag) {
    setBulk((b) => ({ ...b, busy: true }));
    try { await post({ action: "deleteTag", id: tg.id }); if (tag === tg.id) setTag(""); setBulk({ busy: false, result: t("content.libraryView.tegUdalyon") }); await load(); }
    catch (e) { setBulk((b) => ({ ...b, busy: false })); toast.error(e); }
    setDelTag(null);
  }
  /** «Сделать ещё одну такую»: тот же запрос, бизнес, язык и стиль — сборка стартует сразу, без второго «Создать» (SA autostart). */
  async function another(it: Item) {
    // один запуск за раз и один ключ на карточку, пока нет ответа: повтор (двойной клик, обрыв ответа) вернёт тот же пост, а не второй платный запуск
    if (anotherLock.current || bulk.busy || !canWriteIn(it.business)) return;
    // owner 13.12: a carousel goes to the ONE carousel screen with this request prefilled (photos, «Что сделать», «Понял так», «Сделать»)
    if (it.format === "carousel") { router.push(newCarouselHref({ again: it.id })); return; }
    anotherLock.current = true;
    const mk = `gp-another:${it.id}`;
    let saved: string | null = null;
    try { saved = window.sessionStorage.getItem(mk); } catch { /* storage may be blocked */ }
    // a finished earlier launch → open that post; a fresh `pending:<ts>` (< 2 min) keeps its key, so a return to the page never creates a second post
    if (saved?.startsWith("post:")) { router.push(withReturnTo(`/content/posts/${saved.slice(5)}`, here)); anotherLock.current = false; return; }
    const m = saved?.match(/^pending:(\d+):(.+)$/);
    const fresh = m && Date.now() - Number(m[1]) < 120_000 ? m[2] : null;
    const key = launchKeys.current.get(it.id) ?? fresh ?? crypto.randomUUID();
    launchKeys.current.set(it.id, key);
    try { window.sessionStorage.setItem(mk, `pending:${Date.now()}:${key}`); } catch { /* optional */ }
    setBulk({ busy: true, result: "" });
    try {
      const r = await api<{ id: string }>("/api/content/carousel", { method: "POST", body: { business: it.business, request: it.brief.slice(0, 4000), language: it.language, preset: it.preset ?? undefined, origin: "library", launchKey: key } });
      launchKeys.current.delete(it.id);
      try { window.sessionStorage.setItem(mk, `post:${r.id}`); } catch { /* optional */ }
      router.push(withReturnTo(`/content/posts/${r.id}`, here));
    } catch (e) { try { window.sessionStorage.removeItem(mk); } catch { /* optional */ } launchKeys.current.delete(it.id); toast.error(e); setBulk({ busy: false, result: "" }); anotherLock.current = false; }
  }
  async function copyRequests() {
    const text = items.filter((i) => picked.has(i.id)).map((i) => i.brief || i.caption || titleOf(i)).join("\n\n---\n\n");
    try { await navigator.clipboard.writeText(text); setBulk((b) => ({ ...b, result: t("content.libraryView.zaprosySkopirovany") })); } catch { setBulk((b) => ({ ...b, result: t("content.libraryView.neSkopirovalos") })); }
  }
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const clearSel = useCallback(() => setPicked(new Set()), []);
  const resetFilters = () => { setQ(""); setStatus(""); setFormat(""); setFav(false); setTag(""); setArchived(false); };

  const counts = data?.counts ?? {};
  const totalCount = Object.values(counts).reduce((a, b) => a + b, 0);
  const favCount = fav ? items.length : items.filter((i) => i.favorite).length;
  const statusRow = (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("content.libraryView.filtrPoStatusu")}>
      {[["", t("content.libraryView.vseMaterialy"), totalCount] as const, ...SHOWN_STATUSES.filter((s) => !(HIDDEN_WHEN_EMPTY as readonly string[]).includes(s) || s === status || counts[s]).map((s) => [s, s === "published" ? t("content.libraryView.opublikovannye") : statusLabel(s), counts[s] ?? 0] as const)].map(([v, label, n]) => (
        <button key={v || "all"} type="button" aria-pressed={status === v} onClick={() => setStatus(v)} className={clsx("chip border px-3 py-1.5 text-sm", status === v ? "border-primary bg-primary/10 text-primary" : "border-line text-muted hover:text-ink")}>{label} {data ? <span className="opacity-70">{n}</span> : <span aria-hidden className="inline-block h-3 w-4 animate-pulse rounded bg-stone-2 align-middle" data-testid="status-count-skeleton" />}</button>
      ))}
    </div>
  );

  const selectable = items.filter((i) => canWriteIn(i.business));
  const visiblePicked = items.filter((i) => picked.has(i.id));
  const grouped = sort === "new" || sort === "old" || sort === "date";
  const grid = layout === "grid" ? "grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-4" : "grid grid-cols-1 gap-2";
  const card = (it: Item) => (
    <LibraryCard item={it} layout={layout} selecting={selecting} picked={picked.has(it.id)} canWrite={canWriteIn(it.business)} busy={bulk.busy} returnTo={here} tagNames={it.tagIds.map(tagName).filter(Boolean)} percent={live[it.id] ?? null}
      onPick={() => toggle(it.id)} onFavorite={() => void favorite([it.id], !it.favorite)} onDelete={() => setDelOne(it)} onAnother={() => void another(it)} onArchive={(on) => void archiveOne(it, on)} />
  );

  return (
    <div className="space-y-4">
      {data?.headline && !archived && <p className="text-sm text-muted" data-testid="content-counts">{countsHeadline(data.headline)}</p>}
      <nav className="flex flex-wrap gap-1.5" aria-label={t("content.libraryView.razdely")}>
        {/* owner 09.12: «Видео» here = his video posts (drafts / approved / published) to open, edit and publish — not the montage
            start page; a new video starts from «Новое видео». */}
        {/* P2-8: the format is chosen here only (the second «Любой формат» list is gone) */}
        {/* round 4: the glossary order and words — Reels · Карусели · Фото · Сторис (+ Threads) */}
        {([["", t("content.libraryView.tabAll")], ...(video ? [["reel", t("content.libraryView.tabVideo")]] : []), ["carousel", t("content.libraryView.tabKarusel")], ["post", t("content.wp4.lib.tabPost")], ["story", t("content.wp4.lib.tabStory")]] as const).map(([f, label]) => (
          <button key={f || "all"} type="button" aria-pressed={format === f} data-testid={`library-tab-${f || "all"}`} onClick={() => setFormat(f)}
            className={clsx("rounded-full px-3 py-1.5 text-sm font-semibold", format === f ? "bg-primary text-white" : "bg-white text-muted ring-1 ring-line hover:text-ink")}>{label}</button>
        ))}
        {video && format === "reel" && canWrite && <Link href="/content/video" data-testid="library-new-video" className="btn-primary ml-auto min-h-[40px] px-3">+ {t("content.libraryView.newVideo")}</Link>}
        {threads && <Link href="/content/threads" className="rounded-full bg-white px-3 py-1.5 text-sm font-semibold text-muted ring-1 ring-line hover:text-ink">{t("content.libraryView.tabThreads")}</Link>}
      </nav>
      <LibraryToolbar query={q} onQuery={setQ} sort={sort} onSort={setSort} layout={layout} onLayout={chooseLayout} searchRef={searchRef}
        canSelect={canWrite && totalCount > 0} selecting={selecting} onToggleSelect={() => { setSelecting((v) => !v); setPicked(new Set()); setBulk({ busy: false, result: "" }); }} status={statusRow}>
        <button type="button" className={clsx("btn-ghost px-3", fav && "border-primary text-primary")} aria-pressed={fav} onClick={() => setFav((v) => !v)}>★ {t("content.libraryView.izbrannoe")}{fav || favCount ? ` · ${favCount}` : ""}</button>
        <button type="button" className={clsx("btn-ghost px-3", archived && "border-primary text-primary")} aria-pressed={archived} data-testid="library-archive-toggle" onClick={() => setArchived((v) => !v)}>{t("content.libMenu.showArchive")}</button>
        {canWrite && <ManageTags tags={tags} businesses={writable} defaultBusiness={biz || writable[0]} busy={bulk.busy} onRename={renameTag} onDelete={setDelTag} onCreate={createTag} />}
      </LibraryToolbar>
      {tags.some((x) => x.n > 0 || x.id === tag) && (
        <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("content.libraryView.tegi")}>
          {tags.filter((x) => x.n > 0 || x.id === tag).map((x) => <button key={x.id} type="button" aria-pressed={tag === x.id} onClick={() => setTag(tag === x.id ? "" : x.id)} className={clsx("chip border", tag === x.id ? "border-primary bg-primary/10 text-primary" : "border-line text-muted hover:text-ink")}><span translate="no">{x.name}</span> · {x.n}</button>)}
        </div>
      )}

      {video && format === "reel" && <VideoDrafts biz={biz} projects={draftList} writable={writable} onChanged={() => void loadDrafts()} />}
      {video && drafts && "error" in drafts && (format === "reel" || format === "") && (
        <p role="alert" className="card flex flex-wrap items-center gap-2 p-3 text-sm" data-testid="library-drafts-error">{t("content.wp4.lib.draftsError")}<button type="button" className="btn-ghost ml-auto px-3" onClick={() => void loadDrafts()}>{t("content.libraryView.povtorit")}</button></p>
      )}
      {video && format === "" && draftN > 0 && (
        <details className="card p-3" data-testid="library-drafts-all">
          <summary className="cursor-pointer text-sm font-semibold">{t("content.wp4.lib.draftsInAll", { n: draftN })}</summary>
          <div className="mt-3"><VideoDrafts biz={biz} projects={draftList} writable={writable} onChanged={() => void loadDrafts()} /></div>
        </details>
      )}

      {best.length > 0 && !filtered && !format && (
        <section className="space-y-2">
          <h2 className="h2">{best.some((b) => b.score !== null) ? t("content.libraryView.luchshie") : t("content.libraryView.utverzhdyonnyeIOpublikovannye")}</h2>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {best.map((b) => (
              <Link key={b.id} href={withReturnTo(`/content/posts/${b.id}`, here)} className="card flex flex-col gap-1 p-3 text-sm hover:border-primary">
                <span className="text-xs text-muted">{bizName(b.business)} · {formatLabel(b.format)}</span>
                <span className="line-clamp-2 font-semibold">{titleOf(b)}</span>
                <span className="text-xs text-muted">{b.reason}</span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {settled.map((st) => (
        <div key={st.id} role={st.outcome === "failed" ? "alert" : "status"} className="card flex flex-wrap items-center gap-2 p-3 text-sm" data-testid="job-toast">
          <span><strong translate="no">{st.title}</strong> — {settledText(st.format, st.outcome)}</span>
          <Link className="btn-ghost ml-auto px-3" href={withReturnTo(`/content/posts/${st.id}`, here)}>{t("content.wp4.lib.open")}</Link>
          <button type="button" className="btn-quiet px-2" aria-label={t("content.libraryView.zakryt")} onClick={() => setSettled((cur) => cur.filter((x) => x.id !== st.id))}>×</button>
        </div>
      ))}

      {err ? <EmptyState type="error" text={err} action={<button className="btn-primary px-3" onClick={() => void load()}>{t("content.libraryView.povtorit")}</button>} />
        : !data ? <AfterDelay><EmptyState type="loading" rows={3} /></AfterDelay>
        : !items.length ? (filtered
          ? <EmptyState type="filtered" title={t("content.libraryView.nichegoNeNaydeno")} text={t("content.libraryView.izmenitePoisk")} action={<button type="button" className="btn-primary px-3" onClick={resetFilters}>{t("content.libraryView.sbrositFiltry")}</button>} />
          : format === "reel" && video && drafts === null
            ? <AfterDelay><EmptyState type="loading" rows={2} /></AfterDelay>
          : format === "reel"
            ? <EmptyState type="first" title={t("content.wp4.lib.reelEmpty")} text={draftN > 0 ? t("content.wp4.lib.reelEmptyDrafts") : t("content.wp4.lib.reelEmptyText")}
                action={canWrite ? <Link href="/content/video" className="btn-primary px-3">+ {t("content.libraryView.newVideo")}</Link> : undefined} />
          : format
            ? <EmptyState type="first" title={t("content.wp4.lib.formatEmpty", { what: formatLabel(format as Item["format"]) })} text={t("content.libraryView.zdesPoyavyatsya")}
                action={canWrite ? <Link href={format === "carousel" ? newCarouselHref() : `/content/studio?new=1&format=${format}`} className="btn-primary px-3">{t("content.wp4.lib.formatNew", { what: formatLabel(format as Item["format"]) })}</Link> : undefined} />
          : <EmptyState type="first" title={t("content.libraryView.bibliotekaPusta")} text={t("content.libraryView.zdesPoyavyatsya")} action={<Link href="/content/studio" className="btn-primary px-3">{t("content.libraryView.novyyPost")}</Link>} />)
        : (
          <>
            {format === "reel" && !status && grouped
              ? <div className="space-y-5" data-testid="library-reel-groups">{reelGroups(items).map((g) => (
                  <section key={g.key} className="space-y-2" aria-label={g.title} data-reel-group={g.key}>
                    <h2 className="h2">{g.title} <span className="text-small font-normal text-muted">{g.items.length}</span></h2>
                    <ul className={grid}>{g.items.map((it) => <li key={it.id}>{card(it)}</li>)}</ul>
                  </section>
                ))}</div>
              : grouped
              ? <DateSections items={items} at={(it) => (sort === "date" ? it.at : it.updatedAt)} keyOf={(it) => it.id} gridClass={grid}
                  dayPicked={selecting && canWrite ? (xs) => { const n = xs.filter((x) => picked.has(x.id)).length; return n === 0 ? "none" : n === xs.length ? "all" : "some"; } : undefined}
                  onPickDay={selecting && canWrite ? (xs, on) => setPicked((cur) => { const n = new Set(cur); xs.forEach((x) => (on ? n.add(x.id) : n.delete(x.id))); return n; }) : undefined}
                  render={card} />
              : <ul className={grid}>{items.map((it) => <li key={it.id}>{card(it)}</li>)}</ul>}
            <div className="flex flex-wrap items-center gap-3">
              <p className="text-xs text-muted">{t("content.libraryView.pokazano", { n: items.length, total: data.total })}</p>
              {items.length < data.total && <button type="button" className="btn-ghost px-3" disabled={more} onClick={() => void loadMore()}>{more ? t("content.libraryView.gruzhu") : t("content.libraryView.pokazatEsche")}</button>}
            </div>
          </>
        )}

      {selecting && canWrite && (
        <LibraryBulkBar count={visiblePicked.length} visibleCount={selectable.length} deletableCount={visiblePicked.filter((i) => i.deletable).length} busy={bulk.busy} result={bulk.result} tags={tags} showBusiness={businesses.length > 1 && !biz}
          onSelectAll={() => setPicked((cur) => new Set([...cur, ...selectable.map((i) => i.id)]))} onClear={clearSel} onCopy={() => void copyRequests()}
          onDelete={() => setDelIds(visiblePicked.filter((i) => i.deletable).map((i) => i.id))} onFavorite={(on) => void favorite(pickedVisible(), on)} onTag={(id, mode) => void tagIds(id, mode)} onCreateTag={(n) => void createAndAdd(n)} />
      )}

      <ConfirmDialog open={!!delIds} onClose={() => setDelIds(null)} danger busy={bulk.busy} title={t("content.libraryView.udalitVybrannoe", { n: delIds?.length ?? 0 })} description={t("content.libraryView.udalyatsyaTolko")} confirmLabel={t("content.libraryView.udalit")}
        onConfirm={() => remove(delIds ?? [])} />
      <ConfirmDialog open={!!delOne} onClose={() => setDelOne(null)} danger busy={bulk.busy} title={t("content.libMenu.deleteTitle", { title: delOne ? titleOf(delOne) : "" })} description={t("content.libMenu.deleteText")} confirmLabel={t("content.libMenu.delete")}
        onConfirm={() => delOne ? removeOne(delOne) : undefined} />
      <ConfirmDialog open={!!delTag} onClose={() => setDelTag(null)} danger busy={bulk.busy} title={t("content.libraryView.udalitTegName", { name: delTag?.name ?? "" })} description={t("content.libraryView.tegSnimetsya", { n: delTag?.n ?? 0 })} confirmLabel={t("content.libraryView.udalitTeg")}
        onConfirm={() => delTag ? dropTag(delTag) : undefined} />
    </div>
  );
}
