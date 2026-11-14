import Link from "next/link";
import clsx from "clsx";
import { and, desc, ilike, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { CHANNEL_LABEL } from "@/lib/crm/constants";
import { ago } from "@/lib/time";
import { PageHeader, Avatar, BizDot, Pill, Money, Icon } from "@/components/ui";
import { NewContactForm } from "@/components/crm/forms";

export const dynamic = "force-dynamic";

export default async function Contacts({ searchParams }: { searchParams: Promise<{ q?: string; new?: string; tag?: string }> }) {
  const sp = await searchParams;
  const scope = await getScope();
  const biz = scopeBiz(scope);
  const c = schema.contacts;
  const conds = [sql`${c.businesses} ?| string_to_array(${biz.join(",")}, ',')`];
  if (sp.q) { const t = `%${sp.q}%`; conds.push(or(ilike(c.name, t), ilike(c.phone, t), ilike(c.email, t), ilike(c.igUsername, t))!); }
  if (sp.tag) conds.push(sql`${c.tags} ? ${sp.tag}`);
  const [rows, [{ total }]] = await Promise.all([
    db().select().from(c).where(and(...conds)).orderBy(desc(c.lastActivityAt)).limit(200),
    db().select({ total: sql<number>`count(*)::int` }).from(c).where(and(...conds)),
  ]);
  return (
    <div className="mx-auto max-w-[1200px]">
      <PageHeader title="Контакты" sub={`${total} в ${scope === "all" ? "обоих направлениях" : scope === "polar" ? "Polar" : "HomeStory"}`}
        actions={<Link href="?new=1" className="btn-primary"><Icon name="plus" className="h-4 w-4" />Контакт</Link>} />
      {sp.new && <NewContactForm defaultBiz={scope === "all" ? null : scope} />}
      <form className="mb-4 flex gap-2">
        <input name="q" defaultValue={sp.q} className="input max-w-sm" placeholder="Имя, телефон, почта или @instagram" />
        <button className="btn-ghost">Найти</button>
        {(sp.q || sp.tag) && <Link href="/crm/contacts" className="btn-quiet">Сбросить</Link>}
      </form>
      {rows.length === 0 ? (
        <div className="card px-6 py-10 text-center text-sm text-muted">Контактов не нашлось. Они появляются сами из Инбокса, лид-форм Meta и Altegio.</div>
      ) : (
        <div className="card overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead><tr className="border-b border-line text-left text-[13px] text-muted">
              <th className="px-4 py-2.5 font-medium">Клиент</th><th className="px-4 py-2.5 font-medium">Контакты</th><th className="px-4 py-2.5 font-medium">Источник</th>
              <th className="px-4 py-2.5 font-medium">Теги</th><th className="px-4 py-2.5 text-right font-medium">Визиты / сумма</th><th className="px-4 py-2.5 text-right font-medium">Активность</th>
            </tr></thead>
            <tbody className="divide-y divide-line">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-stone/60">
                  <td className="px-4 py-2.5"><Link href={`/crm/contacts/${r.id}`} className="flex items-center gap-2.5 font-medium hover:text-primary">
                    <Avatar name={r.name} size={30} /><span className="truncate">{r.name}</span>{r.businesses.map((b) => <BizDot key={b} biz={b} />)}
                  </Link></td>
                  <td className="px-4 py-2.5 text-muted"><span className="num">{r.phone ?? r.email ?? (r.igUsername ? `@${r.igUsername}` : "—")}</span></td>
                  <td className="px-4 py-2.5 text-muted">{r.source ? CHANNEL_LABEL[r.source] : "—"}</td>
                  <td className="px-4 py-2.5"><div className="flex flex-wrap gap-1">{r.tags.slice(0, 3).map((t) => <Link key={t} href={`?tag=${encodeURIComponent(t)}`}><Pill>{t}</Pill></Link>)}</div></td>
                  <td className={clsx("px-4 py-2.5 text-right")}>{r.visits > 0 && <span className="num mr-2 text-muted">{r.visits} виз.</span>}{Number(r.ltv) > 0 && <Money value={r.ltv} className="font-semibold" />}</td>
                  <td className="num px-4 py-2.5 text-right text-muted">{ago(r.lastActivityAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
