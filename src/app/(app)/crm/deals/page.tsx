import Link from "next/link";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { seesTotals } from "@/lib/auth/can";
import { boardPipelines, isExternalPipe, type Pipe } from "@/lib/crm/pipelines";
import { PageHeader, Tabs, Money, Pill } from "@/components/ui";
import { Board, type BoardCard } from "@/components/crm/board";
import { NewDeal } from "@/components/crm/deal-actions";
import { dm } from "@/lib/time";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";
/** Карточек на этап на доске; итоги этапа считаются по всем сделкам. */
const PER_STAGE = 50;
const PAGE = 100;

type Row = { d: typeof schema.deals.$inferSelect; name: string };

async function dealRows(ids: string[]): Promise<Row[]> {
  if (!ids.length) return [];
  return db().select({ d: schema.deals, name: schema.contacts.name }).from(schema.deals)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.deals.contactId)).where(inArray(schema.deals.id, ids));
}

/** Первые `n` сделок каждого этапа (по последнему движению), отдельно открытые и закрытые. */
async function topPerStage(pipe: Pipe, open: boolean, n: number): Promise<Row[]> {
  const D = schema.deals;
  const rows = await db().execute(sql`select id from (select ${D.id} as id, row_number() over (partition by ${D.stage}, ${D.status} order by coalesce(${D.closedAt}, ${D.stageChangedAt}) desc) as rn
    from ${D} where ${D.business} = ${pipe.business} and ${D.stage} like ${`${pipe.key}:%`} and ${open ? sql`${D.status} = 'open'` : sql`${D.status} <> 'open'`}) x where rn <= ${n}`) as unknown as { id: string }[];
  return dealRows(rows.map((r) => r.id));
}

export default async function Deals({ searchParams }: { searchParams: Promise<{ p?: string; new?: string; view?: string; s?: string; page?: string }> }) {
  const sp = await searchParams;
  const biz = scopeBiz(await getScope());
  const totals = seesTotals(await getSession());
  const { pipes, defaultKey } = await boardPipelines(biz);
  const pipe = pipes.find((p) => p.key === sp.p) ?? pipes.find((p) => p.key === defaultKey) ?? pipes[0];
  const D = schema.deals;
  const ext = isExternalPipe(pipe);
  const pk = sql<string>`split_part(${D.stage}, ':', 1)`;
  const [openByPipe, byStage] = await Promise.all([
    db().select({ business: D.business, pk, n: sql<number>`count(*)::int` }).from(D).where(and(inArray(D.business, biz), eq(D.status, "open"))).groupBy(D.business, pk),
    db().select({ stage: D.stage, status: D.status, n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${D.value}), 0)::text` }).from(D)
      .where(and(eq(D.business, pipe.business), like(D.stage, `${pipe.key}:%`))).groupBy(D.stage, D.status),
  ]);
  const agg = (pred: (r: (typeof byStage)[number]) => boolean) => byStage.filter(pred).reduce((a, r) => ({ n: a.n + r.n, sum: a.sum + Number(r.sum) }), { n: 0, sum: 0 });
  const openAgg = agg((r) => r.status === "open"), wonAgg = agg((r) => r.status === "won"), lostAgg = agg((r) => r.status === "lost");
  const tabs = <Tabs active={`?p=${pipe.key}`} items={pipes.map((p) => ({ href: `?p=${p.key}`, label: p.label, count: openByPipe.find((r) => r.business === p.business && r.pk === p.key)?.n ?? 0 }))} />;
  const stageLabel = (stage: string) => pipe.stages.find((s) => `${pipe.key}:${s.key}` === stage)?.label ?? stage.split(":")[1] ?? stage;
  const views = (
    <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
      <div className="inline-flex rounded-[10px] border border-line bg-stone p-0.5" role="group" aria-label={t("orders.bitrix.deals.viewLabel")}>
      <Link href={`?p=${pipe.key}`} aria-current={sp.view === "list" ? undefined : "page"} className={sp.view === "list" ? "btn min-h-[40px] text-muted hover:text-ink" : "btn min-h-[40px] bg-white text-ink shadow-sm"}>{t("orders.bitrix.deals.board")}</Link>
      <Link href={`?p=${pipe.key}&view=list`} aria-current={sp.view === "list" ? "page" : undefined} className={sp.view === "list" ? "btn min-h-[40px] bg-white text-ink shadow-sm" : "btn min-h-[40px] text-muted hover:text-ink"}>{t("orders.bitrix.deals.list")}</Link>
      </div>
      {ext && <Pill tone="info">{t("orders.bitrix.fromBitrix")}</Pill>}
    </div>
  );
  const header = (
    <PageHeader title={t("clients.common.sdelki")} sub={totals ? <>{pipe.label}: {t("clients.deals.vRaboteNa", { length: openAgg.n })}<Money short value={openAgg.sum} />{t("clients.deals.vyigrano", { length: wonAgg.n })}</> : <>{pipe.label}: {t("clients.deals.vRaboteVyigrano", { length: openAgg.n, length2: wonAgg.n })}</>}
      actions={<>
        <Link href="/crm/contacts?new=1" className="btn-ghost min-h-[44px]">{t("clients.common.novyyKontakt")}</Link>
        {!sp.new && <Link href={`/crm/deals?new=1&p=${pipe.key}`} className="btn-primary min-h-[44px]">{t("clients.dealActions.novayaSdelka")}</Link>}
      </>} />
  );

  const newDeal = !sp.new ? null : (
    <NewDeal businesses={biz} pipeline={pipe.key} open={!!sp.new}
      options={pipes.flatMap((p) => { const f = p.stages.find((s) => s.semantics === "process"); return f ? [{ key: p.key, business: p.business, label: p.label, first: f.key }] : []; })} />
  );

  if (sp.view === "list") {
    const page = Math.max(1, Number(sp.page) || 1);
    const stageFilter = sp.s && pipe.stages.some((s) => s.key === sp.s) ? `${pipe.key}:${sp.s}` : null;
    const where = and(eq(D.business, pipe.business), stageFilter ? eq(D.stage, stageFilter) : like(D.stage, `${pipe.key}:%`));
    const [ids, [{ n: total }]] = await Promise.all([
      db().select({ id: D.id }).from(D).where(where).orderBy(desc(sql`coalesce(${D.closedAt}, ${D.stageChangedAt})`)).limit(PAGE).offset((page - 1) * PAGE),
      db().select({ n: sql<number>`count(*)::int` }).from(D).where(where),
    ]);
    const rows = (await dealRows(ids.map((r) => r.id))).sort((a, b) => ids.findIndex((x) => x.id === a.d.id) - ids.findIndex((x) => x.id === b.d.id));
    const q = (extra: string) => `?p=${pipe.key}&view=list${stageFilter ? `&s=${sp.s}` : ""}${extra}`;
    return (
      <div>
        {header}
        {newDeal}
        {tabs}
        {views}
        <nav className="mb-3 flex flex-wrap gap-1.5" aria-label={t("orders.bitrix.deals.stages")}>
          <Link href={`?p=${pipe.key}&view=list`} className={!stageFilter ? "btn-ghost min-h-[36px] !border-ink px-3 text-sm" : "btn-ghost min-h-[36px] px-3 text-sm"}>{t("orders.bitrix.deals.allStages")} <span className="num">{byStage.reduce((a, r) => a + r.n, 0)}</span></Link>
          {pipe.stages.map((s) => {
            const a = agg((r) => r.stage === `${pipe.key}:${s.key}`);
            return <Link key={s.key} href={`?p=${pipe.key}&view=list&s=${s.key}`} className={stageFilter === `${pipe.key}:${s.key}` ? "btn-ghost min-h-[36px] !border-ink px-3 text-sm" : "btn-ghost min-h-[36px] px-3 text-sm"}>{s.label} <span className="num">{a.n}</span>{totals && a.sum > 0 && <> · <Money value={a.sum} /></>}</Link>;
          })}
        </nav>
        {rows.length === 0 ? <p className="text-sm text-muted">{t("clients.deals.pokaNet")}</p> : (
          <ul className="card divide-y divide-line">
            {rows.map(({ d, name }) => (
              <li key={d.id}><Link href={`/crm/deals/${d.id}`} className="flex items-baseline gap-3 px-4 py-2.5 text-sm hover:text-primary">
                <span className="min-w-0 flex-1"><span className="block truncate font-medium">{d.title}</span><span className="block truncate text-xs text-muted">{name || t("orders.bitrix.noName")} · {d.status === "won" && !ext ? t("clients.common.vyigrana") : <>{stageLabel(d.stage)}{d.status === "won" ? ` · ${t("clients.common.vyigrana")}` : d.status === "lost" ? ` · ${t("clients.common.proigrana")}` : ""}</>}</span></span>
                <span className="shrink-0 text-xs text-muted">{dm(d.closedAt ?? d.stageChangedAt)}</span>
                {totals && <span className="num w-24 shrink-0 text-right"><Money value={Number(d.value)} /></span>}
              </Link></li>
            ))}
          </ul>
        )}
        {total > PAGE && (
          <div className="mt-3 flex items-center gap-2 text-sm">
            {page > 1 && <Link className="btn-ghost min-h-[40px]" href={q(`&page=${page - 1}`)}>{t("orders.bitrix.deals.prev")}</Link>}
            <span className="text-muted">{t("orders.bitrix.deals.pageOf", { page, pages: Math.ceil(total / PAGE) })}</span>
            {page * PAGE < total && <Link className="btn-ghost min-h-[40px]" href={q(`&page=${page + 1}`)}>{t("orders.bitrix.deals.next")}</Link>}
          </div>
        )}
      </div>
    );
  }

  const [open, closed] = await Promise.all([topPerStage(pipe, true, PER_STAGE), topPerStage(pipe, false, ext ? 30 : 50)]);
  const won = closed.filter((r) => r.d.status === "won");
  const lost = closed.filter((r) => r.d.status === "lost");
  const byClosedDesc = (a: Row, b: Row) => (b.d.closedAt ?? b.d.stageChangedAt).getTime() - (a.d.closedAt ?? a.d.stageChangedAt).getTime();
  const byClosed = (a: Row, b: Row) => (b.d.closedAt ?? b.d.stageChangedAt).getTime() - (a.d.closedAt ?? a.d.stageChangedAt).getTime();
  const now = Date.now();
  const cards: BoardCard[] = open.sort((a, b) => b.d.stageChangedAt.getTime() - a.d.stageChangedAt.getTime()).map(({ d, name }) => {
    const st = pipe.stages.find((s) => `${pipe.key}:${s.key}` === d.stage);
    const days = Math.floor((now - d.stageChangedAt.getTime()) / 86_400_000);
    return { id: d.id, title: d.title, sub: name, value: Number(d.value), days, late: !!st?.slaDays && days > st.slaDays * 1.5, stage: d.stage, href: `/crm/deals/${d.id}`, biz: d.business };
  });
  const columns = pipe.stages.filter((s) => s.semantics === "process").map((s) => {
    const a = agg((r) => r.status === "open" && r.stage === `${pipe.key}:${s.key}`);
    return { key: `${pipe.key}:${s.key}`, label: s.label, count: a.n, sum: totals ? a.sum : 0, color: s.color ?? null };
  });
  // Сделки, открытые на этапе исхода (так бывает в Bitrix), показываются в колонке этого этапа.
  for (const s of pipe.stages.filter((x) => x.semantics !== "process")) {
    const a = agg((r) => r.status === "open" && r.stage === `${pipe.key}:${s.key}`);
    if (a.n) columns.push({ key: `${pipe.key}:${s.key}`, label: s.label, count: a.n, sum: totals ? a.sum : 0, color: s.color ?? null });
  }
  // Закрытые: у перенесённой воронки — по этапам исхода с названиями из Bitrix, у своей — «Выиграно» / «Проиграно».
  const closedGroups: { key: string; label: string; list: Row[]; n: number; sum: number; tone: string; href: string }[] = ext
    ? [...new Set(byStage.filter((r) => r.status !== "open").map((r) => `${r.stage}|${r.status}`))].map((k) => {
      const [stage, status] = k.split("|");
      const a = agg((r) => r.stage === stage && r.status === status);
      return { key: k, label: stageLabel(stage), list: closed.filter((r) => r.d.stage === stage && r.d.status === status), n: a.n, sum: a.sum, tone: status === "won" ? "text-ok-text" : "text-bad-text", href: `?p=${pipe.key}&view=list&s=${stage.split(":")[1] ?? ""}` };
    }).sort((a, b) => (a.tone === b.tone ? b.n - a.n : a.tone === "text-ok-text" ? -1 : 1))
    : [{ key: "won", label: t("clients.deals.vyigrano2"), list: won.sort(byClosedDesc).slice(0, 50), n: wonAgg.n, sum: wonAgg.sum, tone: "text-ok-text", href: `?p=${pipe.key}&view=list` },
      { key: "lost", label: t("clients.deals.proigrano"), list: lost.sort(byClosedDesc).slice(0, 50), n: lostAgg.n, sum: lostAgg.sum, tone: "text-bad-text", href: `?p=${pipe.key}&view=list` }];
  return (
    <div>
      {header}
      {newDeal}
      {tabs}
      {views}
      {cards.length === 0 && <p className="mb-3 text-sm text-muted">{t("clients.deals.vEtoyVoronkePoka")}</p>}
      <Board columns={columns} cards={cards} moveBase="/api/deals/" />
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        {closedGroups.map(({ key, label, list, n, sum, tone, href }) => (
          <details key={key} className="card px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold">{label} <span className={`num ${tone}`}>{n}</span>{totals && n > 0 && <> · <Money value={sum} /></>}</summary>
            {list.length === 0 ? <p className="mt-2 text-sm text-muted">{t("clients.deals.pokaNet")}</p> : (
              <ul className="mt-2 divide-y divide-line">
                {[...list].sort(byClosed).map(({ d, name }) => (
                  <li key={d.id}><Link href={`/crm/deals/${d.id}`} className="flex items-baseline gap-2 py-2 text-sm hover:text-primary">
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{d.title}</span><span className="block truncate text-xs text-muted">{name}{d.lostReason && !ext ? ` · ${d.lostReason}` : ""}</span></span>
                    <span className="num shrink-0"><Money value={Number(d.value)} /></span>
                  </Link></li>
                ))}
              </ul>
            )}
            {n > list.length && <Link href={href} className="mt-2 block text-sm font-semibold text-primary">{t("orders.bitrix.deals.allInList", { n })}</Link>}
          </details>
        ))}
      </div>
    </div>
  );
}
