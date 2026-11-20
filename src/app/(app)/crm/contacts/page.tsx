import Link from "next/link";
import { and, asc, desc, eq, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { getScope, scopeBiz } from "@/lib/scope";
import { getSession } from "@/lib/auth";
import { seesTotals } from "@/lib/auth/can";
import { CHANNEL_LABEL } from "@/lib/crm/constants";
import { foldLike, digitsOnly } from "@/lib/crm/search";
import { ago } from "@/lib/time";
import { PageHeader, Avatar, BizDot, Pill, Money, Icon } from "@/components/ui";
import { ContactLink } from "@/components/ui/contact-link";
import { NewContactForm } from "@/components/crm/forms";
import { t as tl } from "@/i18n";

export const dynamic = "force-dynamic";
const PAGE = 50;
const SORTS = { get activity() { return tl("clients.contacts.poAktivnosti"); }, get name() { return tl("clients.contacts.poImeni"); }, get ltv() { return tl("clients.contacts.poSummeOplat"); }, get created() { return tl("clients.contacts.novyeSnachala"); } } as const;
const SOURCE_KEYS = ["phone", "whatsapp", "instagram", "telegram", "email", "web", "meta_lead", "altegio"] as const;

type SP = { q?: string; new?: string; tag?: string; src?: string; sort?: string; page?: string };

export default async function Contacts({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const scope = await getScope();
  const biz = scopeBiz(scope);
  const totals = seesTotals(await getSession());
  const c = schema.contacts;
  const q = sp.q?.trim() ?? "";
  const sort = (sp.sort && sp.sort in SORTS && (totals || sp.sort !== "ltv") ? sp.sort : "activity") as keyof typeof SORTS;
  const page = Math.max(1, Number(sp.page) || 1);
  const conds = [sql`${c.businesses} ?| string_to_array(${biz.join(",")}, ',')`];
  if (q) {
    const digits = /^[\d\s+()-]+$/.test(q) ? digitsOnly(q) : "";
    // diacritics-insensitive; «%» and «_» are plain characters
    conds.push(or(foldLike(c.name, q), foldLike(c.email, q), foldLike(c.igUsername, q), foldLike(c.phone, q),
      digits.length >= 3 ? sql`regexp_replace(coalesce(${c.phone}, ''), '\D', '', 'g') like ${`%${digits}%`}` : undefined)!);
  }
  if (sp.tag) conds.push(sql`${c.tags} ? ${sp.tag}`);
  const src = SOURCE_KEYS.find((k) => k === sp.src);
  if (src) conds.push(eq(c.source, src));
  const order = sort === "name" ? asc(c.name) : sort === "ltv" ? desc(c.ltv) : sort === "created" ? desc(c.createdAt) : desc(c.lastActivityAt);
  const [rows, [{ total }]] = await Promise.all([
    db().select().from(c).where(and(...conds)).orderBy(order, asc(c.id)).limit(PAGE).offset((page - 1) * PAGE),
    db().select({ total: sql<number>`count(*)::int` }).from(c).where(and(...conds)),
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE));
  const href = (over: Partial<SP>) => {
    const p = new URLSearchParams();
    const m: SP = { q: sp.q, tag: sp.tag, src: sp.src, sort: sp.sort, ...over };
    for (const [k, v] of Object.entries(m)) if (v) p.set(k, String(v));
    return `/crm/contacts${p.size ? `?${p}` : ""}`;
  };
  const filtered = Boolean(q || sp.tag || src);
  return (
    <div className="page-wide">
      <PageHeader title={tl("clients.common.klienty")} sub={tl("clients.contacts.v", { total, scope: scope === "all" ? tl("clients.contacts.oboihBiznesah") : scope === "polar" ? "Polar" : "HomeStory" })}
        actions={<Link href="?new=1" className="btn-primary min-h-[44px]"><Icon name="plus" className="h-4 w-4" />{tl("common.common.klient")}</Link>} />
      {sp.new && <NewContactForm defaultBiz={scope === "all" ? null : scope} />}
      <form className="mb-4 flex flex-wrap gap-2" role="search">
        <input name="q" defaultValue={sp.q} aria-label={tl("clients.contacts.poiskPoKontaktam")} className="input min-w-0 flex-1 basis-56 sm:max-w-sm" placeholder={tl("clients.common.imyaTelefonPochtaIli")} />
        <select name="sort" defaultValue={sort} aria-label={tl("clients.contacts.sortirovka")} className="input w-auto">{Object.entries(SORTS).filter(([k]) => totals || k !== "ltv").map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        <select name="src" defaultValue={src ?? ""} aria-label={tl("clients.contacts.otkudaPrishel")} className="input w-auto"><option value="">{tl("clients.contacts.lyuboyIstochnik")}</option>{SOURCE_KEYS.map((k) => <option key={k} value={k}>{CHANNEL_LABEL[k]}</option>)}</select>
        {sp.tag && <input type="hidden" name="tag" value={sp.tag} />}
        <button className="btn-ghost min-h-[44px]">{tl("clients.contacts.nayti")}</button>
        {filtered && <Link href="/crm/contacts" className="btn-quiet min-h-[44px]">{tl("clients.contacts.sbrosit")}</Link>}
      </form>
      {sp.tag && <p className="mb-3 text-sm text-muted">{tl("clients.contacts.teg")}<Pill>{sp.tag}</Pill></p>}
      {rows.length === 0 ? (
        <div className="card px-6 py-10 text-center text-sm text-muted">
          {filtered ? tl("clients.contacts.poEtomuZaprosuNikogo") : <>{tl("clients.contacts.klientovPokaNetDobavte")}<Link href="/inbox/new" className="font-semibold text-primary">{tl("clients.contacts.zapishiteObraschenie")}</Link>{tl("clients.contacts.klientovIzFaylaMozhno")}<Link href="/settings/data" className="font-semibold text-primary">{tl("clients.contacts.nastroykiDannye")}</Link>.</>}
        </div>
      ) : (
        <>
          <ul className="card divide-y divide-line md:hidden">
            {rows.map((r) => (
              <li key={r.id}>
                <Link href={`/crm/contacts/${r.id}`} className="flex min-h-[64px] items-center gap-3 px-4 py-3 hover:bg-stone/60">
                  <Avatar name={r.name} size={40} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-sm font-semibold"><span className="truncate">{r.name || tl("clients.common.bezImeni")}</span>{r.businesses.map((b) => <BizDot key={b} biz={b} />)}</span>
                    <span className="num block truncate text-xs text-muted">{r.phone ?? r.email ?? (r.igUsername ? `@${r.igUsername}` : tl("clients.contacts.netKontaktov"))}</span>
                  </span>
                  <span className="shrink-0 text-right text-xs text-muted">{totals && Number(r.ltv) > 0 && <Money value={r.ltv} className="block font-semibold text-ink" />}{ago(r.lastActivityAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="card hidden overflow-x-auto md:block">
            <table className="w-full min-w-[760px] text-sm">
              <thead><tr className="border-b border-line text-left text-small text-muted">
                <th className="px-4 py-2.5 font-medium">{tl("common.common.klient")}</th><th className="px-4 py-2.5 font-medium">{tl("clients.contacts.kontakty")}</th><th className="px-4 py-2.5 font-medium">{tl("clients.common.istochnik")}</th>
                <th className="px-4 py-2.5 font-medium">{tl("clients.contacts.tegi")}</th><th className="px-4 py-2.5 text-right font-medium">{totals ? tl("clients.contacts.vizitySumma") : tl("clients.contacts.vizity")}</th><th className="px-4 py-2.5 text-right font-medium">{tl("common.common.aktivnost")}</th>
              </tr></thead>
              <tbody className="divide-y divide-line">
                {rows.map((r) => (
                  <tr key={r.id} className="hover:bg-stone/60">
                    <td className="px-4 py-2.5"><Link href={`/crm/contacts/${r.id}`} className="flex items-center gap-2.5 font-medium hover:text-primary">
                      <Avatar name={r.name} size={30} /><span className="truncate">{r.name || tl("clients.common.bezImeni")}</span>{r.businesses.map((b) => <BizDot key={b} biz={b} />)}
                    </Link></td>
                    <td className="px-4 py-2.5 text-muted">{r.phone ? <ContactLink kind="tel" value={r.phone} icon={false} className="min-h-0 text-muted" /> : <span className="num">{r.email ?? (r.igUsername ? `@${r.igUsername}` : "—")}</span>}</td>
                    <td className="px-4 py-2.5 text-muted">{r.source ? CHANNEL_LABEL[r.source] : "—"}</td>
                    <td className="px-4 py-2.5"><div className="flex flex-wrap gap-1">{r.tags.slice(0, 3).map((t) => <Link key={t} href={href({ tag: t, page: undefined })}><Pill>{t}</Pill></Link>)}</div></td>
                    <td className="px-4 py-2.5 text-right">{r.visits > 0 && <span className="num mr-2 text-muted">{tl("clients.contacts.viz", { visits: r.visits })}</span>}{totals && Number(r.ltv) > 0 && <Money value={r.ltv} className="font-semibold" />}</td>
                    <td className="num px-4 py-2.5 text-right text-muted">{ago(r.lastActivityAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {pages > 1 && (
            <nav aria-label={tl("clients.contacts.stranicy")} className="mt-4 flex items-center justify-between gap-3 text-sm">
              {page > 1 ? <Link href={href({ page: String(page - 1) })} className="btn-ghost min-h-[44px]">{tl("clients.contacts.nazad")}</Link> : <span />}
              <span className="text-muted">{tl("clients.contacts.stranicaIz", { page, pages })}</span>
              {page < pages ? <Link href={href({ page: String(page + 1) })} className="btn-ghost min-h-[44px]">{tl("clients.contacts.dalshe")}</Link> : <span />}
            </nav>
          )}
        </>
      )}
    </div>
  );
}
