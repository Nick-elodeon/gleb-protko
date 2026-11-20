import Link from "next/link";
import clsx from "clsx";
import type { TreeNode } from "@/lib/ads/meta-tree";
import { dec, eur, eur1, num, pct } from "./fmt";
import { LightLine, StatusChip, href, type Q } from "./parts";

const LABEL = { campaign: "Кампания", adset: "Группа", ad: "Объявление" } as const;

function Numbers({ n, showCrm }: { n: TreeNode; showCrm: boolean }) {
  const cells: [string, string][] = [];
  if (n.spendCents != null) cells.push(["Расход", eur(n.spendCents)]);
  if (n.leads != null) cells.push(["Заявки Meta", num(n.leads)]);
  if (n.cplCents != null) cells.push(["Цена заявки", eur1(n.cplCents)]);
  if (showCrm && n.crmLeads != null) cells.push(["Заявки CRM", num(n.crmLeads)]);
  cells.push(["Показы", num(n.impressions)], ["Кликабельность", pct(n.ctr, 2)]);
  if (n.cpmCents != null) cells.push(["Цена 1000 показов", eur1(n.cpmCents)]);
  if (n.frequency != null) cells.push(["Частота", dec(n.frequency)]);
  if (n.budget) cells.push(["Бюджет", n.budget.dailyCents != null ? `${eur(n.budget.dailyCents)} в день` : `${eur(n.budget.lifetimeCents)} на срок`]);
  return (
    <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 text-xs sm:grid-cols-4 lg:grid-cols-6">
      {cells.map(([k, v]) => <div key={k} className="min-w-0"><dt className="text-muted">{k}</dt><dd className="num truncate text-sm font-semibold text-ink">{v}</dd></div>)}
    </dl>
  );
}

function Row({ n, depth }: { n: TreeNode; depth: number }) {
  const head = (
    <div className="min-w-0 flex-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-xs text-muted">{LABEL[n.level]}</span>
        <StatusChip status={n.status} />
        {n.learning && <span className="chip bg-stone-2 text-ink-2">● реклама учится</span>}
        {n.lang && n.level === "campaign" && <span className="chip border border-line text-muted">{n.lang.toUpperCase()}</span>}
        {n.level === "campaign" && !n.namingOk && <span className="chip border border-line text-muted" title="Название не по конвенции">нестандартное имя</span>}
      </div>
      <p className="mt-0.5 break-words font-semibold leading-snug">{n.name}</p>
      <LightLine light={n.assessment.light} text={n.assessment.text} />
      <Numbers n={n} showCrm={n.level === "campaign"} />
    </div>
  );
  if (!n.children.length) return <div className={clsx("border-t border-line px-3 py-3 first:border-t-0", depth > 0 && "bg-stone/40")}>{head}</div>;
  return (
    <details className={clsx("group border-t border-line first:border-t-0", depth > 0 && "bg-stone/40")}>
      <summary className="flex cursor-pointer list-none items-start gap-2 px-3 py-3 [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="mt-1 inline-block w-3 shrink-0 text-muted transition-transform group-open:rotate-90">›</span>
        {head}
      </summary>
      <div className="ml-3 border-l border-line">{n.children.map((c) => <Row key={c.id} n={c} depth={depth + 1} />)}</div>
    </details>
  );
}

export function CampaignTree({ tree, q, total, isOwner, unassigned }: { tree: TreeNode[]; q: Q; total: number; isOwner: boolean; unassigned: number }) {
  const filters: [string, Partial<Q>, boolean][] = [
    ["Все", { st: "all" }, (q.st ?? "all") === "all"], ["Включённые", { st: "active" }, q.st === "active"], ["Выключенные", { st: "paused" }, q.st === "paused"], ["Только с проблемами", { prob: q.prob === "1" ? undefined : "1" }, q.prob === "1"],
  ];
  return (
    <section aria-label="Кампании" className="mb-6">
      <div className="-mx-4 mb-3 flex gap-1.5 overflow-x-auto px-4 md:mx-0 md:px-0" role="group" aria-label="Фильтры">
        {filters.map(([label, patch, on]) => <Link key={label} href={href(q, patch)} aria-pressed={on} className={clsx("inline-flex min-h-[44px] shrink-0 items-center rounded-xl border px-3 text-sm font-semibold", on ? "border-primary bg-primary/10 text-ink" : "border-line text-ink-2")}>{label}</Link>)}
      </div>
      {tree.length === 0 ? (
        <div className="card px-5 py-8 text-center text-sm text-muted">
          {total === 0 && unassigned > 0 && isOwner
            ? <>Кампании есть, но не привязаны к бизнесу: {unassigned}. <Link className="font-semibold text-primary" href="/marketing/connections">Открыть привязку</Link></>
            : total === 0 ? "Кампаний за период нет." : <>По этим фильтрам ничего. <Link className="font-semibold text-primary" href={href(q, { st: "all", prob: undefined, q: undefined })}>Сбросить</Link></>}
        </div>
      ) : <div className="card overflow-hidden">{tree.map((n) => <Row key={n.id} n={n} depth={0} />)}</div>}
    </section>
  );
}
