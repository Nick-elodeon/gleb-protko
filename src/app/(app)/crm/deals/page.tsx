import Link from "next/link";
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { PIPELINES } from "@/lib/crm/constants";
import { PageHeader, Tabs, Money } from "@/components/ui";
import { Board, type BoardCard } from "@/components/crm/board";

export const dynamic = "force-dynamic";

export default async function Deals({ searchParams }: { searchParams: Promise<{ p?: string; new?: string }> }) {
  const sp = await searchParams;
  const biz = scopeBiz(await getScope());
  const pipes = PIPELINES.filter((p) => biz.includes(p.business));
  const pipe = pipes.find((p) => p.key === sp.p) ?? pipes[0];
  const rows = await db().select({ d: schema.deals, name: schema.contacts.name }).from(schema.deals)
    .innerJoin(schema.contacts, eq(schema.contacts.id, schema.deals.contactId))
    .where(and(eq(schema.deals.business, pipe.business), inArray(schema.deals.status, ["open", "won", "lost"])));
  const inPipe = rows.filter((r) => r.d.stage.startsWith(`${pipe.key}:`));
  const open = inPipe.filter((r) => r.d.status === "open");
  const won = inPipe.filter((r) => r.d.status === "won");
  const now = Date.now();
  const cards: BoardCard[] = open.map(({ d, name }) => {
    const st = pipe.stages.find((s) => `${pipe.key}:${s.key}` === d.stage);
    const days = Math.floor((now - d.stageChangedAt.getTime()) / 86_400_000);
    return { id: d.id, title: d.title, sub: name, value: Number(d.value), days, late: !!st?.slaDays && days > st.slaDays * 1.5, stage: d.stage, href: `/crm/deals/${d.id}`, biz: d.business };
  });
  const total = cards.reduce((s, c) => s + c.value, 0);
  return (
    <div>
      <PageHeader title="Сделки" sub={<>В работе {cards.length} на <Money value={total} />, выиграно {won.length}</>}
        actions={<Link href="/crm/contacts?new=1" className="btn-ghost">Новый контакт</Link>} />
      <Tabs active={`?p=${pipe.key}`} items={pipes.map((p) => ({ href: `?p=${p.key}`, label: p.label, count: rows.filter((r) => r.d.status === "open" && r.d.stage.startsWith(`${p.key}:`)).length }))} />
      {sp.new && <p className="mb-4 rounded-lg bg-stone-2 px-4 py-3 text-sm">Сделку создают из карточки клиента или диалога: так она сразу привязана к человеку. <Link href="/crm/contacts" className="font-semibold text-primary">Открыть контакты</Link></p>}
      <Board columns={pipe.stages.map((s) => ({ key: `${pipe.key}:${s.key}`, label: s.label }))} cards={cards} moveBase="/api/deals/" />
    </div>
  );
}
