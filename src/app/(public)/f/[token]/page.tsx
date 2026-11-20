import clsx from "clsx";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { openLinkPage, normBusiness, normLang, PUBLIC_BRAND } from "@/lib/links";
import { feedbackOfLink } from "@/lib/feedback/service";
import { googleReviewUrl } from "@/lib/feedback/google";
import { firstName, isLow, RATING_WORDS } from "@/lib/feedback/types";
import { Honeypot, LinkGoneView, PublicCard, PublicShell } from "../../_components/shell";

export const metadata = { title: "Оцените нас" };

/**
 * `/f/<token>` — one tap on a star sends the rating (a plain form: works without JS, ≤3 taps with a comment).
 * Everybody who rated sees the thanks and the Google review link (D-48: no filter by rating); the link is absent when the
 * business has no Google URL in the settings. A second submit through the same link updates the first answer.
 * The page is a server component with no client JS.
 */
export default async function FeedbackPage({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ sent?: string }> }) {
  const { token } = await params;
  const sp = await searchParams;
  const r = await openLinkPage(token, "feedback", { count: !sp.sent });
  if (!r.ok) return <LinkGoneView />;
  const business = normBusiness(r.link.business);
  const lang = normLang(r.link.lang);
  const saved = await feedbackOfLink(r.link.id);
  const google = saved ? await googleReviewUrl(business) : null;
  const [contact] = r.link.contactId ? await db().select({ name: schema.contacts.name }).from(schema.contacts).where(eq(schema.contacts.id, r.link.contactId)) : [];
  const name = firstName(contact?.name);
  const subject = r.link.refType === "order" ? "заказ" : "визит";
  const brand = PUBLIC_BRAND[business];
  const justSent = Boolean(sp.sent) && Boolean(saved);

  return (
    <PublicShell business={business} lang={lang}>
      <div className="space-y-5">
        {justSent && saved ? (
          <PublicCard className="border-ok/30 bg-ok/[0.06]">
            <div role="status">
              <h1 className="text-[24px] font-bold leading-tight tracking-[-0.01em] sm:text-[28px]">{name ? `${name}, спасибо!` : "Спасибо!"}</h1>
              <p className="mt-2 text-[16px] text-ink-2">
                Вы поставили <b>{saved.rating} из 5</b>. {isLow(saved.rating) ? "Нам жаль, что не всё получилось. Напишите пару слов ниже: это поможет нам исправить." : "Нам важно ваше мнение."}
              </p>
              {google && (
                <div className="mt-4">
                  <p className="mb-3 text-[15px] text-ink-2">Если не сложно, расскажите о нас и в Google: так нас найдут другие.</p>
                  <a href={google} target="_blank" rel="noopener noreferrer"
                    className={clsx("inline-flex min-h-[48px] w-full items-center justify-center rounded-xl px-5 text-[16px] font-semibold text-white transition sm:w-auto", brand.button)}>
                    Оставить отзыв в Google
                  </a>
                </div>
              )}
            </div>
          </PublicCard>
        ) : (
          <div>
            <h1 className="text-[24px] font-bold leading-tight tracking-[-0.01em] sm:text-[28px]">{name ? `${name}, как прошёл ваш ${subject}?` : `Как прошёл ваш ${subject}?`}</h1>
            <p className="mt-2 text-[16px] text-ink-2">{saved ? `Вы уже оценили: ${saved.rating} из 5. Можно изменить: нажмите другую звезду.` : "Нажмите на звезду: оценка отправится сразу."}</p>
          </div>
        )}

        <PublicCard>
          <form method="post" action={`/f/${token}/send`} className="relative space-y-4">
            <Honeypot />
            <fieldset>
              <legend className="mb-2 text-[14px] font-semibold">{justSent ? "Изменить оценку или дополнить" : "Ваша оценка"}</legend>
              <div className="grid grid-cols-5 gap-2">
                {[1, 2, 3, 4, 5].map((n) => (
                  <button key={n} type="submit" name="rating" value={n} aria-label={`${n} из 5: ${RATING_WORDS[n]}`}
                    className={clsx("flex min-h-[68px] flex-col items-center justify-center rounded-xl border bg-white transition hover:bg-stone-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink",
                      saved?.rating === n ? "border-ink bg-stone-2" : "border-line")}>
                    <span aria-hidden="true" className="text-[28px] leading-none text-warn-text">★</span>
                    <span aria-hidden="true" className="mt-1 text-[14px] font-semibold">{n}</span>
                  </button>
                ))}
              </div>
              <p aria-hidden="true" className="mt-2 flex justify-between text-[13px] text-muted"><span>Плохо</span><span>Отлично</span></p>
            </fieldset>
            <details className="group" open={Boolean(saved && (saved.text || saved.publicOk)) || justSent}>
              <summary className="flex min-h-[44px] cursor-pointer items-center text-[15px] font-semibold text-ink-2">Добавить комментарий</summary>
              <div className="mt-2 space-y-3">
                <label className="block">
                  <span className="mb-1 block text-[14px] font-semibold">Что понравилось или что исправить <span className="font-normal text-muted">(необязательно)</span></span>
                  <textarea name="text" maxLength={2000} rows={4} defaultValue={saved?.text ?? ""} className="w-full rounded-xl border border-line bg-white px-4 py-3 text-[16px]" />
                </label>
                <label className="flex min-h-[44px] items-start gap-3 text-[15px]">
                  <input type="checkbox" name="publicOk" defaultChecked={saved?.publicOk ?? false} className="mt-1 h-5 w-5 shrink-0" />
                  <span>Можно опубликовать мой отзыв на сайте и в соцсетях (без фамилии)</span>
                </label>
                <p className="text-[13px] text-muted">Комментарий отправится вместе с оценкой: нажмите звезду.</p>
              </div>
            </details>
          </form>
        </PublicCard>
      </div>
    </PublicShell>
  );
}
