import clsx from "clsx";
import { COMPANY } from "./company";
import { legalContent, type Doc, type LegalKind } from "./content";
import { LEGAL_LANGS, type LegalLang } from "./lang";

export const LEGAL_PATH: Record<LegalKind, string> = { privacy: "/privacy", terms: "/terms", deletion: "/data-deletion" };
const LANG_NAME: Record<LegalLang, string> = { ru: "RU", lv: "LV", en: "EN" };
const DVI = "https://www.dvi.gov.lv/";
const TOKEN = /(\{email\}|\{code\}|\{link:(?:privacy|terms|deletion|dvi)\})/;
const A = "font-medium text-ink underline decoration-line underline-offset-2 hover:decoration-ink";

/** Text with `{email}` and `{link:x}` placeholders → text with real links. */
export function Rich({ text, lang, code }: { text: string; lang: LegalLang; code?: string }) {
  const ui = legalContent(lang).ui;
  return (
    <>
      {text.split(TOKEN).map((part, i) => {
        if (part === "{email}") return <a key={i} className={A} href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a>;
        if (part === "{code}") return <strong key={i} className="font-mono">{code}</strong>;
        const m = /^\{link:(privacy|terms|deletion|dvi)\}$/.exec(part);
        if (m) return m[1] === "dvi"
          ? <a key={i} className={A} href={DVI} rel="noopener">www.dvi.gov.lv</a>
          : <a key={i} className={A} href={`${LEGAL_PATH[m[1] as LegalKind]}?lang=${lang}`}>{ui[m[1] as LegalKind]}</a>;
        return part;
      })}
    </>
  );
}

export function LegalDocument({ kind, lang, code }: { kind: LegalKind; lang: LegalLang; code?: string }) {
  const c = legalContent(lang);
  const doc: Doc = c[kind];
  const del = kind === "deletion" ? c.deletion : null;
  const status = del && code !== undefined ? (/^[0-9a-f]{16}$/.test(code) ? del.statusOk : del.statusUnknown) : null;
  const q = (l: LegalLang) => `${LEGAL_PATH[kind]}?lang=${l}${code ? `&code=${encodeURIComponent(code)}` : ""}`;
  return (
    <div lang={lang} className="flex min-h-screen flex-col bg-stone text-ink">
      <header className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-3 px-5 pt-6 sm:pt-10">
        <div>
          <div className="text-entity font-bold tracking-[-0.02em]">HomeStory · Polar Recovery Club</div>
          <div className="mt-2 flex h-[3px] w-24 overflow-hidden rounded-full"><span className="flex-1 bg-polar" /><span className="flex-1 bg-home" /></div>
        </div>
        <nav aria-label={c.ui.language} className="flex items-center gap-1 text-sm">
          {LEGAL_LANGS.map((l) => (
            <a key={l} href={q(l)} hrefLang={l} aria-current={l === lang ? "true" : undefined}
              className={clsx("rounded-lg px-3 py-1.5 font-semibold", l === lang ? "bg-ink text-white" : "border border-line bg-white text-ink hover:bg-white/70")}>{LANG_NAME[l]}</a>
          ))}
        </nav>
      </header>
      <main className="mx-auto w-full max-w-3xl flex-1 px-5 py-6 sm:py-8">
        <article className="rounded-2xl border border-line bg-white p-5 shadow-sm sm:p-8">
          <h1 className="text-title tracking-[-0.02em]">{doc.title}</h1>
          <p className="mt-1 text-sm text-muted">{c.ui.updated}</p>
          <p className="mt-5 text-body leading-relaxed"><Rich text={doc.lead} lang={lang} /></p>
          {status && del && (
            <section aria-live="polite" className="mt-6 rounded-xl border border-line bg-stone p-4">
              <h2 className="text-panel font-semibold">{del.statusTitle}</h2>
              <p className="mt-2 leading-relaxed"><Rich text={status} lang={lang} code={code} /></p>
            </section>
          )}
          {doc.sections.map((s) => (
            <section key={s.h} className="mt-7">
              <h2 className="text-panel font-semibold tracking-[-0.01em]">{s.h}</h2>
              {s.p?.map((t) => <p key={t} className="mt-2 leading-relaxed"><Rich text={t} lang={lang} /></p>)}
              {s.ul && <ul className="mt-2 list-disc space-y-1.5 pl-6 leading-relaxed">{s.ul.map((t) => <li key={t}><Rich text={t} lang={lang} /></li>)}</ul>}
              {s.p2?.map((t) => <p key={t} className="mt-2 leading-relaxed"><Rich text={t} lang={lang} /></p>)}
            </section>
          ))}
        </article>
      </main>
      <footer className="mx-auto w-full max-w-3xl px-5 pb-10 text-small leading-relaxed text-muted">
        <p className="font-semibold text-ink">{COMPANY.name}</p>
        <p>{c.ui.regNo} {COMPANY.regNo} · {c.ui.vat} {COMPANY.vat}</p>
        <p>{c.ui.address}: {COMPANY.address}</p>
        <p>{c.ui.email}: <a className={A} href={`mailto:${COMPANY.email}`}>{COMPANY.email}</a></p>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {(["privacy", "terms", "deletion"] as const).map((k) => <a key={k} className={A} href={`${LEGAL_PATH[k]}?lang=${lang}`}>{c.ui[k]}</a>)}
        </p>
      </footer>
    </div>
  );
}
