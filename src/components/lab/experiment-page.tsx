"use client";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { EntityHeader, HeaderChip, NextStep, Stepper, EntityTabs, type NextStepAction } from "@/components/entity";
import { EntityActivity, EntityFiles } from "@/components/activity";
import { HumanStep } from "@/components/ai";
import { StatusPill, type StatusTone } from "@/components/ui/status-pill";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { DECISION_LABEL, STEPPER, STEP_LABEL, type DecisionKind } from "@/lib/lab/types";
import { plural } from "@/lib/lab/verdict";
import type { CardData } from "./use-card";
import { MetricVerdict } from "./metric-verdict";

const BIZ: Record<string, string> = { polar: "Polar", homestory: "HomeStory" };
const TONE: Record<string, StatusTone> = { hypothesis: "neutral", plan: "neutral", running: "progress", result: "waiting", decision: "waiting", closed: "done", cancelled: "muted" };
const UNIT: Record<string, string> = { count: "шт", eur: "€", ratio: "доля", minutes: "мин" };
const TABS = [{ key: "overview", label: "Обзор" }, { key: "plan", label: "План" }, { key: "data", label: "Данные" }, { key: "result", label: "Итог и решение" }, { key: "activity", label: "Активность" }];
type D = Record<string, any>; // lab_items.data: validated on the server

const lines = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean);
const euro = (c: number | null | undefined) => (c ? String(c / 100).replace(".", ",") : "");
const fmtDay = (d: string) => new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", day: "numeric", month: "short" }).format(new Date(`${d}T12:00:00Z`));

export function ExperimentPage({ initial, tab }: { initial: CardData; tab: string }) {
  const router = useRouter();
  const toast = useToast();
  const [card, setCard] = useState(initial);
  const [dialog, setDialog] = useState<null | "early" | "cancel">(null);
  const [reason, setReason] = useState("");
  const it = card.item;
  const d = it.data as D;
  const v = card.verdict;
  const reload = async () => { setCard(await api<CardData>(`/api/lab/${it.id}`)); router.refresh(); };
  async function call(url: string, body: unknown, ok: string): Promise<boolean> {
    try { const r = await api<{ applied?: boolean }>(url, { method: "POST", body }); toast.ok(r && r.applied === false ? "Отправлено на апрув: ответ придёт в «Решения»" : ok); await reload(); return true; }
    catch (e) { toast.error(e, "Так нельзя"); await reload().catch(() => undefined); return false; }
  }
  const move = (to: string, ok: string, extra: Record<string, unknown> = {}) => call(`/api/lab/${it.id}/move`, { to, ...extra }, ok);
  const act = (body: Record<string, unknown>, ok: string) => call(`/api/lab/${it.id}/actions`, body, ok);
  const hasPlan = !!(d.success_rule && d.channel);
  const latestDecision = card.reports.filter((r) => r.kind === "decision").at(-1);
  const learning = card.learning;

  // ---- «Что дальше»
  const next = useMemo((): { situation: string; primary?: NextStepAction; others?: NextStepAction[]; why?: string } => {
    const agent = (agentKey: string, label: string) => ({ label, onClick: async () => { await act({ action: "agent", agent: agentKey }, "Готово"); } });
    switch (it.step) {
      case "hypothesis": return { situation: "Гипотеза записана. Проверьте «если — то — потому что» и метрику, потом примите её.", primary: { label: "Принять гипотезу", onClick: async () => { await move("plan", "Гипотеза принята"); } }, why: "Принятую гипотезу можно планировать. Принять может владелец или тот, у кого есть право." };
      case "plan": return hasPlan
        ? { situation: `План готов: успех — ${v?.ruleText ?? "правило задано"}. Правило фиксируется при запуске.`, primary: { label: "Запустить тест", onClick: async () => { await move("running", "Тест запущен"); } }, others: [{ label: "Править план", href: `?tab=plan` }] }
        : { situation: "Нужен план теста: канал, срок и решение заранее — при каком значении метрики считаем успехом.", primary: { ...agent("experiment_designer", card.aiAvailable ? "✦ Составить план" : "Составить план") }, others: [{ label: "Заполнить самому", href: `?tab=plan` }] };
      case "running": {
        const g = v?.gates;
        return { situation: `Тест идёт ${g ? `${Math.min(g.elapsed, g.daysNeed)} из ${g.daysNeed}` : ""} дн. ${v ? v.headline : ""}`.trim(), primary: { label: "Внести число", href: `?tab=data` }, others: [{ label: "Завершить раньше", onClick: () => setDialog("early") }, { label: "Отменить эксперимент", onClick: () => setDialog("cancel") }] };
      }
      case "result": return { situation: v ? `Тест закончен. ${v.headline}.` : "Тест закончен.", primary: { label: "Принять итог", onClick: async () => { await move("decision", "Итог принят"); } }, others: [{ ...agent("results_analyst", card.aiAvailable ? "✦ Написать итог" : "Написать итог") }, { label: "Править итог", href: `?tab=result` }] };
      case "decision": return latestDecision && latestDecision.status === "draft"
        ? { situation: `Решение выбрано: ${DECISION_LABEL[(latestDecision.body as D).decision as DecisionKind]}. Пока вы не нажали «Применить», задачи и черновики не создаются.`, primary: { label: "Применить решение", onClick: async () => { await move("closed", "Решение применено"); } }, others: [{ label: "Править решение", href: `?tab=result` }] }
        : { situation: "Итог принят. Выберите решение: масштабировать, доработать или убрать.", primary: { ...agent("conclusion_author", card.aiAvailable ? "✦ Предложить решение" : "Выбрать решение") }, others: [{ label: "Выбрать самому", href: `?tab=result` }] };
      case "closed": return learning ? { situation: `Что узнали: «${learning.statement}»` } : { situation: "Эксперимент закрыт. Запишите одним предложением, что вы узнали: это сохраняет человек.", primary: { label: "Сохранить знание", href: `?tab=result` } };
      default: return { situation: "Эксперимент отменён: карточка только для чтения." };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [it.step, it.version, v?.headline, hasPlan, latestDecision?.id, learning?.id, card.aiAvailable]);

  const stepper = STEPPER.map((s) => ({ key: s.key, label: s.label }));
  const approvalPending = card.approvals.find((a) => a.status === "pending");

  return (
    <div className="mx-auto max-w-5xl">
      <EntityHeader back={{ href: "/lab", label: "Лаборатория" }} number={card.code} title={it.title}
        status={<StatusPill tone={TONE[it.step] ?? "neutral"}>{STEP_LABEL[it.step] ?? it.step}</StatusPill>}
        meta={<>{it.business && <HeaderChip>{BIZ[it.business]}</HeaderChip>}{card.ownerName && <HeaderChip>{card.ownerName}</HeaderChip>}{card.parent && <Link className="text-info underline" href={`/lab?idea=${card.parent.id}`}>из идеи {card.parent.code}</Link>}{d.authored_by === "ai" && <HeaderChip title="Гипотезу предложил ИИ, принимает человек">✦ ИИ</HeaderChip>}</>} />
      {it.step !== "cancelled" && <div className="mb-4"><Stepper steps={stepper} current={it.step} compact /></div>}

      {approvalPending && <p className="mb-3 rounded-lg bg-warn/10 px-3 py-2 text-[14px] text-warn" role="status">Ждёт ответа в «Решениях»: {approvalPending.title}. <Link href={`/decisions?kind=${approvalPending.kind}`} className="underline">Открыть</Link></p>}
      {card.steps.map((s) => (
        <div key={s.taskId} className="mb-4"><HumanStep taskId={s.taskId} step={s.step} assigneeName={s.assigneeName} dueAt={s.dueAt} done={!card.canWrite} aiAvailable={card.aiAvailable} onDone={() => void reload()} /></div>
      ))}
      <div className="mb-4"><NextStep situation={next.situation} primary={card.canWrite ? next.primary : undefined} others={card.canWrite ? next.others : []} why={next.why} /></div>

      {dialog && (
        <form className="mb-4 space-y-2 rounded-xl border border-line bg-white p-3" onSubmit={async (e) => { e.preventDefault(); const ok = dialog === "early" ? await move("result", "Тест завершён раньше срока", { reason }) : await act({ action: "cancel", reason }, "Эксперимент отменён"); if (ok) { setDialog(null); setReason(""); } }}>
          <label htmlFor="why" className="label">{dialog === "early" ? "Почему завершаем раньше срока (останется в итоге)" : "Почему отменяем"}</label>
          <input id="why" className="input" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
          <div className="flex gap-2"><button className={dialog === "cancel" ? "btn-danger" : "btn-primary"} disabled={!reason.trim()}>{dialog === "early" ? "Завершить" : "Отменить эксперимент"}</button><button type="button" className="btn-quiet" onClick={() => setDialog(null)}>Не надо</button></div>
        </form>
      )}

      <EntityTabs tabs={TABS.map((t) => ({ ...t, count: t.key === "data" ? card.measurements.length || undefined : undefined }))} active={tab} />
      {tab === "overview" && <Overview card={card} d={d} />}
      {tab === "plan" && <PlanTab card={card} d={d} reload={reload} />}
      {tab === "data" && <DataTab card={card} act={act} />}
      {tab === "result" && <ResultTab card={card} act={act} move={move} d={d} />}
      {tab === "activity" && (
        <div className="space-y-4">
          <EntityActivity type="lab_item" id={it.id} />
          {card.approvals.length > 0 && <section><h3 className="label">Апрувы</h3><ul className="space-y-1 text-sm">{card.approvals.map((a) => <li key={a.id}>{a.title} — {({ pending: "ждёт", approved: "принят", rejected: "отклонён", cancelled: "отозван", expired: "истёк", stale: "устарел" } as Record<string, string>)[a.status] ?? a.status}</li>)}</ul></section>}
        </div>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Обзор

function Overview({ card, d }: { card: CardData; d: D }) {
  const v = card.verdict;
  const l = card.links;
  const linked = [l.posts && `${l.posts} ${plural(l.posts, ["пост", "поста", "постов"])}`, l.campaigns && `${l.campaigns} ${plural(l.campaigns, ["рассылка", "рассылки", "рассылок"])}`, l.deals && `${l.deals} ${plural(l.deals, ["сделка", "сделки", "сделок"])}`, l.tasks && `${l.tasks} ${plural(l.tasks, ["задача", "задачи", "задач"])}`].filter(Boolean);
  return (
    <div className="space-y-4">
      <section><h3 className="label">Гипотеза</h3>
        {d.if ? <p className="text-[16px] leading-relaxed">{/^если\s/i.test(d.if) ? d.if : `Если ${d.if}`}, то {d.then || "…"}{d.because ? `, потому что ${d.because}` : ""}.</p> : <p className="text-sm text-muted">Гипотеза ещё не записана: заполните «если — то — потому что» на вкладке «План».</p>}
      </section>
      <section><h3 className="label">Решение заранее</h3><p className="text-[15px]">{v?.ruleText ?? "Не задано: без него тест не запустить."}</p></section>
      {v && ["running", "result", "decision", "closed"].includes(card.item.step) && <MetricVerdict v={v} />}
      <section><h3 className="label">Связано</h3><p className="text-sm">{linked.length ? linked.join(" · ") : "Пока ничего не связано: посты и рассылки привязываются к эксперименту в их карточках."}</p></section>
      <section><EntityFiles type="lab_item" id={card.item.id} /></section>
    </div>
  );
}

// ------------------------------------------------------------------ План

function PlanTab({ card, d, reload }: { card: CardData; d: D; reload: () => Promise<void> }) {
  const toast = useToast();
  const it = card.item;
  const frozen = !["hypothesis", "plan"].includes(it.step);
  const locked = it.step === "closed" || it.step === "cancelled" || !card.canWrite;
  const [f, setF] = useState({
    if: d.if ?? "", then: d.then ?? "", because: d.because ?? "", metric_key: d.metric_key ?? "", channel: d.channel ?? "", audience: d.audience ?? "",
    duration_days: String(d.duration_days ?? ""), budget: euro(d.budget_cents), touches_price: !!d.touches_price,
    sOp: d.success_rule?.op ?? "gte", sVal: d.success_rule ? String(d.success_rule.value) : "", xOp: d.stop_rule?.op ?? "lt", xVal: d.stop_rule ? String(d.stop_rule.value) : "",
    prep: (d.prep_tasks ?? []).map((t: D) => t.title).join("\n"), briefs: (d.content_briefs ?? []).join("\n"),
  });
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof f>(k: K, val: (typeof f)[K]) => setF((x) => ({ ...x, [k]: val }));
  const num = (s: string) => (s.trim() === "" ? null : Number(s.replace(",", ".")));
  async function save() {
    setBusy(true);
    const budget = num(f.budget);
    const data: D = {
      if: f.if.trim(), then: f.then.trim(), because: f.because.trim(), metric_key: f.metric_key || null, channel: f.channel.trim(), audience: f.audience.trim(),
      duration_days: num(f.duration_days), budget_cents: budget == null ? null : Math.round(budget * 100), touches_price: f.touches_price,
      success_rule: num(f.sVal) == null ? null : { op: f.sOp, value: num(f.sVal) }, stop_rule: num(f.xVal) == null ? null : { op: f.xOp, value: num(f.xVal) },
      prep_tasks: lines(f.prep).map((title) => ({ title })), content_briefs: lines(f.briefs),
    };
    if (frozen) for (const k of ["if", "then", "because", "metric_key", "duration_days", "budget_cents", "touches_price", "success_rule", "stop_rule"]) delete data[k];
    try { await api(`/api/lab/${it.id}`, { method: "PATCH", body: { data, version: it.version } }); toast.ok("План сохранён"); await reload(); }
    catch (e) { toast.error(e, "План не сохранён"); } finally { setBusy(false); }
  }
  const metric = card.metric;
  const field = (label: string, node: ReactNode, hint?: string) => <div><label className="label">{label}</label>{node}{hint && <p className="mt-1 text-[12px] text-muted">{hint}</p>}</div>;
  const dis = locked;
  const dis2 = locked || frozen;
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      {frozen && !locked && <p className="rounded-lg bg-stone-2 px-3 py-2 text-[13px] text-muted">Тест запущен: гипотеза, метрика, срок и решение заранее заданы до запуска и не меняются. Можно править канал, аудиторию и материалы.</p>}
      <div className="grid gap-4 md:grid-cols-3">
        {field("Если мы…", <textarea className="input" rows={3} value={f.if} onChange={(e) => set("if", e.target.value)} disabled={dis2} />)}
        {field("то…", <textarea className="input" rows={3} value={f.then} onChange={(e) => set("then", e.target.value)} disabled={dis2} />)}
        {field("потому что…", <textarea className="input" rows={3} value={f.because} onChange={(e) => set("because", e.target.value)} disabled={dis2} />)}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        {field("Метрика из каталога", <MetricSelect business={it.business} value={f.metric_key} onChange={(x) => set("metric_key", x)} disabled={dis2} />, metric ? `Минимум для вердикта: ${metric.min_days} дн${metric.min_n ? `, ${metric.min_n} наблюдений` : ""}.` : undefined)}
        {field("Было (из данных, только чтение)", <input className="input" value={d.baseline != null ? String(d.baseline).replace(".", ",") : "нет данных"} disabled readOnly />, "Берётся за 4 недели до старта и замораживается при запуске.")}
        {field("Канал", <input className="input" value={f.channel} onChange={(e) => set("channel", e.target.value)} disabled={dis} />)}
        {field("Аудитория", <input className="input" value={f.audience} onChange={(e) => set("audience", e.target.value)} disabled={dis} />)}
        {field("Срок, дней", <input className="input num" inputMode="numeric" value={f.duration_days} onChange={(e) => set("duration_days", e.target.value)} disabled={dis2} />)}
        {field("Бюджет, €", <input className="input num" inputMode="decimal" value={f.budget} onChange={(e) => set("budget", e.target.value)} disabled={dis2} placeholder="0" />)}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.touches_price} onChange={(e) => set("touches_price", e.target.checked)} disabled={dis2} /> В тесте меняются цена, скидка или оффер (запуск пойдёт на апрув владельцу)</label>
      <fieldset className="grid gap-4 md:grid-cols-2" disabled={dis2}>
        <legend className="label">Решение заранее</legend>
        <div className="flex items-end gap-2"><div className="w-36"><label className="label">Успех, если</label><select className="input" value={f.sOp} onChange={(e) => set("sOp", e.target.value as "gte" | "lte")}><option value="gte">не меньше</option><option value="lte">не больше</option></select></div><div className="flex-1"><label className="label">Значение{metric ? `, ${UNIT[metric.unit] ?? metric.unit}` : ""}</label><input className="input num" inputMode="decimal" value={f.sVal} onChange={(e) => set("sVal", e.target.value)} /></div></div>
        <div className="flex items-end gap-2"><div className="w-36"><label className="label">Убираем, если</label><select className="input" value={f.xOp} onChange={(e) => set("xOp", e.target.value as "lt" | "gt")}><option value="lt">меньше</option><option value="gt">больше</option></select></div><div className="flex-1"><label className="label">Значение</label><input className="input num" inputMode="decimal" value={f.xVal} onChange={(e) => set("xVal", e.target.value)} /></div></div>
      </fieldset>
      <div className="grid gap-4 md:grid-cols-2">
        {field("Задачи подготовки (по строке)", <textarea className="input" rows={3} value={f.prep} onChange={(e) => set("prep", e.target.value)} disabled={dis} />, "Создаются, когда тест запущен.")}
        {field("Материалы: что подготовить (по строке)", <textarea className="input" rows={3} value={f.briefs} onChange={(e) => set("briefs", e.target.value)} disabled={dis} />, "Черновики постов появятся при решении «Масштабировать».")}
      </div>
      {!locked && <button className="btn-primary" disabled={busy}>{busy ? "Сохраняю…" : "Сохранить план"}</button>}
    </form>
  );
}

function MetricSelect({ business, value, onChange, disabled }: { business: string | null; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const [opts, setOpts] = useState<{ key: string; label: string }[] | null>(null);
  if (!opts) { void api<{ metrics: { key: string; label: string }[] }>(`/api/lab/metrics${business ? `?business=${business}` : ""}`).then((r) => setOpts(r.metrics)).catch(() => setOpts([])); }
  const list = opts ?? [];
  return (
    <select className="input" value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
      <option value="">— выберите метрику —</option>
      {value && !list.some((m) => m.key === value) && <option value={value}>{value}</option>}
      {list.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
    </select>
  );
}

// ------------------------------------------------------------------ Данные

function DataTab({ card, act }: { card: CardData; act: (b: Record<string, unknown>, ok: string) => Promise<boolean> }) {
  const it = card.item;
  const metric = card.metric;
  const open = (it.step === "running" || it.step === "result") && card.canWrite;
  const [day, setDay] = useState("");
  const [value, setValue] = useState("");
  const [n, setN] = useState("");
  const [excl, setExcl] = useState<{ day: string; reason: string } | null>(null);
  const days = useMemo(() => {
    const m = new Map<string, { day: string; value: string; n: number | null; source: string; excluded: boolean; reason: string | null; note: string | null }>();
    for (const r of card.measurements) { const cur = m.get(r.day); if (!cur || (r.source === "manual" && cur.source !== "manual")) m.set(r.day, { day: r.day, value: String(r.value), n: r.n, source: r.source, excluded: r.excluded, reason: r.excludedReason, note: r.note }); }
    return [...m.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
  }, [card.measurements]);
  return (
    <div className="space-y-4">
      {metric && <p className="text-sm text-muted">Метрика: <b className="text-ink">{metric.label}</b> ({UNIT[metric.unit] ?? metric.unit}). Дни из данных подтягиваются сами каждое утро; вручную можно внести то, чего в данных нет.</p>}
      {open && (
        <form className="flex flex-wrap items-end gap-2 rounded-xl border border-line bg-white p-3" onSubmit={async (e) => { e.preventDefault(); const ok = await act({ action: "measure", day, value: Number(value.replace(",", ".")), ...(n ? { n: Number(n) } : {}) }, "Число внесено"); if (ok) { setValue(""); setN(""); } }}>
          <div><label className="label" htmlFor="md">День</label><input id="md" type="date" className="input" value={day} onChange={(e) => setDay(e.target.value)} required /></div>
          <div><label className="label" htmlFor="mv">Значение{metric ? `, ${UNIT[metric.unit] ?? metric.unit}` : ""}</label><input id="mv" className="input num" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} required /></div>
          {metric?.agg === "ratio" && <div><label className="label" htmlFor="mn">Из скольких</label><input id="mn" className="input num" inputMode="numeric" value={n} onChange={(e) => setN(e.target.value)} /></div>}
          <button className="btn-primary" disabled={!day || !value}>Внести число</button>
          <button type="button" className="btn-ghost" onClick={() => void act({ action: "sync" }, "Данные обновлены")}>Обновить из данных</button>
        </form>
      )}
      {days.length === 0 ? <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">Чисел пока нет. {it.step === "running" ? "Первые дни появятся утром после старта." : "Тест ещё не запущен."}</p> : (
        <div className="overflow-x-auto rounded-xl border border-line bg-white">
          <table className="w-full text-sm" data-lab-days>
            <thead><tr className="border-b border-line text-left text-[12px] text-muted"><th className="px-3 py-2">День</th><th className="px-3 py-2">Значение</th><th className="px-3 py-2">Откуда</th><th className="px-3 py-2" /></tr></thead>
            <tbody>
              {days.map((r) => (
                <tr key={r.day} className={clsx("border-b border-line/60 last:border-0", r.excluded && "text-muted line-through decoration-muted/50")}>
                  <td className="num px-3 py-2">{fmtDay(r.day)}</td><td className="num px-3 py-2">{r.value.replace(".", ",")}{r.n != null ? ` из ${r.n}` : ""}</td>
                  <td className="px-3 py-2">{r.source === "manual" ? "внесено вручную" : "из данных"}{r.excluded && r.reason ? ` · исключён: ${r.reason}` : ""}</td>
                  <td className="px-3 py-2 text-right">{open && (r.excluded ? <button className="btn-quiet" onClick={() => void act({ action: "restore", day: r.day }, "День возвращён")}>Вернуть</button> : <button className="btn-quiet" onClick={() => setExcl({ day: r.day, reason: "" })}>Исключить</button>)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {excl && (
        <form className="space-y-2 rounded-xl border border-line bg-white p-3" onSubmit={async (e) => { e.preventDefault(); if (await act({ action: "exclude", day: excl.day, reason: excl.reason }, "День исключён из зачёта")) setExcl(null); }}>
          <label className="label" htmlFor="xr">Почему исключаем {fmtDay(excl.day)} (останется в итоге)</label>
          <input id="xr" className="input" value={excl.reason} onChange={(e) => setExcl({ ...excl, reason: e.target.value })} autoFocus placeholder="Например: студия была закрыта" />
          <div className="flex gap-2"><button className="btn-primary" disabled={!excl.reason.trim()}>Исключить день</button><button type="button" className="btn-quiet" onClick={() => setExcl(null)}>Не надо</button></div>
        </form>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ Итог и решение

function ResultTab({ card, act, move, d }: { card: CardData; act: (b: Record<string, unknown>, ok: string) => Promise<boolean>; move: (to: string, ok: string, x?: Record<string, unknown>) => Promise<boolean>; d: D }) {
  const it = card.item;
  const rep = card.reports.filter((r) => r.kind === "report").at(-1);
  const dec = card.reports.filter((r) => r.kind === "decision").at(-1);
  const rb = (rep?.body ?? {}) as { tested?: string; got?: string; trust?: string; caveats?: string[] };
  const db = (dec?.body ?? {}) as { decision?: DecisionKind; keep?: string[]; improve?: string[]; remove?: string[]; next_hypotheses?: string[]; actions?: { title: string }[] };
  const [r, setR] = useState({ tested: rb.tested ?? "", got: rb.got ?? "", caveats: (rb.caveats ?? []).join("\n") });
  const [x, setX] = useState({ decision: (db.decision ?? "") as DecisionKind | "", keep: (db.keep ?? []).join("\n"), improve: (db.improve ?? []).join("\n"), remove: (db.remove ?? []).join("\n"), next: (db.next_hypotheses ?? []).join("\n"), actions: (db.actions ?? []).map((a) => a.title).join("\n") });
  const [know, setKnow] = useState("");
  const editReport = it.step === "result" && card.canWrite;
  const editDecision = it.step === "decision" && card.canWrite;
  const works = card.verdict?.verdict === "works";
  const applied = d.applied as { task_ids?: string[]; draft_ids?: string[] } | undefined;
  if (!["result", "decision", "closed"].includes(it.step)) return <p className="rounded-xl border border-dashed border-line p-6 text-center text-sm text-muted">Итог появится, когда тест закончится. Вердикт считает программа по правилу, записанному до запуска: раньше минимума срока и числа наблюдений он невозможен.</p>;
  return (
    <div className="space-y-6">
      {card.verdict && <MetricVerdict v={card.verdict} />}
      <section className="space-y-3">
        <h3 className="h2">Итог</h3>
        {rep?.aiRunId && <p className="text-[12px] text-ai">✦ Текст написал ИИ; вердикт и доверие посчитала программа.</p>}
        <div><label className="label" htmlFor="rt">Что тестировали</label><textarea id="rt" className="input" rows={3} value={r.tested} onChange={(e) => setR({ ...r, tested: e.target.value })} disabled={!editReport} /></div>
        <div><label className="label" htmlFor="rg">Что получилось</label><textarea id="rg" className="input" rows={3} value={r.got} onChange={(e) => setR({ ...r, got: e.target.value })} disabled={!editReport} /></div>
        <div><label className="label">Насколько можно верить</label><p className="text-sm">{card.verdict?.trustWord ?? "—"}</p></div>
        <div><label className="label" htmlFor="rc">Что могло обмануть (по строке)</label><textarea id="rc" className="input" rows={3} value={r.caveats} onChange={(e) => setR({ ...r, caveats: e.target.value })} disabled={!editReport} /></div>
        {editReport && <div className="flex flex-wrap gap-2"><button className="btn-ghost" onClick={() => void act({ action: "report", tested: r.tested, got: r.got, caveats: lines(r.caveats) }, "Итог сохранён")}>Сохранить итог</button><button className="btn-primary" onClick={() => void move("decision", "Итог принят")}>Принять итог</button><button className="btn-ghost" onClick={() => void act({ action: "agent", agent: "results_analyst" }, "Готово")}>{card.aiAvailable ? "✦ Написать итог" : "Написать итог"}</button></div>}
      </section>

      {["decision", "closed"].includes(it.step) && (
        <section className="space-y-3">
          <h3 className="h2">Решение</h3>
          <div role="radiogroup" aria-label="Решение" className="flex flex-wrap gap-2">
            {(Object.keys(DECISION_LABEL) as DecisionKind[]).map((k) => {
              const off = !editDecision || (k === "scale" && !works);
              return <button key={k} type="button" role="radio" aria-checked={x.decision === k} disabled={off} title={k === "scale" && !works ? "Масштабировать можно только при вердикте «Работает»" : undefined}
                onClick={() => setX({ ...x, decision: k })} className={clsx("btn border", x.decision === k ? "border-primary bg-primary text-white" : "border-line bg-white text-ink")}>{DECISION_LABEL[k]}</button>;
            })}
          </div>
          {!works && editDecision && <p className="text-[12px] text-muted">«Масштабировать» доступно только при вердикте «Работает».</p>}
          {([["keep", "Что оставляем"], ["improve", "Что дорабатываем"], ["remove", "Что убираем"], ["next", "Следующие гипотезы (до 3, по строке)"], ["actions", "Что делаем: задачи (по строке)"]] as const).map(([k, label]) => (
            <div key={k}><label className="label" htmlFor={`x-${k}`}>{label}</label><textarea id={`x-${k}`} className="input" rows={2} value={x[k]} onChange={(e) => setX({ ...x, [k]: e.target.value })} disabled={!editDecision} /></div>
          ))}
          {editDecision && <div className="flex flex-wrap gap-2">
            <button className="btn-ghost" disabled={!x.decision} onClick={() => void act({ action: "decision", body: { decision: x.decision, keep: lines(x.keep), improve: lines(x.improve), remove: lines(x.remove), next_hypotheses: lines(x.next).slice(0, 3), actions: lines(x.actions).map((title) => ({ title })) } }, "Решение сохранено")}>Сохранить решение</button>
            <button className="btn-primary" disabled={!dec || dec.status !== "draft"} onClick={() => void move("closed", "Решение применено")}>Применить решение</button>
            <button className="btn-ghost" onClick={() => void act({ action: "agent", agent: "conclusion_author" }, "Готово")}>{card.aiAvailable ? "✦ Предложить решение" : "Подсказать решение"}</button>
          </div>}
          {it.step === "closed" && applied && <p className="rounded-lg bg-ok/10 px-3 py-2 text-sm text-ok">Применено: {applied.task_ids?.length ?? 0} {plural(applied.task_ids?.length ?? 0, ["задача", "задачи", "задач"])}, {applied.draft_ids?.length ?? 0} {plural(applied.draft_ids?.length ?? 0, ["черновик", "черновика", "черновиков"])}.</p>}
        </section>
      )}

      {it.step === "closed" && (
        <section className="space-y-2">
          <h3 className="h2">Знание</h3>
          {card.learning ? <p className="text-[15px]">{card.learning.statement}</p> : card.canWrite ? (
            <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); void act({ action: "learning", statement: know }, "Знание сохранено"); }}>
              <label className="label" htmlFor="kn">Что мы узнали (одним предложением; сохраняет человек)</label>
              <input id="kn" className="input" value={know} onChange={(e) => setKnow(e.target.value)} maxLength={300} placeholder="Например: короткие видео реакций дают 7 первых визитов в неделю вместо 4" />
              <button className="btn-primary" disabled={know.trim().length < 8}>Сохранить знание</button>
            </form>
          ) : <p className="text-sm text-muted">Знание ещё не записано.</p>}
        </section>
      )}
    </div>
  );
}
