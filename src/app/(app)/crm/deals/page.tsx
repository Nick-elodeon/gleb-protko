import Link from "next/link";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { seesTotals } from "@/lib/auth/can";
import { PIPELINES } from "@/lib/crm/constants";
import { PageHeader, Tabs, Money } from "@/components/ui";
import { Board, type BoardCard } from "@/components/crm/board";
import { NewDeal } from "@/components/crm/deal-actions";
import { t } from "@/i18n";

export const dynamic = "force-dynamic";

export default async function Deals({ searchParams }: { searchParams: Promise<{ p?: string; new?: string }> }) {
  const sp = await searchParams;
  const biz = scopeBiz(await getScope());
  const totals = seesTotals(await getSession());
  const pipes = PIPELINES.filter((p) => biz.includes(p.business));
  const pipe = pipes.find((p) => p.key === sp.p) ?? pipes[0];
  const rows = await db().select({ d: schema.deals, name: schema.contacts.name }).from(schema.deals)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.deals.contactId))
    .where(and(eq(schema.deals.business, pipe.business), inArray(schema.deals.status, ["open", "won", "lost"])));
  const inPipe = rows.filter((r) => r.d.stage.startsWith(`${pipe.key}:`));
  const open = inPipe.filter((r) => r.d.status === "open");
  const won = inPipe.filter((r) => r.d.status === "won");
  const lost = inPipe.filter((r) => r.d.status === "lost");
  const byClosed = (a: (typeof inPipe)[number], b: (typeof inPipe)[number]) => (b.d.closedAt ?? b.d.stageChangedAt).getTime() - (a.d.closedAt ?? a.d.stageChangedAt).getTime();
  const now = Date.now();
  const cards: BoardCard[] = open.map(({ d, name }) => {
    const st = pipe.stages.find((s) => `${pipe.key}:${s.key}` === d.stage);
    const days = Math.floor((now - d.stageChangedAt.getTime()) / 86_400_000);
    return { id: d.id, title: d.title, sub: name, value: Number(d.value), days, late: !!st?.slaDays && days > st.slaDays * 1.5, stage: d.stage, href: `/crm/deals/${d.id}`, biz: d.business };
  });
  const total = cards.reduce((s, c) => s + c.value, 0);
  return (
    <div>
      <PageHeader title={t("clients.common.sdelki")} sub={totals ? <>{t("clients.deals.vRaboteNa", { length: cards.length })}<Money value={total} />{t("clients.deals.vyigrano", { length: won.length })}</> : <>{t("clients.deals.vRaboteVyigrano", { length: cards.length, length2: won.length })}</>}
        actions={<Link href="/crm/contacts?new=1" className="btn-ghost min-h-[44px]">{t("clients.common.novyyKontakt")}</Link>} />
      <NewDeal businesses={biz} pipeline={pipe.key} open={!!sp.new} />
      <Tabs active={`?p=${pipe.key}`} items={pipes.map((p) => ({ href: `?p=${p.key}`, label: p.label, count: rows.filter((r) => r.d.status === "open" && r.d.stage.startsWith(`${p.key}:`)).length }))} />
      {cards.length === 0 && <p className="mb-3 text-sm text-muted">{t("clients.deals.vEtoyVoronkePoka")}</p>}
      <Board columns={pipe.stages.map((s) => ({ key: `${pipe.key}:${s.key}`, label: s.label }))} cards={cards} moveBase="/api/deals/" />
      <div className="mt-2 grid gap-3 md:grid-cols-2">
        {([[t("clients.deals.vyigrano2"), won, "text-ok-text"], [t("clients.deals.proigrano"), lost, "text-bad-text"]] as const).map(([label, list, tone]) => (
          <details key={label} className="card px-4 py-3">
            <summary className="cursor-pointer text-sm font-semibold">{label} <span className={`num ${tone}`}>{list.length}</span>{totals && list.length > 0 && <> · <Money value={list.reduce((s, r) => s + Number(r.d.value), 0)} /></>}</summary>
            {list.length === 0 ? <p className="mt-2 text-sm text-muted">{t("clients.deals.pokaNet")}</p> : (
              <ul className="mt-2 divide-y divide-line">
                {[...list].sort(byClosed).slice(0, 50).map(({ d, name }) => (
                  <li key={d.id}><Link href={`/crm/deals/${d.id}`} className="flex items-baseline gap-2 py-2 text-sm hover:text-primary">
                    <span className="min-w-0 flex-1"><span className="block truncate font-medium">{d.title}</span><span className="block truncate text-xs text-muted">{name}{d.lostReason ? ` · ${d.lostReason}` : ""}</span></span>
                    <span className="num shrink-0"><Money value={Number(d.value)} /></span>
                  </Link></li>
                ))}
              </ul>
            )}
          </details>
        ))}
      </div>
    </div>
  );
}
