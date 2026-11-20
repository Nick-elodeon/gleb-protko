"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { api } from "@/lib/api-client";
import { FeedCardView } from "./feed-card";
import { FilterChips } from "@/components/ui/filter-chips";
import { InfoTip } from "@/components/ui/info-tip";
import { ModalSheet } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { useSubmit } from "@/components/crm/use-submit";
import type { DecisionActionId, DecisionCardModel, DecisionPayload, ExecState } from "@/lib/contracts";
import type { FeedCard } from "@/lib/decisions/today-feed";
import { opensFullCard, type Chip } from "@/lib/decisions/rank";

export type FeedDTO = { cards: FeedCard[]; counts: Record<Chip | "all", number>; safe: { id: string; title: string }[] };

const SHOW_MS = 5000;
const CHIPS: { value: Chip | "all"; label: string }[] = [{ value: "all", label: "Все" }, { value: "money", label: "Деньги" }, { value: "clients", label: "Клиенты" }, { value: "content", label: "Контент" }, { value: "ads", label: "Реклама" }];
const BATCH_TIP = "Только то, что не уходит наружу и не тратит деньги: черновики, планы, задачи. Публикации, ответы клиентам и реклама всегда по одной.";
/** Эти решения принимаются в полной карточке (`/?open=`): там подтверждение и все детали. */
const needsPanel = opensFullCard;

type ApprovalRes = { ok?: boolean; message?: string; approval?: { exec: { state: ExecState; text: string } | null } | null };

/**
 * Лента «Ждёт вас» (03-spec §4.2): чипы-фильтры, карточки решений, «Ещё N ждут», пакет «Одобрить безопасные».
 * На виду 5 карточек (телефон 3). Решённая карточка 5 секунд показывает состояние на месте, затем уходит.
 */
export function TodayFeed({ feed, canBatch, expandAll = false, empty, initialChip }: { feed: FeedDTO; canBatch: boolean; expandAll?: boolean; empty?: React.ReactNode; initialChip?: Chip }) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [chip, setChip] = useState<Chip | "all">(initialChip ?? "all");
  const [more, setMore] = useState(expandAll);
  const [local, setLocal] = useState<Record<string, { state: ExecState; text: string }>>({});
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);

  const list = useMemo(() => feed.cards.filter((c) => !gone.has(c.approvalId) && (chip === "all" || c.chip === chip)), [feed.cards, gone, chip]);
  const hiddenDesktop = more ? 0 : Math.max(0, list.length - 5);
  const hiddenPhone = more ? 0 : Math.max(0, list.length - 3);
  const waiting = feed.cards.length - gone.size;

  const leave = (id: string) => setTimeout(() => { setGone((g) => new Set(g).add(id)); router.refresh(); }, SHOW_MS);
  const show = (id: string, exec: { state: ExecState; text: string }) => { setLocal((l) => ({ ...l, [id]: exec })); toast.ok(exec.text); leave(id); };

  const decide = (id: string, body: Record<string, unknown>, fallback: ExecState, text: string, fail: string) => run(async () => {
    try {
      const r = await api<ApprovalRes>(`/api/approvals/${id}/decide`, { method: "POST", body });
      if (r.ok === false) { toast.error(new Error(r.message ?? fail), fail); router.refresh(); return; }
      show(id, r.approval?.exec ?? { state: fallback, text });
    } catch (e) { toast.error(e, fail); }
  });

  /** Комментарий: ИИ переделывает карточку («версия 2»); виды без текста закрываются как «Нет · нужна правка» (правило из комментария выводится в обоих случаях). */
  const comment = (m: DecisionCardModel, text: string) => {
    const card = feed.cards.find((c) => c.approvalId === m.id);
    const learns = card?.learns === true ? " ИИ учтёт это в следующих предложениях." : "";
    const fallback = () => decide(m.id, { decision: "reject", reason: "Нужна правка", comment: text }, "rejected", `Комментарий записан.${learns} Предложение закрыто`, "Не удалось сохранить комментарий");
    if (!card?.revisable) return void fallback();
    return void run(async () => {
      try {
        const r = await api<{ ok: boolean; code?: string; message: string }>(`/api/approvals/${m.id}/revise`, { method: "POST", body: { comment: text } });
        if (r.ok) { toast.ok(r.message); setGone((g) => new Set(g).add(m.id)); router.refresh(); return; }
        if (r.code === "not_supported") { await fallback(); return; }
        toast.error(new Error(r.message), "Не переделали");
      } catch (e) { toast.error(e, "Не удалось переделать"); }
    });
  };

  const answerRule = (lessonId: string, yes: boolean) => run(async () => {
    try { const r = await api<{ message: string }>(`/api/ai/lessons/${lessonId}`, { method: "POST", body: { action: yes ? "activate" : "archive" } }); toast.ok(yes ? "Запомнили: правило включено" : "Не запоминаем"); void r; router.refresh(); }
    catch (e) { toast.error(e, "Не удалось сохранить"); }
  });

  const act = (m: DecisionCardModel, a: DecisionActionId, p?: DecisionPayload) => {
    switch (a) {
      case "yes": return needsPanel(m.kind) ? router.push(`/?open=${m.id}`) : void decide(m.id, { decision: "approve" }, "done", "Сделано", "Не удалось выполнить");
      case "no": return void decide(m.id, { decision: "reject", reason: p?.reason ?? "Не сейчас", comment: p?.text }, "rejected", `Нет · ${p?.reason ?? "не сейчас"}`, "Не удалось отклонить");
      case "comment": return void comment(m, p?.text ?? "");
      case "other_format": return m.altHref ? router.push(m.altHref) : undefined;
      case "done": return void decide(m.id, { decision: "reject", reason: "Уже сделано" }, "done", "Отмечено: сделано вами", "Не удалось отметить");
      case "not_needed": return void decide(m.id, { decision: "reject", reason: "Не нужно" }, "rejected", "Нет · не нужно", "Не удалось отметить");
      case "snooze": return void run(async () => { try { await api(`/api/approvals/${m.id}/snooze`, { method: "POST", body: { preset: "tomorrow" } }); toast.ok("Отложено до завтра"); setGone((g) => new Set(g).add(m.id)); router.refresh(); } catch (e) { toast.error(e, "Не удалось отложить"); } });
      // «Передать исполнителю»: задача исполнителю с инструкцией, решение уходит к нему (П9, `POST /api/tasks/handoff`)
      case "handoff": return void run(async () => { try { const r = await api<{ message: string }>("/api/tasks/handoff", { method: "POST", body: { approvalId: m.id } }); toast.ok(r.message); setGone((g) => new Set(g).add(m.id)); router.refresh(); } catch (e) { toast.error(e, "Не удалось передать"); } });
      case "details": return router.push(`/?open=${m.id}`);
      case "undo": case "rollback": return m.openHref ? router.push(m.openHref) : undefined;
      case "mute_kind": return void decide(m.id, { decision: "reject", reason: "Не сейчас", comment: "Не предлагай такое" }, "rejected", "Нет · такое больше не предлагаем", "Не удалось сохранить");
      case "auto_level": return void run(async () => {
        try { const r = await api<{ ok: boolean; message: string }>(`/api/approvals/${m.id}/level`, { method: "POST", body: {} }); if (r.ok) { toast.ok(r.message); router.refresh(); } else toast.error(new Error(r.message), "Пока нельзя"); }
        catch (e) { toast.error(e, "Не удалось сохранить"); }
      });
      default: return undefined;
    }
  };

  const approveSafe = () => run(async () => {
    try {
      const ids = feed.safe.map((s) => s.id);
      const r = await api<{ batchKey: string | null; approved: string[]; skipped: { id: string; reason: string }[] }>("/api/approvals/batch", { method: "POST", body: { ids } });
      const key = r.batchKey;
      if (r.approved.length && key) toast.undo(`Одобрено ${r.approved.length} · Отменить (10 мин)`, async () => { await api("/api/approvals/batch", { method: "POST", body: { cancel: key } }); router.refresh(); }, 600_000);
      if (r.skipped.length) toast.error(new Error(`Не вошли: ${r.skipped.length} (${r.skipped[0].reason})`), "Часть не одобрена");
      setBatchOpen(false);
      router.refresh();
    } catch (e) { toast.error(e, "Не удалось одобрить"); }
  });

  return (
    <section aria-label="Ждёт вас" className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="h2 min-w-0">Ждёт вас · <span className="num">{waiting}</span></h2>
        {canBatch && feed.safe.length > 0 && (
          <span className="ml-auto inline-flex items-center gap-1">
            <button type="button" className="btn-ghost min-h-11" onClick={() => setBatchOpen(true)}><span className="max-sm:hidden">Одобрить безопасные ({feed.safe.length})</span><span className="sm:hidden">Безопасные ({feed.safe.length})</span></button>
            <InfoTip text={BATCH_TIP} label="Что такое безопасные" />
          </span>
        )}
      </div>
      <FilterChips label="Что показать" value={chip} onChange={(v) => setChip(v as Chip | "all")} options={CHIPS.map((c) => ({ ...c, count: c.value === "all" ? feed.counts.all : feed.counts[c.value] })).filter((o) => o.value === "all" || (o.count ?? 0) > 0 || chip === o.value)} />

      {list.length === 0 ? (empty ?? <p className="text-body text-muted">В этом разделе ничего не ждёт.</p>) : (
        <ul className="space-y-3">
          {list.map((c, i) => (
            <li key={c.approvalId} className={i >= 5 && !more ? "hidden" : i >= 3 && !more ? "max-sm:hidden" : undefined}>
              <FeedCardView model={local[c.approvalId] ? { ...c.model, exec: local[c.approvalId] } : c.model} onAction={(a, p) => act(c.model, a, p)} onRule={answerRule} busy={busy} />
            </li>
          ))}
        </ul>
      )}

      {!more && (hiddenDesktop > 0 || hiddenPhone > 0) && (
        <p className="text-body text-ink-2">
          {hiddenPhone > 0 && <span className="sm:hidden">Ещё {hiddenPhone} ждут</span>}
          {hiddenDesktop > 0 && <span className="max-sm:hidden">Ещё {hiddenDesktop} ждут</span>}
          {" · "}<button type="button" className="link min-h-11" onClick={() => setMore(true)}>Показать все</button>
        </p>
      )}

      <ModalSheet open={batchOpen} onClose={() => setBatchOpen(false)} title={`Будет сделано: ${feed.safe.length}`}
        footer={<><button type="button" className="btn-quiet min-h-11" onClick={() => setBatchOpen(false)}>Отмена</button><button type="button" className="btn-primary min-h-11" disabled={busy || feed.safe.length === 0} onClick={approveSafe}>Одобрить {feed.safe.length}</button></>}>
        <p className="mb-2 text-small text-muted">Пока вы не нажали «Да», ничего не уходит и не тратится.</p>
        <ul className="divide-y divide-line rounded-xl border border-line">{feed.safe.map((s) => <li key={s.id} className="px-3 py-2 text-body">{s.title}</li>)}</ul>
      </ModalSheet>
    </section>
  );
}
