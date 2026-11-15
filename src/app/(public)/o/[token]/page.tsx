import clsx from "clsx";
import { openLinkPage } from "@/lib/links";
import { loadPublicOrder } from "@/lib/orders-public/status";
import { Banner, ContactBlock, Field, INPUT } from "@/lib/orders-public/ui";
import { Honeypot, LinkGoneView, PublicCard, PublicShell } from "../../_components/shell";

export const metadata = { title: "Статус заказа" };

const fmt = (iso: string) => {
  const d = new Date(iso);
  const date = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", weekday: "short", day: "numeric", month: "long" }).format(d);
  const time = new Intl.DateTimeFormat("ru-RU", { timeZone: "Europe/Riga", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  return time === "00:00" ? date : `${date}, ${time}`;
};

/** `/o/<token>` — статус заказа HomeStory: этапы, даты, фото «для клиента», вопрос. Только серверный рендер. */
export default async function OrderStatusPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { token } = await params;
  const sent = (await searchParams).sent;
  const r = await openLinkPage(token, "order", { count: !sent });
  if (!r.ok) return <LinkGoneView />;
  const v = await loadPublicOrder(r.link.refId);
  if (!v) return <LinkGoneView />;
  const tl = v.timeline;
  return (
    <PublicShell business="homestory" lang="ru">
      <div className="space-y-5">
        <div>
          <h1 className="text-[24px] font-bold leading-tight tracking-[-0.01em] sm:text-[28px]">Заказ №{v.number}</h1>
          <p className="mt-2 text-[15px] text-ink-2">{v.kindLabel}{v.firstName ? ` · ${v.firstName}` : ""}</p>
        </div>
        {sent === "question" && <Banner tone="ok"><p className="font-semibold">Вопрос отправлен</p><p className="mt-1 text-ink-2">Мы ответим вам сообщением или звонком.</p></Banner>}
        {tl.cancelled && <Banner tone="warn">Заказ отменён. Если это неожиданно, свяжитесь с нами.</Banner>}
        {tl.finished && <Banner tone="ok">Заказ выполнен. Спасибо, что выбрали нас!</Banner>}

        <PublicCard>
          <h2 className="text-[18px] font-bold">Где сейчас ваш заказ</h2>
          {!tl.cancelled && <p className="mt-1 text-[15px] text-ink-2">Сейчас: <b>{tl.currentLabel}</b></p>}
          <ol className="mt-4" aria-label="Этапы заказа">
            {tl.steps.map((s, i) => (
              <li key={s.key} className="relative flex gap-3 pb-5 last:pb-0" aria-current={s.state === "current" ? "step" : undefined}>
                {i < tl.steps.length - 1 && <span aria-hidden="true" className={clsx("absolute left-[11px] top-6 h-[calc(100%-1.5rem)] w-0.5", s.state === "done" ? "bg-home" : "bg-line")} />}
                <span aria-hidden="true" className={clsx("relative mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 text-[12px] font-bold",
                  s.state === "done" && "border-home bg-home text-white", s.state === "current" && "border-home bg-white text-home", s.state === "todo" && "border-line bg-white text-transparent")}>
                  {s.state === "done" ? "✓" : s.state === "current" ? "●" : "·"}
                </span>
                <div className="min-w-0">
                  <div className={clsx("text-[16px] leading-snug", s.state === "todo" ? "text-muted" : "font-semibold")}>{s.label}<span className="sr-only">{s.state === "done" ? " (готово)" : s.state === "current" ? " (сейчас)" : " (впереди)"}</span></div>
                  {s.when ? <div className="text-[14px] text-muted">{s.when.label}: {fmt(s.when.at)}</div> : null}
                </div>
              </li>
            ))}
          </ol>
        </PublicCard>

        {v.photos.length > 0 && (
          <PublicCard>
            <h2 className="text-[18px] font-bold">Фото по заказу</h2>
            <ul className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {v.photos.map((p) => (
                <li key={p.id}>
                  <a href={`/o/${token}/photo/${p.id}`} target="_blank" rel="noopener noreferrer" className="block overflow-hidden rounded-xl border border-line bg-stone">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/o/${token}/photo/${p.id}?thumb=1`} alt={p.label || "Фото по заказу"} loading="lazy" className="aspect-square w-full object-cover" />
                  </a>
                  {p.label && <p className="mt-1 break-words text-[13px] text-muted">{p.label}</p>}
                </li>
              ))}
            </ul>
          </PublicCard>
        )}

        {sent !== "question" && (
          <PublicCard>
            <h2 className="text-[18px] font-bold">Задать вопрос</h2>
            <form method="post" action={`/o/${token}/question`} className="relative mt-3 space-y-4">
              <Honeypot />
              <Field label="Ваш вопрос"><textarea name="text" required minLength={3} maxLength={2000} rows={4} className={INPUT} /></Field>
              <Field label="Имя" hint="(необязательно)"><input name="name" maxLength={120} autoComplete="name" className={INPUT} /></Field>
              <Field label="Телефон или почта для ответа" hint="(необязательно)"><input name="contact" maxLength={120} autoComplete="email" className={INPUT} /></Field>
              <button type="submit" className="inline-flex min-h-[48px] w-full items-center justify-center rounded-xl bg-home px-5 text-[16px] font-semibold text-white sm:w-auto">Отправить вопрос</button>
            </form>
          </PublicCard>
        )}
        <ContactBlock title="Вопросы? Мы на связи:" manager={v.managerName} phone={v.company.phone} call="Позвонить" write="WhatsApp" />
      </div>
    </PublicShell>
  );
}
