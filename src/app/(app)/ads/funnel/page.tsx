import Link from "next/link";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { can } from "@/lib/auth/can";
import { marketingScope } from "@/lib/marketing/scope";
import { dayShift } from "@/lib/marketing/period";
import { ymd } from "@/lib/time";
import { fmtMoney } from "@/lib/money";
import { loadFunnel, type Funnel } from "@/lib/tracking/funnel";
import { loadRecon, RECON_INFO } from "@/lib/tracking/recon";
import { trackingHealthV2 } from "@/lib/tracking/health";
import { GAP_REASONS, LEVEL_TEXT, type ThreeNumbers } from "@/lib/tracking/three-numbers";
import { HOW_FOUND_CHIPS } from "@/lib/marketing/attribution-normalize";
import { getSetting } from "@/lib/settings";
import { MarketingHeader } from "@/components/marketing/header";
import { EmptyState } from "@/components/ui/empty-state";
import { CallForm, MarkLead } from "@/components/marketing/funnel-forms";

export const dynamic = "force-dynamic";

const PERIODS = [7, 14, 30, 90] as const;
const pct = (x: number | null) => (x == null ? "—" : `${Math.round(x * 100)} %`);
const money = (c: number | null) => (c == null ? "—" : fmtMoney(c));
const LEVEL_CLASS: Record<string, string> = { green: "text-ok-text", yellow: "text-warn-text", red: "text-bad-text", unknown: "text-muted" };
const KIND_LABEL: Record<string, string> = { form: "Форма сайта", book: "Запрос /book", wa: "WhatsApp", ig_dm: "Instagram", tg: "Telegram", call: "Звонок", altegio: "Запись Altegio", meta_lead: "Lead Ads", manual: "Вручную" };

function Three({ title, t }: { title: string; t: ThreeNumbers }) {
  return (
    <div className="card p-4" aria-label={title}>
      <h3 className="text-sm font-semibold">{title}</h3>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-center">
        <div><dt className="text-xs text-muted">Платформа говорит</dt><dd className="num text-lg text-muted">{t.platform ?? "—"}</dd></div>
        <div><dt className="text-xs text-muted">CRM подтверждает</dt><dd className="num text-2xl font-bold">{t.crm}</dd></div>
        <div><dt className="text-xs text-muted">Не привязано</dt><dd className={`num text-lg font-semibold ${LEVEL_CLASS[t.level]}`}>{t.unattributed} · {pct(t.share)}</dd></div>
      </dl>
      <p className="mt-2 text-xs text-muted">Цифры платформы — её модель (окна, просмотры), не складываются с CRM. Доля без привязки: {LEVEL_TEXT[t.level]}.</p>
    </div>
  );
}

function FunnelBlock({ f, canMark, showChip }: { f: Funnel; canMark: boolean; showChip: boolean }) {
  const chips = HOW_FOUND_CHIPS[f.business].filter((c) => c.key !== "dont_remember").map((c) => ({ key: c.key, label: c.label }));
  return (
    <section className="mb-8 space-y-4" aria-label={`Воронка ${f.business === "polar" ? "Polar" : "HomeStory"}`} data-biz={f.business}>
      {showChip && <h2 className="text-lg font-bold">{f.business === "polar" ? "Polar" : "HomeStory"}</h2>}
      <div className="card overflow-hidden">
        <ol className="divide-y divide-line">
          {f.steps.map((s) => (
            <li key={s.key} className="flex flex-wrap items-baseline justify-between gap-2 p-4">
              <span className="font-semibold">{s.label}</span>
              <span className="num text-2xl font-bold">{s.count}</span>
              <span className="w-full text-sm text-muted sm:w-auto">с привязкой к рекламе {s.attributed} · без привязки {s.unattributed}</span>
              <span className="text-sm">Цена шага: <b className="num">{money(s.priceCents)}</b></span>
            </li>
          ))}
        </ol>
        <p className="border-t border-line p-3 text-xs text-muted">Расход за период: Meta {fmtMoney(f.spend.meta)}, Google {fmtMoney(f.spend.google)}. Цена шага — сколько реклама стоила на одну заявку, дошедшую до этого шага. Выручка считается только по оплатам.</p>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        <Three title="Meta" t={f.three.meta} /><Three title="Google" t={f.three.google} /><Three title="Вся реклама" t={f.three.all} />
      </div>
      <div className="card overflow-x-auto">
        <table className="w-full min-w-[34rem] text-sm">
          <caption className="p-3 text-left font-semibold">По источникам</caption>
          <thead className="text-xs text-muted"><tr><th className="p-2 text-left">Источник</th><th className="p-2 text-right">Заявки</th><th className="p-2 text-right">{f.business === "polar" ? "Записи" : "Замеры"}</th><th className="p-2 text-right">Оплаты</th><th className="p-2 text-right">Расход</th><th className="p-2 text-right">Цена заявки</th><th className="p-2 text-right">Цена оплаты</th></tr></thead>
          <tbody className="divide-y divide-line">
            {f.byPlatform.map((r) => (
              <tr key={r.platform}><td className="p-2">{r.label}</td><td className="num p-2 text-right">{r.leads}</td><td className="num p-2 text-right">{r.step2}</td><td className="num p-2 text-right">{r.paid}</td><td className="num p-2 text-right">{money(r.spendCents)}</td><td className="num p-2 text-right">{money(r.cplCents)}</td><td className="num p-2 text-right">{money(r.costPerPaidCents)}</td></tr>
            ))}
          </tbody>
        </table>
        <p className="p-3 text-xs text-muted">По ответу клиента: {f.selfReported}. Спам (не входит в цену заявки): {f.spam}. Конверсии без согласия на передачу: {f.consent.deliveries ? `${f.consent.skipped} из ${f.consent.deliveries} (${pct(f.consent.share)})` : "отправка ещё не подключена"} — это не ошибка.</p>
      </div>
      <div className="card p-4">
        <h3 className="font-semibold">Без привязки: разметить ({f.unattributed.length})</h3>
        {f.unattributed.length === 0 ? <p className="mt-1 text-sm text-muted">Все заявки периода с источником.</p> : (
          <ul className="mt-2 divide-y divide-line">
            {f.unattributed.map((l) => (
              <li key={l.id} className="space-y-2 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm"><Link className="font-semibold underline" href={`/crm/contacts/${l.contactId}`}>{l.contactName}</Link><span className="text-muted">{KIND_LABEL[l.leadKind] ?? l.leadKind} · {new Date(l.leadAt).toLocaleDateString("ru-RU")}</span></div>
                {canMark && <MarkLead leadId={l.id} chips={chips} />}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** «Сквозная воронка» (M6, G.6): цена каждого шага, «Без привязки», три числа, расхождения, сверка, звонки. Флаг `ads.attribution`, права `ads.read`. */
export default async function AdsFunnelPage({ searchParams }: { searchParams: Promise<{ biz?: string; d?: string }> }) {
  const s = await getSession();
  if (!s) redirect("/login");
  if (s.features?.["ads.attribution"] !== true || !can(s, "ads.read")) redirect("/marketing");
  const sp = await searchParams;
  const ms = await marketingScope(s, sp.biz);
  const days = (PERIODS as readonly number[]).includes(Number(sp.d)) ? Number(sp.d) : 30;
  const today = ymd(new Date()), to = dayShift(today, -1), from = dayShift(today, -days);
  const businesses = ms.biz.filter((b) => can(s, "ads.read", { business: b }));
  const funnels = await Promise.all(businesses.map((b) => loadFunnel(b, from, to)));
  const owner = s.role === "owner";
  const recon = (await Promise.all(businesses.map((b) => loadRecon(b, dayShift(today, -7), to)))).flat();
  const r6 = owner ? (await loadRecon(null, dayShift(today, -7), to, true)).filter((r) => r.check === "R6") : [];
  const health = await Promise.all(businesses.map((b) => trackingHealthV2(b, from, to)));
  const numbers = (await getSetting("tracking")).callNumbers;
  return (
    <>
      <MarketingHeader ms={ms} title="Сквозная воронка" sub="От заявки до оплаты по CRM: цена каждого шага, три числа и заявки без источника" />
      <nav className="mb-4 flex flex-wrap gap-1" aria-label="Период">
        {PERIODS.map((p) => <Link key={p} href={`?biz=${ms.scope}&d=${p}`} aria-current={p === days ? "page" : undefined} className={p === days ? "btn-primary min-h-11" : "btn-ghost min-h-11"}>{p} дней</Link>)}
      </nav>
      {!businesses.length && <EmptyState type="first" title="Нет доступных бизнесов" text="Воронку видят владелец и менеджер своего бизнеса." />}
      {businesses.length > 0 && funnels.every((f) => f.steps[0].count === 0) && (
        <EmptyState type="first" title="Пока нет заявок с известным источником" text="Подключите форму сайта и сообщения Meta, и здесь появится путь клиента." action={<a href="/marketing/connections" className="btn-primary">Подключить</a>} />
      )}
      {funnels.map((f) => <FunnelBlock key={f.business} f={f} canMark={can(s, "tracking.mark", { business: f.business })} showChip={funnels.length > 1} />)}
      <section className="card mb-6 p-4" aria-label="Качество трекинга">
        <h2 className="font-semibold">Качество трекинга</h2>
        <ul className="mt-2 space-y-1 text-sm">
          {health.map((h) => <li key={h.business}><b>{h.business === "polar" ? "Polar" : "HomeStory"}:</b> заявок с касанием {h.withTouch} из {h.leads}; без источника {pct(h.unattributedShare)}; касаний без согласия {pct(h.consentDeniedShare)}; отклонённых отправок {h.rejectedDeliveries}, неизвестных {h.unknownDeliveries}.</li>)}
        </ul>
      </section>
      <section className="card mb-6 p-4" aria-label="Расхождения">
        <h2 className="font-semibold">Почему платформа и CRM расходятся</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted">{GAP_REASONS.map((r) => <li key={r}>{r}</li>)}</ol>
      </section>
      <section className="card mb-6 p-4" aria-label="Сверка расхода">
        <h2 className="font-semibold">Сверка расхода (7 дней)</h2>
        {recon.length + r6.length === 0 ? <p className="mt-1 text-sm text-muted">Сверка появится после ночного синка кабинетов.</p> : (
          <ul className="mt-2 divide-y divide-line text-sm">{[...recon, ...r6].map((r) => <li key={`${r.date}${r.check}${r.accountId}`} className="flex flex-wrap justify-between gap-2 py-1.5"><span>{r.date} · {r.check} · {r.platform}</span><span className={LEVEL_CLASS[r.status === "ok" ? "green" : r.status === "warn" ? "yellow" : "red"]}>{r.status === "ok" ? "сходится" : `${r.diffPct ?? ""} % ${r.note}`}</span></li>)}</ul>
        )}
        <ul className="mt-2 space-y-1 text-xs text-muted">{RECON_INFO.map((i) => <li key={i.check}>{i.check}: {i.text}</li>)}</ul>
      </section>
      {businesses.filter((b) => can(s, "tracking.mark", { business: b })).map((b) => (
        <section key={b} className="card mb-6 p-4" aria-label={`Звонок ${b}`}>
          <h2 className="font-semibold">Записать звонок{businesses.length > 1 ? `: ${b === "polar" ? "Polar" : "HomeStory"}` : ""}</h2>
          <p className="mb-3 text-sm text-muted">Звонки не записываются. Номер хранится только в карточке клиента.</p>
          <CallForm business={b} chips={HOW_FOUND_CHIPS[b].map((c) => ({ key: c.key, label: c.label }))} numbers={numbers.filter((n) => n.business === b)} />
        </section>
      ))}
    </>
  );
}
