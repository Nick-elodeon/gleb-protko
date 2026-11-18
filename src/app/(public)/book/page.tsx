import { AD_MATCHING_TEXT } from "@/lib/tracking/consent";
import { polarConfig } from "@/lib/crm/bookings";
import { bookingUrl } from "@/lib/crm/automations";
import { ymd } from "@/lib/time";
import { Honeypot, PublicButton, PublicCard, PublicShell } from "../_components/shell";
import { BOOK_PARTS, BOOK_TEXT } from "./text";

export const metadata = { title: "Заявка на запись — Polar Recovery Club" };

/**
 * `/book` — a booking REQUEST (D-45, Q1: Altegio stays the source of bookings): service, wished time, contact and a mandatory
 * consent. It creates a task for the admin «Записать в Altegio»; it never takes a slot. Plain `method="post"`, no client JS.
 */
/** M0-6 / M6 (G.3): the source of the visit is read by the SERVER from the URL and rides in one hidden field (no cookie, no JS). */
const SRC_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term", "utm_id", "gclid", "gbraid", "wbraid", "fbclid", "gp_c", "gp_as", "gp_ad"];
function srcField(sp: Record<string, string | string[] | undefined>): string {
  const q = new URLSearchParams();
  for (const k of SRC_KEYS) { const v = sp[k]; if (typeof v === "string" && v.length <= 300) q.set(k, v); }
  return q.toString();
}

export default async function BookPage({ searchParams }: { searchParams: Promise<{ sent?: string } & Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const [cfg, altegio] = await Promise.all([polarConfig(), bookingUrl()]);
  const today = ymd(new Date());
  if (sp.sent) {
    return (
      <PublicShell business="polar">
        <div role="status" className="rounded-xl border border-ok/30 bg-ok/[0.06] p-4" data-testid="book-sent">
          <h1 className="text-[20px] font-bold">{BOOK_TEXT.sentTitle}</h1>
          <p className="mt-1 text-[15px] text-ink-2">{BOOK_TEXT.sentText}</p>
        </div>
        <p className="mt-4 text-[14px] text-muted">{BOOK_TEXT.selfService} <a className="font-semibold text-ink underline" href={altegio} rel="noreferrer noopener">{BOOK_TEXT.selfServiceLink}</a></p>
      </PublicShell>
    );
  }
  return (
    <PublicShell business="polar">
      <form method="post" action="/book/send" className="space-y-4" data-testid="book-form">
        <Honeypot />
        <input type="hidden" name="src" value={srcField(sp)} />
        <PublicCard>
          <h1 className="text-[22px] font-bold leading-tight">{BOOK_TEXT.title}</h1>
          <p className="mt-2 text-[15px] text-ink-2">{BOOK_TEXT.lead}</p>
          <div className="mt-4 space-y-4">
            <label className="block text-[15px] font-semibold">{BOOK_TEXT.service}
              <select name="service" required className="input mt-1 w-full text-[16px]" defaultValue="">
                <option value="" disabled>{BOOK_TEXT.choose}</option>
                {cfg.services.map((x) => <option key={x.key} value={x.name}>{x.name}</option>)}
                <option value="Не знаю, подскажите">{BOOK_TEXT.unsure}</option>
              </select></label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-[15px] font-semibold">{BOOK_TEXT.date}
                <input type="date" name="date" min={today} className="input mt-1 w-full text-[16px]" /></label>
              <label className="block text-[15px] font-semibold">{BOOK_TEXT.part}
                <select name="part" className="input mt-1 w-full text-[16px]" defaultValue="any">{BOOK_PARTS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></label>
            </div>
            <label className="block text-[15px] font-semibold">{BOOK_TEXT.guests}
              <input type="number" name="guests" min={1} max={10} defaultValue={1} inputMode="numeric" className="input mt-1 w-24 text-[16px]" /></label>
          </div>
        </PublicCard>
        <PublicCard>
          <div className="space-y-4">
            <label className="block text-[15px] font-semibold">{BOOK_TEXT.name}
              <input name="name" required minLength={2} maxLength={120} autoComplete="name" className="input mt-1 w-full text-[16px]" /></label>
            <label className="block text-[15px] font-semibold">{BOOK_TEXT.phone}
              <input name="phone" type="tel" inputMode="tel" maxLength={40} autoComplete="tel" className="input mt-1 w-full text-[16px]" /></label>
            <label className="block text-[15px] font-semibold">{BOOK_TEXT.email}
              <input name="email" type="email" maxLength={120} autoComplete="email" className="input mt-1 w-full text-[16px]" /></label>
            <p className="-mt-2 text-[13px] text-muted">{BOOK_TEXT.contactHint}</p>
            <label className="block text-[15px] font-semibold">{BOOK_TEXT.note}
              <textarea name="note" rows={2} maxLength={500} className="input mt-1 w-full text-[16px]" autoComplete="off" /></label>
            <label className="flex cursor-pointer items-start gap-3 text-[15px] leading-snug">
              <input type="checkbox" name="consent" required className="mt-0.5 h-6 w-6 shrink-0 accent-[rgb(var(--accent))]" /><span>{BOOK_TEXT.consent}</span>
            </label>
            <label className="flex cursor-pointer items-start gap-3 text-[14px] leading-snug text-ink-2">
              <input type="checkbox" name="ad_matching" className="mt-0.5 h-6 w-6 shrink-0 accent-[rgb(var(--accent))]" /><span>{AD_MATCHING_TEXT.ru}</span>
            </label>
            <PublicButton business="polar" type="submit" className="w-full">{BOOK_TEXT.submit}</PublicButton>
          </div>
        </PublicCard>
      </form>
    </PublicShell>
  );
}
