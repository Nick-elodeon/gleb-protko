"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { t } from "@/i18n";
import { api, errorMessage } from "@/lib/api-client";
import { answerLost, genPhase, readGen, runSaved, threadsWeekCount, weekSig, writeGen, type GenMark } from "@/lib/content/wp4/threads-state";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDialog } from "@/components/ui/confirm";
import { StatusPill } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { addDaysYmd } from "@/lib/content/d/pure";
import { ymd } from "@/lib/time";
import { THREADS_MAX_CHARS, THREADS_WEEK, mondayOf, threadsKindLabel, threadsLength, threadsPostKinds, threadsProblemText, threadsRuleProblems, type ThreadsPostKind, type ThreadsSlot } from "@/lib/content/threads-rules";
import { IdeaScoreBars } from "@/components/content/ie/idea-score-bars";
import type { ThreadsPostView } from "@/lib/content/d/threads-week";
import type { ReplyTask } from "@/lib/content/threads-replies";

type Biz = "polar" | "homestory";
type Lang = "ru" | "lv" | "en";
type Week = { business: Biz; weekStart: string; posts: ThreadsPostView[]; replyTasks: { day: number; tasks: ReplyTask[] }[]; publishEnabled: boolean; slots?: ThreadsSlot[] };
type Gen = { saved: number; keptApproved: number; keptPlan: number; keptEdited?: number; rejected: { slot: string; problems: string[] }[] };
type Filter = "all" | "draft" | "approved" | "queued";

const BIZ_NAME: Record<Biz, string> = { polar: "Polar", homestory: "HomeStory" };
const DAYS = ["Понедельник", "Вторник", "Среда", "Четверг", "Пятница", "Суббота", "Воскресенье"];
const LANGS: { id: Lang; label: string }[] = [{ id: "ru", label: "Русский" }, { id: "lv", label: "Latviešu" }, { id: "en", label: "English" }];
const dm = new Intl.DateTimeFormat("ru-RU", { timeZone: "UTC", day: "numeric", month: "short" });
const dayLabel = (iso: string) => dm.format(new Date(`${iso}T00:00:00Z`));
// the week of today in Riga (UTC would still say «last week» on Monday night 00:00–02:00/03:00)
const thisMonday = () => mondayOf(new Date(`${ymd(new Date())}T12:00:00Z`));

const FILTERS: readonly Filter[] = ["all", "draft", "approved", "queued"];
const urlParam = (k: string) => { try { return new URL(window.location.href).searchParams.get(k); } catch { return null; } };
const setUrlParams = (patch: Record<string, string | null>) => {
  try {
    const url = new URL(window.location.href);
    for (const [k, v] of Object.entries(patch)) { if (v === null) url.searchParams.delete(k); else url.searchParams.set(k, v); }
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}`);
  } catch { /* only the address bar */ }
};
const store = { get: (k: string) => { try { return window.sessionStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { if (v) window.sessionStorage.setItem(k, v); else window.sessionStorage.removeItem(k); } catch { /* storage blocked */ } } };

export function ThreadsView({ businesses, scope = "all", languages, canWrite, publishEnabled }: { businesses: Biz[]; scope?: Biz | "all"; languages: Partial<Record<Biz, Lang>>; canWrite: boolean; publishEnabled: boolean }) {
  const toast = useToast();
  const [pick, setPick] = useState<Biz>(businesses[0] ?? "polar");
  // Бизнес берём из общего переключателя в шапке; свой переключатель нужен только когда виден «Все».
  const business: Biz = businesses.length === 1 ? businesses[0] : scope === "all" ? pick : scope;
  // P2-12: the week and the filter live in the address, the wish and the language in the tab — a reload or «Назад» keeps them
  const [weekStart, setWeekStartState] = useState(thisMonday());
  const [lang, setLangState] = useState<Lang>(languages[business] ?? "ru");
  const [data, setData] = useState<Week | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [gen, setGen] = useState<GenMark | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [confirmGen, setConfirmGen] = useState(false);
  const [focus, setFocusState] = useState("");
  const [filter, setFilterState] = useState<Filter>("all");
  const [note, setNote] = useState<string | null>(null);
  const restored = useRef(false);

  useEffect(() => {
    if (!restored.current) {
      restored.current = true;
      const w = urlParam("w"); if (w && /^\d{4}-\d{2}-\d{2}$/.test(w)) setWeekStartState(mondayOf(new Date(`${w}T12:00:00Z`)));
      const f = urlParam("f"); if (f && (FILTERS as readonly string[]).includes(f)) setFilterState(f as Filter);
    }
    const l = store.get(`gp-wp4-threads-lang:${business}`);
    setLangState(l === "ru" || l === "lv" || l === "en" ? l : languages[business] ?? "ru");
  }, [business, languages]);
  useEffect(() => { setFocusState(store.get(`gp-wp4-threads-focus:${business}:${weekStart}`) ?? ""); }, [business, weekStart]);
  const setWeekStart = (w: string) => { setWeekStartState(w); setUrlParams({ w: w === thisMonday() ? null : w }); };
  const setFilter = (f: Filter) => { setFilterState(f); setUrlParams({ f: f === "all" ? null : f }); };
  const setLang = (l: Lang) => { setLangState(l); store.set(`gp-wp4-threads-lang:${business}`, l); };
  const setFocus = (v: string) => { setFocusState(v); store.set(`gp-wp4-threads-focus:${business}:${weekStart}`, v); };

  const load = useCallback(async () => {
    try { const w = await api<Week>(`/api/content/threads?business=${business}&week=${weekStart}`); setData(w); setErr(null); return w; }
    catch (e) { setErr(errorMessage(e)); return null; }
  }, [business, weekStart]);
  useEffect(() => { setData(null); void load(); }, [load]);

  // A week that is being written survives a reload and a closed tab: the request goes on on the server, the mark (business, week, start,
  // the posts before) stays in this browser, and the page waits for the week to change — with the phase and the seconds, not a blind spinner.
  useEffect(() => { setGen(readGen(business, weekStart)); }, [business, weekStart]);
  useEffect(() => {
    if (!gen) return;
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, [gen]);
  const latest = useRef({ load, toast });
  useEffect(() => { latest.current = { load, toast }; });
  useEffect(() => {
    if (!gen || generating) return; // this tab is still waiting for its own answer
    const poll = window.setInterval(async () => {
      const w = await latest.current.load();
      const mark = readGen(business, weekStart);
      if (!mark) { setGen(null); return; }
      if (w && runSaved(w.posts, mark)) { writeGen(business, weekStart, null); setGen(null); latest.current.toast.ok(t("content.wp4.threads.doneLater")); }
      else if (Date.now() - mark.at > 5 * 60_000) { writeGen(business, weekStart, null); setGen(null); setNote(t("content.wp4.threads.lost")); }
    }, 5000);
    return () => window.clearInterval(poll);
  }, [gen, generating, business, weekStart]);

  const posts = data?.posts ?? [];
  const own = posts.filter((p) => !p.fromPlan);
  const count = threadsWeekCount(posts);
  const approved = posts.filter((p) => p.status === "approved");
  const withProblems = posts.filter((p) => p.problems.length).length;
  const shown = posts.filter((p) => filter === "all" || (filter === "queued" ? p.queued : filter === "approved" ? p.status === "approved" && !p.queued : p.status === "draft"));
  const hasDrafts = own.some((p) => p.status === "draft");
  const past = weekStart < thisMonday();

  async function act(id: string, body: Record<string, unknown>, ok?: string) {
    setBusy(id);
    try { await api("/api/content/threads", { method: "POST", body: { id, ...body } }); if (ok) toast.ok(ok); await load(); return true; }
    catch (e) { toast.error(e); return false; } finally { setBusy(null); }
  }

  async function generate() {
    setConfirmGen(false); setGenerating(true); setNote(null);
    const mark: GenMark = { at: Date.now(), sig: weekSig(posts) };
    writeGen(business, weekStart, mark); setGen(mark); setNow(Date.now());
    try {
      const r = await api<Gen>("/api/content/threads", { method: "POST", body: { action: "generate", business, weekStart, language: lang, focus: focus.trim() || undefined } });
      const bits = [`Готово: ${r.saved} ${r.saved === 1 ? "пост" : "постов"}.`];
      if (r.keptEdited) bits.push(t("content.wp4.threads.keptEdited", { n: r.keptEdited }));
      if (r.keptApproved) bits.push(`Одобренные остались: ${r.keptApproved}.`);
      if (r.keptPlan) bits.push(`Из плана: ${r.keptPlan}.`);
      if (r.rejected.length) bits.push(`Не прошли проверку и пусты: ${r.rejected.length}. Напишите их сами или соберите заново.`);
      setNote(bits.join(" ")); toast.ok("Неделя собрана");
      store.set(`gp-wp4-threads-focus:${business}:${weekStart}`, "");
      await load();
      writeGen(business, weekStart, null); setGen(null);
    } catch (e) {
      // no answer (network, 502/504) ≠ a failed run: the week may still be written on the server — keep the mark and wait for it
      if (answerLost(e)) setNote(t("content.wp4.threads.waitServer"));
      else { writeGen(business, weekStart, null); setGen(null); toast.error(e); }
    } finally { setGenerating(false); }
  }
  const waiting = generating || !!gen;
  const phase = gen ? genPhase(now - gen.at) : null;

  async function approveAll() {
    const ok = posts.filter((p) => p.status === "draft" && !p.problems.length && !p.queued);
    for (const p of ok) if (!(await act(p.id, { action: "approve" }))) return;
    toast.ok(ok.length ? `Одобрено: ${ok.length}` : "Нечего одобрять");
  }

  const copyText = (p: ThreadsPostView) => [p.text, ...(p.kind === "poll" && p.pollOptions.length ? ["", ...p.pollOptions.map((o, i) => `${i + 1}. ${o}`)] : [])].join("\n");
  const copy = (text: string, what: string) => { navigator.clipboard.writeText(text).then(() => toast.ok(`${what} скопирован`)).catch(() => toast.error(new Error("Не получилось скопировать"))); };
  const copyWeek = () => copy(posts.map((p) => `${DAYS[p.day]} ${p.time}\n${copyText(p)}`).join("\n\n———\n\n"), "Текст недели");

  const days = useMemo(() => DAYS.map((name, day) => {
    const date = addDaysYmd(weekStart, day);
    const items = shown.filter((p) => p.day === day);
    const empty = (data?.slots ?? THREADS_WEEK).filter((s) => s.day === day && !posts.some((p) => p.slot === s.key || (p.fromPlan && p.day === day && p.time === s.time)));
    return { day, name, date, items, empty };
  }), [shown, posts, weekStart, data?.slots]);

  return (
    <div className="space-y-4 pb-24">
      <header className="card space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1" role="group" aria-label="Неделя">
            <button className="btn-ghost px-3" aria-label="Предыдущая неделя" onClick={() => setWeekStart(addDaysYmd(weekStart, -7))}>‹</button>
            <div className="min-w-[10.5rem] px-2 text-center text-body font-semibold tabular-nums">{dayLabel(weekStart)} – {dayLabel(addDaysYmd(weekStart, 6))}</div>
            <button className="btn-ghost px-3" aria-label="Следующая неделя" onClick={() => setWeekStart(addDaysYmd(weekStart, 7))}>›</button>
          </div>
          {weekStart !== thisMonday() && <button className="btn-quiet" onClick={() => setWeekStart(thisMonday())}>Эта неделя</button>}
          {businesses.length > 1 && scope === "all" && (
            <div className="flex gap-1.5" role="group" aria-label="Бизнес">
              {businesses.map((b) => <button key={b} aria-pressed={b === business} onClick={() => setPick(b)} className={clsx("chip-btn chip border px-3 py-1.5", b === business ? "border-primary bg-primary text-white" : "border-line bg-white")}>{BIZ_NAME[b]}</button>)}
            </div>
          )}
          <div className="flex gap-1.5" role="group" aria-label="Язык постов">
            {LANGS.map((l) => <button key={l.id} aria-pressed={l.id === lang} onClick={() => setLang(l.id)} className={clsx("chip-btn chip border px-3 py-1.5", l.id === lang ? "border-primary bg-primary/10 text-primary" : "border-line bg-white text-muted")}>{l.label}</button>)}
          </div>
        </div>
        {/* round 4: one count — the rhythm's slots and the posts that exist, the same numbers as «Постов: N» below */}
        {/* round 6: the plan's Threads ideas and the posts written here are named apart — «7: 5 из плана + 2 своих» (threadsWeekCount) */}
        <p className="text-small text-muted" data-testid="threads-week-line">{count.split
          ? t("content.wp4.threads.weekLineSplit", { slots: (data?.slots ?? THREADS_WEEK).length, n: count.total, plan: count.fromPlan, own: count.own })
          : t("content.wp4.threads.weekLine", { slots: (data?.slots ?? THREADS_WEEK).length, n: count.total })}</p>
        {canWrite && (
          <div className="space-y-2">
            <input className="input" value={focus} maxLength={600} onChange={(e) => setFocus(e.target.value)} placeholder="Пожелание на неделю (необязательно): тема, повод, что не повторять" aria-label="Пожелание на неделю" />
            <div className="flex flex-wrap items-center gap-2">
              <button className={hasDrafts ? "btn-ghost min-h-[44px]" : "btn-primary min-h-[44px]"} disabled={waiting || past} onClick={() => (hasDrafts ? setConfirmGen(true) : void generate())}>{waiting ? "Готовлю…" : hasDrafts ? "Предложить заново" : "Предложить посты"}</button>
              {posts.length > 0 && <button className="btn-ghost min-h-[44px]" onClick={copyWeek}>Копировать неделю</button>}
              {past && <span className="text-small text-muted">Неделя прошла: собрать можно текущую или следующую.</span>}
            </div>
          </div>
        )}
        {note && <p role="status" className="text-small text-ink-2">{note}</p>}
      </header>

      {waiting && phase && (
        <div role="status" aria-busy="true" className="card space-y-2 p-4" data-testid="threads-generating">
          <div className="h-2 w-full overflow-hidden rounded-full bg-stone-2"><div className="h-full rounded-full bg-primary transition-[width] duration-1000" style={{ width: `${phase.percent}%` }} /></div>
          <p className="text-body font-semibold">{t(phase.key)} <span className="font-normal tabular-nums text-muted">· {t("content.wp4.threads.elapsed", { s: phase.seconds })}</span></p>
          <p className="text-small text-muted">{t("content.wp4.threads.canLeave")}</p>
        </div>
      )}

      {err && <EmptyState kind="error" title="Не загрузилось" text={err} action={<button className="btn-primary" onClick={() => void load()}>Повторить</button>} />}
      {!err && !data && <EmptyState kind="loading" rows={4} />}

      {data && !err && (
        <>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Фильтр постов">
            {([["all", "Все"], ["draft", "Черновики"], ["approved", "Одобренные"], ["queued", "Отправлены"]] as [Filter, string][]).map(([id, label]) => (
              <button key={id} aria-pressed={filter === id} onClick={() => setFilter(id)} className={clsx("chip-btn chip border px-3 py-1.5", filter === id ? "border-primary bg-primary/10 text-primary" : "border-line bg-white text-muted")}>{label}</button>
            ))}
            {/* round 4: the week's summary and «Одобрить без замечаний» live in the flow (a floating bar covered the first card's buttons) */}
            {posts.length > 0 && (
              <span className="ml-auto flex flex-wrap items-center gap-2" role="region" aria-label="Действия с неделей">
                <span className="text-small text-muted" data-testid="threads-week-summary">{`${count.split ? t("content.wp4.threads.summarySplit", { n: count.total, plan: count.fromPlan, own: count.own }) : t("content.wp4.threads.summary", { n: count.total })} · ${t("content.wp4.threads.summaryApproved", { n: approved.length })}${withProblems ? ` · ${t("content.wp4.threads.summaryProblems", { n: withProblems })}` : ""}`}</span>
                {canWrite && <button className="btn-primary min-h-[44px]" disabled={!!busy || !posts.some((p) => p.status === "draft" && !p.problems.length && !p.queued)} onClick={() => void approveAll()}>Одобрить без замечаний</button>}
              </span>
            )}
          </div>

          {!posts.length && !waiting && (
            <EmptyState kind="first" title="На этой неделе постов пока нет" text="Нажмите «Предложить посты»: потом одобрите, поправите или уберёте каждый пост." />
          )}

          <div className="space-y-5">
            {days.map((d) => (d.items.length || (filter === "all" && d.empty.length) || d.day === 6) ? (
              <section key={d.day} aria-label={d.name} className="space-y-2">
                <h2 className="h2 flex items-baseline gap-2">{d.name}<span className="text-small font-normal text-muted">{dayLabel(d.date)}</span></h2>
                {d.items.map((p) => (
                  <PostCard key={p.id} post={p} business={business} busy={busy === p.id} canWrite={canWrite} publishEnabled={data.publishEnabled || publishEnabled}
                    onAct={(body, ok) => act(p.id, body, ok)} onCopy={() => copy(copyText(p), "Текст")} />
                ))}
                {filter === "all" && d.empty.map((s) => (
                  <div key={s.key} className="rounded-xl border border-dashed border-line px-4 py-3 text-small text-muted">{s.time} · {threadsKindLabel[s.kind]} — пока пусто</div>
                ))}
                {d.day === 6 && !d.items.length && <p className="text-small text-muted">Постов нет: только ответы на комментарии.</p>}
              </section>
            ) : null)}
          </div>

          <ReplyTasks business={business} weekStart={weekStart} tasks={data.replyTasks} posts={posts} />
        </>
      )}

      <ConfirmDialog open={confirmGen} onClose={() => setConfirmGen(false)} onConfirm={generate} title="Перегенерировать неделю?"
        description={t("content.wp4.threads.regenText")} confirmLabel="Перегенерировать" />
    </div>
  );
}

function PostCard({ post: p, busy, canWrite, publishEnabled, onAct, onCopy, business }: { post: ThreadsPostView; business?: Biz; busy: boolean; canWrite: boolean; publishEnabled: boolean; onAct: (body: Record<string, unknown>, ok?: string) => Promise<boolean>; onCopy: () => void }) {
  const [editing, setEditing] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [confirmPub, setConfirmPub] = useState(false);
  const locked = p.queued;
  return (
    <article className={clsx("card space-y-2 p-4", p.status === "approved" && "border-ok-text/40")} aria-label={`${p.time} ${p.kindLabel}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="chip border border-line bg-white tabular-nums">{p.time || "—"}</span>
        <span className="text-small font-semibold">{p.kindLabel}</span>
        {p.fromPlan && <span className="chip border border-primary/40 bg-primary/10 text-primary">Из плана</span>}
        <span className="flex-1" />
        <StatusPill tone={p.queued ? "progress" : p.status === "approved" ? "done" : "waiting"}>{p.queued ? "Отправлен на публикацию" : p.status === "approved" ? "Одобрен" : "Черновик"}</StatusPill>
      </div>
      {editing && !locked
        ? <Editor post={p} business={business} busy={busy} onCancel={() => setEditing(false)} onSave={async (body) => { if (await onAct({ action: "update", ...body }, "Сохранено")) setEditing(false); }} />
        : (
          <>
            {p.hook && <p className="text-small text-muted">Первая строка: {p.hook}</p>}
            <p className="whitespace-pre-wrap break-words text-body">{p.text}</p>
            <Meta post={p} />
          </>
        )}
      {!editing && p.problems.length > 0 && <Problems codes={p.problems.map((x) => x.text)} />}
      {canWrite && !editing && (
        <div className="flex flex-wrap gap-2 pt-1">
          {!locked && (p.status === "approved"
            ? <button className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => void onAct({ action: "approve", approved: false })}>Снять одобрение</button>
            : <button className="btn-primary min-h-[44px]" disabled={busy || p.problems.length > 0} onClick={() => void onAct({ action: "approve" }, "Одобрено")}>Одобрить</button>)}
          {!locked && <button className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => setEditing(true)}>Изменить</button>}
          <button className="btn-quiet min-h-[44px]" onClick={onCopy}>Копировать</button>
          {publishEnabled && p.status === "approved" && !locked && p.canPublishKind && <button className="btn-ghost min-h-[44px]" disabled={busy} onClick={() => setConfirmPub(true)}>Опубликовать</button>}
          {!locked && <button className="btn-quiet min-h-[44px] text-bad-text" disabled={busy} onClick={() => setConfirmDel(true)}>Убрать</button>}
        </div>
      )}
      <ConfirmDialog open={confirmDel} onClose={() => setConfirmDel(false)} onConfirm={async () => { setConfirmDel(false); await onAct({ action: "remove" }, "Убрано"); }} title="Убрать пост из недели?"
        description={p.fromPlan ? "Идея вернётся в статус «убрана» в плане, её можно восстановить там." : "Черновик будет удалён."} confirmLabel="Убрать" danger />
      <ConfirmDialog open={confirmPub} onClose={() => setConfirmPub(false)} onConfirm={async () => { setConfirmPub(false); await onAct({ action: "publish" }, "Создан пост и карточка в «Решениях»"); }} title="Отправить на публикацию?"
        description="Мы создадим пост и карточку решения. В Threads он уйдёт только после вашего одобрения там." confirmLabel="Создать пост" />
    </article>
  );
}

function Meta({ post: p }: { post: ThreadsPostView }) {
  const over = p.bytes > THREADS_MAX_CHARS;
  return (
    <div className="space-y-1.5 text-small">
      <div className="flex flex-wrap items-center gap-2 text-muted">
        <span className={clsx("tabular-nums", over && "font-semibold text-bad-text")} aria-label="Длина текста">{p.bytes} / {THREADS_MAX_CHARS} знаков</span>
        {p.topicTag && <span className="chip border border-line bg-white">Тема: {p.topicTag}</span>}
      </div>
      {p.kind === "poll" && p.pollOptions.length > 0 && <ol className="list-decimal space-y-0.5 pl-5">{p.pollOptions.map((o, i) => <li key={i}>{o}</li>)}</ol>}
      {p.photoBrief && <p className="rounded-lg bg-surface-sunken px-3 py-2"><b>Какое фото приложить:</b> {p.photoBrief}</p>}
      {p.replyIdea && <p className="rounded-lg bg-surface-sunken px-3 py-2"><b>Ответ автора под постом:</b> {p.replyIdea}</p>}
      {p.ie && <details className="rounded-lg border border-line px-3 py-2"><summary className="cursor-pointer font-semibold">Прогноз</summary><div className="mt-2"><IdeaScoreBars ie={p.ie} /></div></details>}
    </div>
  );
}

function Problems({ codes }: { codes: string[] }) {
  return <ul role="alert" className="space-y-0.5 text-small text-bad-text">{codes.map((c, i) => <li key={i}>• {c}</li>)}</ul>;
}

function Editor({ post: p, busy, onSave, onCancel, business }: { post: ThreadsPostView; business?: Biz; busy: boolean; onSave: (body: Record<string, unknown>) => void; onCancel: () => void }) {
  const [text, setText] = useState(p.text);
  const [kind, setKind] = useState<ThreadsPostKind>(p.kind);
  const [tag, setTag] = useState(p.topicTag);
  const [poll, setPoll] = useState<string[]>(p.pollOptions.length ? p.pollOptions : ["", ""]);
  const [photo, setPhoto] = useState(p.photoBrief ?? "");
  const [reply, setReply] = useState(p.replyIdea ?? "");
  const options = kind === "poll" ? poll.map((x) => x.trim()).filter(Boolean) : null;
  const problems = threadsRuleProblems({ text, kind, pollOptions: options, photoBrief: kind === "photo" ? photo.trim() : null }, business);
  const bytes = threadsLength(text);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Тип поста">
        {threadsPostKinds.map((k) => <button key={k} type="button" aria-pressed={k === kind} onClick={() => setKind(k)} className={clsx("chip-btn chip border px-2.5 py-1.5", k === kind ? "border-primary bg-primary/10 text-primary" : "border-line bg-white text-muted")}>{threadsKindLabel[k]}</button>)}
      </div>
      <div>
        <textarea className="input min-h-[120px]" value={text} onChange={(e) => setText(e.target.value)} aria-label="Текст поста" />
        <div className={clsx("mt-1 text-small tabular-nums", bytes > THREADS_MAX_CHARS ? "font-semibold text-bad-text" : "text-muted")}>{bytes} / {THREADS_MAX_CHARS} знаков</div>
      </div>
      <label className="block text-small">Тег темы (один, без «#»)
        <input className="input mt-1" value={tag} maxLength={50} onChange={(e) => setTag(e.target.value)} />
      </label>
      {kind === "poll" && (
        <div className="space-y-1.5">
          <div className="text-small">Варианты опроса (2–4, до 25 знаков)</div>
          {poll.map((o, i) => <input key={i} className="input" maxLength={25} value={o} aria-label={`Вариант ${i + 1}`} onChange={(e) => setPoll(poll.map((x, j) => (j === i ? e.target.value : x)))} />)}
          {poll.length < 4 && <button type="button" className="btn-quiet" onClick={() => setPoll([...poll, ""])}>Добавить вариант</button>}
        </div>
      )}
      {kind === "photo" && <label className="block text-small">Какое фото приложить<textarea className="input mt-1 min-h-[64px]" value={photo} onChange={(e) => setPhoto(e.target.value)} /></label>}
      <label className="block text-small">Ответ автора под постом<textarea className="input mt-1 min-h-[64px]" value={reply} onChange={(e) => setReply(e.target.value)} /></label>
      {problems.length > 0 && <Problems codes={problems.map((c) => threadsProblemText[c])} />}
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary min-h-[44px]" disabled={busy || !text.trim()} onClick={() => onSave({ text, kind, topicTag: tag, pollOptions: options, photoBrief: kind === "photo" ? photo : null, replyIdea: reply })}>Сохранить</button>
        <button className="btn-quiet min-h-[44px]" onClick={onCancel}>Отмена</button>
      </div>
    </div>
  );
}

/** «Задания на ответы»: ответы важнее постов, но уходят только руками человека. Отметки хранятся в браузере. */
function ReplyTasks({ business, weekStart, tasks, posts }: { business: Biz; weekStart: string; tasks: Week["replyTasks"]; posts: ThreadsPostView[] }) {
  const key = `threads-replies:${business}:${weekStart}`;
  const [done, setDone] = useState<Set<string>>(new Set());
  useEffect(() => { try { setDone(new Set(JSON.parse(localStorage.getItem(key) ?? "[]"))); } catch { setDone(new Set()); } }, [key]);
  const flip = (id: string) => setDone((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); try { localStorage.setItem(key, JSON.stringify([...n])); } catch { /* private mode */ } return n; });
  const withIdea = posts.filter((p) => p.replyIdea);
  return (
    <details className="card p-4">
      <summary className="h2 cursor-pointer">Задания на ответы</summary>
      <p className="mt-2 text-small text-muted">Ответы растят канал лучше лишних постов. Отвечайте сами, в течение 2 рабочих часов.</p>
      <div className="mt-3 space-y-4">
        {tasks.map((d) => (
          <div key={d.day}>
            <div className="text-small font-semibold">{DAYS[d.day]}, {dayLabel(addDaysYmd(weekStart, d.day))}</div>
            <ul className="mt-1 space-y-1.5">
              {d.tasks.map((t, i) => {
                const id = `${d.day}:${i}`;
                return (
                  <li key={id}>
                    <label className="flex min-h-[44px] items-start gap-2.5 py-1">
                      <input type="checkbox" className="mt-1" checked={done.has(id)} onChange={() => flip(id)} />
                      <span className={clsx("text-body", done.has(id) && "text-muted line-through")}><b className="tabular-nums">{t.time}</b> {t.title}<span className="block text-small text-muted">{t.hint}</span></span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {withIdea.length > 0 && (
          <div>
            <div className="text-small font-semibold">Идеи ответов автора под своими постами</div>
            <ul className="mt-1 space-y-1 text-body">{withIdea.map((p) => <li key={p.id}><b className="tabular-nums">{DAYS[p.day].slice(0, 2)} {p.time}</b> — {p.replyIdea}</li>)}</ul>
          </div>
        )}
      </div>
    </details>
  );
}
