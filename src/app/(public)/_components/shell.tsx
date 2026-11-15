/**
 * Shell of a public page (server component, no client JS): brand wordmark of the business, one column, footer.
 * Colour of the business only in the wordmark and the main button (`PublicButton`).
 */
import clsx from "clsx";
import { PUBLIC_BRAND, t, GONE_TITLE, GONE_TEXT, HONEYPOT_FIELD, type PublicBusiness, type PublicLang } from "@/lib/links";

export function PublicShell({ business, lang = "ru", children, wide }: { business: PublicBusiness; lang?: PublicLang; children: React.ReactNode; wide?: boolean }) {
  const b = PUBLIC_BRAND[business];
  return (
    <div lang={lang} className="flex min-h-screen flex-col">
      <header className="mx-auto w-full max-w-xl px-5 pt-6 sm:pt-10">
        <div className={clsx("text-[20px] font-bold tracking-[-0.02em]", b.mark)}>{b.name}</div>
        <div className={clsx("mt-2 h-[3px] w-16 rounded-full", b.bar)} />
      </header>
      <main className={clsx("mx-auto w-full flex-1 px-5 py-6 sm:py-8", wide ? "max-w-3xl" : "max-w-xl")}>{children}</main>
      <footer className="mx-auto w-full max-w-xl px-5 pb-8 text-[13px] text-muted">{t(lang, "personal")}</footer>
    </div>
  );
}

export function PublicCard({ children, className }: { children: React.ReactNode; className?: string }) {
  return <section className={clsx("rounded-2xl border border-line bg-white p-5 shadow-sm sm:p-6", className)}>{children}</section>;
}

export function PublicButton({ business, children, className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement> & { business: PublicBusiness }) {
  return (
    <button {...rest} className={clsx("inline-flex min-h-[48px] w-full items-center justify-center rounded-xl px-5 text-[16px] font-semibold text-white transition disabled:opacity-60 sm:w-auto", PUBLIC_BRAND[business].button, className)}>
      {children}
    </button>
  );
}

/** The bot trap: every public form includes it; the POST helper silently drops submissions that fill it. */
export function Honeypot() {
  return (
    <div aria-hidden="true" className="absolute -left-[10000px] top-auto h-px w-px overflow-hidden">
      <label>Не заполняйте это поле<input type="text" name={HONEYPOT_FIELD} tabIndex={-1} autoComplete="off" defaultValue="" /></label>
    </div>
  );
}

/** Rare in-page fallback (the middleware answers 410 first): same words as the 410 page. */
export function LinkGoneView() {
  return (
    <div className="mx-auto max-w-md px-6 pt-[18vh]">
      <h1 className="text-[22px] font-bold leading-tight">{GONE_TITLE}</h1>
      <p className="mt-3 text-ink-2">{GONE_TEXT}</p>
    </div>
  );
}

export function SentNotice({ lang = "ru" }: { lang?: PublicLang }) {
  return (
    <div role="status" className="rounded-xl border border-ok/30 bg-ok/[0.06] p-4">
      <p className="font-semibold">{t(lang, "sentTitle")}</p>
      <p className="mt-1 text-[15px] text-ink-2">{t(lang, "sentText")}</p>
    </div>
  );
}
