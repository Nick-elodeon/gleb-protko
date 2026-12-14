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
import { t } from "@/i18n";
import { rejectLabel } from "@/components/ui/decision-card";
import { FEED_GROUP_ORDER, emptyGroups, feedGroupOf, groupChips, groupFeed, type FeedGroup } from "@/lib/decisions/groups";
import { groupChipLabel, groupTitle, waitingBreakdown } from "@/lib/decisions/waiting-text";
import Link from "next/link";

export type FeedDTO = { cards: FeedCard[]; counts: Record<Chip | "all", number>; safe: { id: string; title: string }[] };

const SHOW_MS = 5000;
/** Эти решения принимаются в полной карточке (`/?open=`): там подтверждение и все детали. */
const needsPanel = opensFullCard;

const keyOf = (c: FeedCard) => ({ kind: "approval", approvalKind: c.model.kind });
const keyOfGroup = (c: FeedCard): FeedGroup => feedGroupOf(keyOf(c));

type ApprovalRes = { ok?: boolean; message?: string; approval?: { exec: { state: ExecState; text: string } | null } | null };

/**
 * Лента «Ждёт вас» (03-spec §4.2): чипы-фильтры, карточки решений, «Ещё N ждут», пакет «Одобрить безопасные».
 * На виду 5 карточек (телефон 3). Решённая карточка 5 секунд показывает состояние на месте, затем уходит.
 */
export function TodayFeed({ feed, canBatch, expandAll = false, empty, initialChip, summary, inList = false, extras }: {
  feed: FeedDTO; canBatch: boolean; expandAll?: boolean; empty?: React.ReactNode; initialChip?: FeedGroup;
  /** Round 4: THE «Ждут вас» number (mineSummary: the header «✓ N», the menu badge, /decisions) with its parts; the cards are its approvals. */
  summary?: { total: number; groups: Record<FeedGroup, number> };
  /** On /decisions the page title already says «Ждут вас: N — …»: the cards get a plain heading without a second number. */
  inList?: boolean;
  /**
   * Round 6: on /decisions the rows that are not approval cards (a step for you, failures, «Отправить вручную», «Проверить задачу»,
   * mentions and assignments) live in the SAME groups as the cards — one heading «Задачи (7)» for the data card and the 5 steps.
   */
  extras?: Partial<Record<FeedGroup, { n: number; node: React.ReactNode }>>;
}) {
  const router = useRouter();
  const toast = useToast();
  const { busy, run } = useSubmit();
  const [chip, setChip] = useState<FeedGroup | "all">(initialChip ?? "all");
  const [more, setMore] = useState(expandAll);
  const [local, setLocal] = useState<Record<string, { state: ExecState; text: string }>>({});
  const [gone, setGone] = useState<Set<string>>(new Set());
  const [batchOpen, setBatchOpen] = useState(false);

  const live = useMemo(() => feed.cards.filter((c) => !gone.has(c.approvalId)), [feed.cards, gone]);
  const cardGroups = useMemo(() => { const g = emptyGroups(); for (const x of groupFeed(live, keyOf)) g[x.group] = x.items.length; return g; }, [live]);
  /**
   * Round 6: ONE grouping (groups.ts) — the chips, the headings and the parts count the same rows. On /decisions: the cards + the
   * other rows of a group; on «Сегодня»: the «Ждут вас» summary (the cards are its approvals, the rest is a link per group).
   */
  const groupN = useMemo(() => {
    const g = emptyGroups();
    const decided = emptyGroups();
    for (const c of feed.cards) if (gone.has(c.approvalId)) decided[keyOfGroup(c)] += 1;
    for (const k of FEED_GROUP_ORDER) g[k] = inList || !summary ? cardGroups[k] + (extras?.[k]?.n ?? 0) : Math.max(cardGroups[k], (summary.groups[k] ?? 0) - decided[k]);
    return g;
  }, [cardGroups, extras, inList, summary, feed.cards, gone]);
  const list = useMemo(() => live.filter((c) => chip === "all" || keyOfGroup(c) === chip), [live, chip]);
  // grouped (groups.ts): the cards keep their rank inside a group; «first 5 / 3 visible» counts across the groups in their order
  const grouped = useMemo(() => {
    let start = 0;
    const byGroup = new Map(groupFeed(list, keyOf).map((g) => [g.group, g.items] as const));
    return FEED_GROUP_ORDER.filter((g) => (chip === "all" || chip === g) && groupN[g] > 0).map((group) => {
      const items = byGroup.get(group) ?? [];
      const out = { group, items, start, rest: inList ? 0 : Math.max(0, groupN[group] - items.length) };
      start += items.length; return out;
    });
  }, [list, chip, groupN, inList]);
  const chips = groupChips(groupN).map((c) => ({ value: c.value, label: groupChipLabel(c.value), count: c.n }));
  const hiddenDesktop = more ? 0 : Math.max(0, list.length - 5);
  const hiddenPhone = more ? 0 : Math.max(0, list.length - 3);
  const waiting = feed.cards.length - gone.size;

  const leave = (id: string) => setTimeout(() => { setGone((g) => new Set(g).add(id)); router.refresh(); }, SHOW_MS);
  const show = (id: string, exec: { state: ExecState; text: string }, note?: string) => {
    const shown = note ? { ...exec, text: `${exec.text} ${note}` } : exec;
    setLocal((l) => ({ ...l, [id]: shown })); toast.ok(shown.text); leave(id);
  };

  const decide = (id: string, body: Record<string, unknown>, fallback: ExecState, text: string, fail: string, note?: string) => run(async () => {
    try {
      const r = await api<ApprovalRes>(`/api/approvals/${id}/decide`, { method: "POST", body });
      if (r.ok === false) { toast.error(new Error(r.message ?? fail), fail); router.refresh(); return; }
      show(id, r.approval?.exec ?? { state: fallback, text }, note);
    } catch (e) { toast.error(e, fail); }
  });

  // В базу причины и комментарии пишутся по-русски (данные: по ним учится ИИ), на экране — перевод.
  /** Комментарий: ИИ переделывает карточку («версия 2»); виды без текста закрываются как «Нет · нужна правка» (правило из комментария выводится в обоих случаях). */
  const comment = (m: DecisionCardModel, text: string) => {
    const card = feed.cards.find((c) => c.approvalId === m.id);
    const learns = card?.learns === true ? t("today.todayFeed.iiUchtetEtoV") : "";
    const fallback = (why?: string) => decide(m.id, { decision: "reject", reason: "Нужна правка", comment: text }, "rejected", t("today.todayFeed.kommentariyZapisanPredlozhenieZakryt", { learns }), t("today.todayFeed.neUdalosSohranitKommentariy"), why);
    if (!card?.revisable) return void fallback(card?.reviseNote);
    return void run(async () => {
      try {
        const r = await api<{ ok: boolean; code?: string; message: string }>(`/api/approvals/${m.id}/revise`, { method: "POST", body: { comment: text } });
        if (r.ok) { toast.ok(r.message); setGone((g) => new Set(g).add(m.id)); router.refresh(); return; }
        if (r.code === "not_supported") { await fallback(r.message); return; }
        toast.error(new Error(r.message), t("today.todayFeed.nePeredelali"));
      } catch (e) { toast.error(e, t("common.common.neUdalosPeredelat")); }
    });
  };

  const answerRule = (lessonId: string, yes: boolean) => run(async () => {
    try { const r = await api<{ message: string }>(`/api/ai/lessons/${lessonId}`, { method: "POST", body: { action: yes ? "activate" : "archive" } }); toast.ok(yes ? t("today.todayFeed.zapomniliPraviloVklyucheno") : t("today.todayFeed.neZapominaem")); void r; router.refresh(); }
    catch (e) { toast.error(e, t("common.common.neUdalosSohranit")); }
  });

  const act = (m: DecisionCardModel, a: DecisionActionId, p?: DecisionPayload) => {
    switch (a) {
      case "yes": return needsPanel(m.kind) ? router.push(`/?open=${m.id}`) : void decide(m.id, { decision: "approve" }, "done", t("common.common.sdelano"), t("today.todayFeed.neUdalosVypolnit"));
      case "no": return void decide(m.id, { decision: "reject", reason: p?.reason ?? "Не сейчас", comment: p?.text }, "rejected", t("today.todayFeed.net", { reason: p?.reason ? rejectLabel(p.reason) : t("today.todayFeed.neSeychas") }), t("common.common.neUdalosOtklonit"));
      case "comment": return void comment(m, p?.text ?? "");
      case "other_format": return m.altHref ? router.push(m.altHref) : undefined;
      case "done": return void decide(m.id, { decision: "reject", reason: "Уже сделано" }, "done", t("today.todayFeed.otmechenoSdelanoVami"), t("today.todayFeed.neUdalosOtmetit"));
      case "not_needed": return void decide(m.id, { decision: "reject", reason: "Не нужно" }, "rejected", t("today.todayFeed.netNeNuzhno"), t("today.todayFeed.neUdalosOtmetit"));
      case "snooze": return void run(async () => { try { await api(`/api/approvals/${m.id}/snooze`, { method: "POST", body: { preset: "tomorrow" } }); toast.ok(t("common.common.otlozhenoDoZavtra")); setGone((g) => new Set(g).add(m.id)); router.refresh(); } catch (e) { toast.error(e, t("common.common.neUdalosOtlozhit")); } });
      // «Передать исполнителю»: задача исполнителю с инструкцией, решение уходит к нему (П9, `POST /api/tasks/handoff`)
      case "handoff": return void run(async () => { try { const r = await api<{ message: string }>("/api/tasks/handoff", { method: "POST", body: { approvalId: m.id } }); toast.ok(r.message); setGone((g) => new Set(g).add(m.id)); router.refresh(); } catch (e) { toast.error(e, t("common.common.neUdalosPeredat")); } });
      case "details": return router.push(`/?open=${m.id}`);
      case "undo": case "rollback": return m.openHref ? router.push(m.openHref) : undefined;
      case "mute_kind": return void decide(m.id, { decision: "reject", reason: "Не сейчас", comment: "Не предлагай такое" }, "rejected", t("today.todayFeed.netTakoeBolsheNe"), t("common.common.neUdalosSohranit"));
      case "auto_level": return void run(async () => {
        try { const r = await api<{ ok: boolean; message: string }>(`/api/approvals/${m.id}/level`, { method: "POST", body: {} }); if (r.ok) { toast.ok(r.message); router.refresh(); } else toast.error(new Error(r.message), t("today.todayFeed.pokaNelzya")); }
        catch (e) { toast.error(e, t("common.common.neUdalosSohranit")); }
      });
      default: return undefined;
    }
  };

  const approveSafe = () => run(async () => {
    try {
      const ids = feed.safe.map((s) => s.id);
      const r = await api<{ batchKey: string | null; approved: string[]; skipped: { id: string; reason: string }[] }>("/api/approvals/batch", { method: "POST", body: { ids } });
      const key = r.batchKey;
      if (r.approved.length && key) toast.undo(t("today.todayFeed.odobrenoOtmenitMin", { length: r.approved.length }), async () => { await api("/api/approvals/batch", { method: "POST", body: { cancel: key } }); router.refresh(); }, 600_000);
      if (r.skipped.length) toast.error(new Error(t("common.common.neVoshli", { length: r.skipped.length, reason: r.skipped[0].reason })), t("today.todayFeed.chastNeOdobrena"));
      setBatchOpen(false);
      router.refresh();
    } catch (e) { toast.error(e, t("today.todayFeed.neUdalosOdobrit")); }
  });

  return (
    <section aria-label={t("today.todayFeed.zhdetVas")} className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {inList ? <h2 className="h2 min-w-0">{t("decisions.waiting.cards")}</h2> : (
          <div className="min-w-0">
            <h2 className="h2" data-testid="waiting-total">{t("today.todayFeed.zhdetVas2")}<span className="num">{summary ? Math.max(waiting, summary.total - gone.size) : waiting}</span></h2>
            {summary && summary.total > 0 && (
              <p className="text-small text-muted" data-testid="waiting-parts">
                {waitingBreakdown(summary.groups)}
              </p>
            )}
          </div>
        )}
        {canBatch && feed.safe.length > 0 && (
          <span className="ml-auto inline-flex items-center gap-1">
            <button type="button" className="btn-ghost min-h-11" onClick={() => setBatchOpen(true)}><span className="max-sm:hidden">{t("today.todayFeed.odobritBezopasnye", { length: feed.safe.length })}</span><span className="sm:hidden">{t("today.todayFeed.bezopasnye", { length: feed.safe.length })}</span></button>
            <InfoTip text={t("today.todayFeed.batchTip")} label={t("today.todayFeed.chtoTakoeBezopasnye")} />
          </span>
        )}
      </div>
      {chips.length > 2 && <FilterChips label={t("today.todayFeed.chtoPokazat")} value={chip} onChange={(v) => setChip(v as FeedGroup | "all")} options={chips} />}

      {grouped.length === 0 ? (empty ?? <p className="text-body text-muted">{t("today.todayFeed.vEtomRazdeleNichego")}</p>) : (
        // round 2/6: posts to approve, decisions, tasks for a person and assignments are separate groups — the same ones everywhere (groups.ts)
        <div className="space-y-4">
          {grouped.map(({ group, items, start, rest }) => (
            <section key={group} data-group={group} aria-label={groupTitle(group, groupN[group])} className={items.length > 0 && start >= 5 && !more ? "hidden" : items.length > 0 && start >= 3 && !more ? "max-sm:hidden" : undefined}>
              <h3 className="mb-2 text-small font-semibold text-muted" data-testid={`group-${group}`}>{groupTitle(group, groupN[group])}</h3>
              {items.length > 0 && <ul className="space-y-3">
                {items.map((c, k) => { const i = start + k; return (
                  <li key={c.approvalId} className={i >= 5 && !more ? "hidden" : i >= 3 && !more ? "max-sm:hidden" : undefined}>
                    <FeedCardView model={local[c.approvalId] ? { ...c.model, exec: local[c.approvalId] } : c.model} onAction={(a, p) => act(c.model, a, p)} onRule={answerRule} busy={busy} />
                  </li>
                ); })}
              </ul>}
              {inList && extras?.[group]?.node && <div className={items.length > 0 ? "mt-3" : undefined}>{extras[group]!.node}</div>}
              {rest > 0 && <p className="mt-2 text-small text-ink-2"><Link className="link min-h-11" href="/decisions">{t("decisions.waiting.groupRest", { n: rest })}</Link></p>}
            </section>
          ))}
        </div>
      )}

      {!more && (hiddenDesktop > 0 || hiddenPhone > 0) && (
        <p className="text-body text-ink-2">
          {hiddenPhone > 0 && <span className="sm:hidden">{t("today.todayFeed.escheZhdut", { hiddenPhone })}</span>}
          {hiddenDesktop > 0 && <span className="max-sm:hidden">{t("today.todayFeed.escheZhdut2", { hiddenDesktop })}</span>}
          {" · "}<button type="button" className="link min-h-11" onClick={() => setMore(true)}>{t("today.todayFeed.pokazatVse")}</button>
        </p>
      )}

      <ModalSheet open={batchOpen} onClose={() => setBatchOpen(false)} title={t("today.todayFeed.budetSdelano", { length: feed.safe.length })}
        footer={<><button type="button" className="btn-quiet min-h-11" onClick={() => setBatchOpen(false)}>{t("common.common.otmena")}</button><button type="button" className="btn-primary min-h-11" disabled={busy || feed.safe.length === 0} onClick={approveSafe}>{t("today.todayFeed.odobrit", { length: feed.safe.length })}</button></>}>
        <p className="mb-2 text-small text-muted">{t("today.todayFeed.pokaVyNeNazhali")}</p>
        <ul className="divide-y divide-line rounded-xl border border-line">{feed.safe.map((s) => <li key={s.id} className="px-3 py-2 text-body">{s.title}</li>)}</ul>
      </ModalSheet>
    </section>
  );
}
