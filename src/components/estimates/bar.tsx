"use client";
/**
 * The bar at the bottom of the estimate, always on screen, read like the end of the sheet «Tāme»: Kopējā summa (with PVN, big),
 * t.sk. PVN, Atlaide («−10 % = −216,43 €» when there is one), and the parts of the total «в т. ч. Montāža» / «в т. ч. Piegāde».
 * Atlaide / Piegāde / Montāža are real buttons (44 px, a border on hover, a chevron); each opens its card upward, above the bar
 * (discount %, delivery Rīga 20 € / Mārupe, Pierīga, Jūrmala, Ikšķile 30 € / another town by hand / the client collects, montage with /
 * without). Then undo / redo, the save state, one primary «Скачать PDF ▾» (LV / RU / EN, LV by default) and «…».
 * With open questions the download first asks: «N вопросов не проверены · Проверить · Всё равно скачать». Rows without a price
 * (pdf-check.ts) do not let the PDF out at all: «Нет цены у N строк» with «Показать» at each. On a phone «Поделиться» sends the file.
 * A phone (< 640 px): one compact row «Итого · ▴ · PDF · Поделиться»; ▴ opens the rest (PVN, Atlaide, Montāža, Piegāde, undo / redo,
 * «Ещё») as rows of the same bar above it. The bar stands on the rail's row (rail.tsx `PHONE_RAIL`).
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { fmtMoney } from "@/lib/money";
import type { EstimateResult } from "@/lib/estimates/calc";
import type { EstimateDoc, EstimateLang, EstimateRules } from "@/lib/estimates/types";
import { NumCell, TextCell } from "./fields";
import { lineHint } from "@/lib/estimates/why-hint";
import { Floating, Menu, type MenuItem } from "./popover";
import type { CheckWarning } from "@/lib/estimates/pdf-check";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
export const LANGS: EstimateLang[] = ["lv", "ru", "en"];
const LANG_NAME: Record<EstimateLang, () => string> = { lv: () => t("estimates.bar.lang.lv"), ru: () => t("estimates.bar.lang.ru"), en: () => t("estimates.bar.lang.en") };
const pct = (n: number) => String(n).replace(".", ",");

/** The places of a delivery zone as separate choices («Mārupe, Pierīga, Jūrmala, Ikšķile» → four, each 30 €). */
const placesOf = (label: string) => label.split(",").map((s) => s.trim()).filter(Boolean);

export function BottomBar({ doc, r, rules, ro, setDoc, saveText, saveBad, canUndo, canRedo, onUndo, onRedo, pdfLang, onPdf, more, open, onCheck, blockers = [], warnText, onShowRow, onShare }: {
  doc: EstimateDoc; r: EstimateResult; rules: EstimateRules; ro: boolean;
  setDoc: (fn: (d: EstimateDoc) => void) => void;
  saveText: string; saveBad: boolean; canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  pdfLang: EstimateLang; onPdf: (lang: EstimateLang, download: boolean) => void; more: MenuItem[];
  /** Open questions: the download asks first. */ open: number; onCheck: () => void;
  /** Rows without a price / the delivery without a price: no download until they have one. */ blockers?: CheckWarning[];
  warnText?: (w: CheckWarning) => string; onShowRow?: (w: CheckWarning) => void;
  /** «Поделиться» (Web Share with the file), only where the browser can share files. */ onShare?: (lang: EstimateLang) => void;
}) {
  const zone = rules.delivery.find((z) => z.key === doc.delivery.zone);
  const noPrice = r.warnings.some((w) => w.code === "delivery_manual");
  const where = doc.delivery.place.trim() || (zone ? (zone.key === "riga" ? "Rīga" : placesOf(zone.label)[0] ?? zone.label) : "");
  const deliveryText = doc.delivery.mode === "client" ? t("estimates.bar.clientPicks") : `${where}${r.delivery ? ` · ${eur(r.delivery)}` : noPrice ? ` · ${t("estimates.bar.noPrice")}` : ""}`;
  const pdfBtn = useRef<HTMLDivElement>(null);
  const [ask, setAsk] = useState<{ lang: EstimateLang; share: boolean } | null>(null);
  const [stop, setStop] = useState(false);
  const [deliveryTick, setDeliveryTick] = useState(0);
  /** Phone: the details of the bar open (on a wide screen they are always there). */
  const [details, setDetails] = useState(false);
  /** Phone: hidden in the compact row, shown under it when ▴ is open. */
  const rest = clsx("max-sm:order-1", !details && "max-sm:hidden");
  const send = (lang: EstimateLang, share: boolean) => { if (share && onShare) onShare(lang); else onPdf(lang, true); };
  const download = (lang: EstimateLang, share = false) => { if (blockers.length) setStop(true); else if (open > 0) setAsk({ lang, share }); else send(lang, share); };
  const pick = (z: string, place: string) => setDoc((d) => { d.delivery.mode = "company"; d.delivery.zone = z; d.delivery.price = null; d.delivery.place = place; delete d.delivery.fx; delete d.delivery.qf; });
  return (
    <div className="sticky bottom-16 z-sticky -mx-4 mt-2 border-t border-line bg-white/95 px-4 py-2 shadow-[0_-4px_16px_rgba(0,0,0,.06)] backdrop-blur lg:bottom-0 md:-mx-8 md:px-8 pb-[max(8px,env(safe-area-inset-bottom))] max-sm:bottom-[calc(7.5rem_+_env(safe-area-inset-bottom))] max-sm:pb-2 print:hidden" data-bar="" data-bar-details={details ? "" : undefined}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 max-sm:gap-x-2 md:flex-nowrap">
        <div className="pr-2 max-sm:min-w-0 max-sm:pr-0">
          <div className="text-micro text-muted">{t("estimates.bar.total")} <span className="text-muted max-sm:hidden">({t("estimates.bar.withVat")})</span></div>
          <div className="text-title font-bold tabular-nums" aria-live="polite" data-total="">{eur(r.totalWithDiscount)}</div>
        </div>
        <button type="button" className="flex h-11 w-9 shrink-0 items-center justify-center rounded-lg border border-line text-ink-2 sm:hidden" aria-expanded={details}
          aria-label={details ? t("estmob.bar.less") : t("estmob.bar.more")} title={details ? t("estmob.bar.less") : t("estmob.bar.more")} onClick={() => setDetails((v) => !v)} data-bar-toggle="">
          <span aria-hidden className="text-micro">{details ? "▾" : "▴"}</span>
        </button>
        <div className={clsx("shrink-0 pr-1", rest)} data-bar-rest="">
          <div className="text-micro text-muted">{t("estimates.bar.vat")}</div>
          <div className="text-body tabular-nums">{eur(r.vat)}</div>
        </div>
        <Edit cls={rest} label="Atlaide" text={t("estimates.bar.discount")} value={doc.discount ? `−${pct(doc.discount)} % = −${eur(r.discount)}` : "0 %"} ro={ro} title={t("estimates.bar.discountTitle")}>
          <label className="flex items-center justify-between gap-3">
            <span>{t("estimates.ui.discount")}</span>
            <span className="w-24"><NumCell look="box" label={t("estimates.ui.discount")} suffix="%" plain disabled={ro} value={doc.discount || null} auto={0} max={100} onChange={(v) => setDoc((d) => { d.discount = v ?? 0; })} /></span>
          </label>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[0, 5, 10, 15].map((n) => (
              <button key={n} type="button" disabled={ro} onClick={() => setDoc((d) => { d.discount = n; })}
                className={clsx("min-h-9 rounded-full border px-3 text-small", doc.discount === n ? "border-ink bg-ink text-white" : "border-line hover:border-ink")}>{n} %</button>
            ))}
          </div>
          {doc.discount > 0 && <p className="mt-2 text-micro text-muted tabular-nums">{eur(r.total)} − {pct(doc.discount)} % ({eur(r.discount)}) = {eur(r.totalWithDiscount)}</p>}
        </Edit>
        <span className={clsx("text-micro text-muted max-xl:hidden", rest)}>{t("estimates.bar.incl")}</span>
        <Edit cls={rest} label="Montāža" text={t("estimates.bar.montage")} value={doc.montageMode === "with" ? eur(r.montage) : t("estimates.bar.noMontage")} ro={ro} title={t("estimates.bar.montageTitle")} width={340}>
          <fieldset className="space-y-1">
            <legend className="sr-only">{t("estimates.bar.montage")}</legend>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-1.5 hover:bg-stone">
              <input type="radio" name="est-montage" disabled={ro} checked={doc.montageMode === "with"} onChange={() => setDoc((d) => { d.montageMode = "with"; })} />
              <span className="flex-1">{t("estimates.bar.withMontage")}</span><span className="tabular-nums text-muted">{eur(r.montage)}</span>
            </label>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-1.5 hover:bg-stone">
              <input type="radio" name="est-montage" disabled={ro} checked={doc.montageMode === "without"} onChange={() => setDoc((d) => { d.montageMode = "without"; })} />
              <span className="flex-1">{t("estimates.bar.noMontage")}</span>
            </label>
          </fieldset>
          <p className="mt-2 text-micro text-muted">{t("estimates.ui.montageRule", { perMeter: eur(rules.montage.perMeter), blinds: eur(rules.montage.blinds), min: eur(rules.montage.blindsMin) })} {t("estimates.bar.montageWhere")}</p>
        </Edit>
        <Edit cls={rest} label="Piegāde" text={t("estimates.bar.delivery")} value={deliveryText} ro={ro} warn={noPrice} title={t("estimates.bar.deliveryTitle")} width={360} openTick={deliveryTick}>
          <fieldset className="space-y-0.5" data-zones="">
            <legend className="sr-only">{t("estimates.bar.delivery")}</legend>
            {rules.delivery.flatMap((z) => {
              const places = z.price !== null && z.key !== "riga" ? placesOf(z.label) : [z.key === "riga" ? "Rīga" : z.label];
              return places.map((pl) => {
                const on = doc.delivery.mode === "company" && doc.delivery.zone === z.key && (places.length === 1 || doc.delivery.place.trim() === pl || (!doc.delivery.place.trim() && pl === places[0]));
                return (
                  <label key={`${z.key}:${pl}`} className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-1.5 hover:bg-stone">
                    <input type="radio" name="est-delivery" disabled={ro} checked={on} onChange={() => pick(z.key, z.price === null || places.length === 1 && z.key !== "riga" ? "" : pl)} />
                    <span className="flex-1">{pl}</span><span className="tabular-nums text-muted">{z.price !== null ? eur(z.price) : t("estimates.bar.byHand")}</span>
                  </label>
                );
              });
            })}
            <label className="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg px-1.5 hover:bg-stone">
              <input type="radio" name="est-delivery" disabled={ro} checked={doc.delivery.mode === "client"} onChange={() => setDoc((d) => { d.delivery.mode = "client"; })} />
              <span className="flex-1">{t("estimates.bar.selfPickup")}</span><span className="text-muted">0 €</span>
            </label>
          </fieldset>
          {doc.delivery.mode === "company" && (zone?.price === null || doc.delivery.price !== null) && (
            <div className="mt-2 grid grid-cols-[1fr_110px] gap-2 border-t border-line pt-2">
              <TextCell look="box" label={t("estimates.ui.place")} placeholder={t("estimates.ui.place")} disabled={ro} value={doc.delivery.place} onChange={(v) => setDoc((d) => { d.delivery.place = v; })} />
              <NumCell look="box" label={t("estimates.ui.deliveryPrice")} title={t("estimates.line.delivery")} bar="Piegāde" line="delivery" why={lineHint({ why: doc.delivery.why, qty: 1, price: r.delivery, total: r.delivery, qtyHand: false, priceHand: doc.delivery.price !== null, sysPrice: zone?.price ?? null, fx: doc.delivery.fx ?? null, unit: "", metres: false, sum: true })} money suffix="€" disabled={ro} value={doc.delivery.price} auto={zone?.price ?? null}
                onChange={(v) => setDoc((d) => { d.delivery.price = v; })} f={r.deliveryF} shown={r.delivery}
                onFormula={(v, qf) => setDoc((d) => { d.delivery.price = v; if (qf) d.delivery.qf = qf; else delete d.delivery.qf; })}
                onFx={(fx, v) => setDoc((d) => { d.delivery.price = v; d.delivery.fx = fx; delete d.delivery.qf; })} />
            </div>
          )}
        </Edit>
        <div className="flex-1 max-sm:hidden" />
        <div className={clsx("flex items-center gap-1", rest)} data-bar-rest="">
          <IconBtn label={t("estimates.kb.undo")} disabled={!canUndo || ro} onClick={onUndo}><path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" /></IconBtn>
          <IconBtn label={t("estimates.kb.redo")} disabled={!canRedo || ro} onClick={onRedo}><path d="m15 14 5-5-5-5M20 9H9a5 5 0 0 0 0 10h3" /></IconBtn>
          <span className={clsx("ml-1 whitespace-nowrap text-micro", saveBad ? "text-bad-text" : "text-muted")} aria-live="polite">{saveText}</span>
        </div>
        {/* phone: an unsaved estimate says so in the compact row too */}
        {saveBad && !details && <span className="text-micro text-bad-text sm:hidden" data-bar-unsaved="">{saveText}</span>}
        <div className="flex shrink-0 items-center gap-2 max-sm:ml-auto">
          <div ref={pdfBtn} className="flex">
            <button type="button" className="btn-primary min-h-11 rounded-r-none" title={t("estimates.ui.sendHint")} onClick={() => download(pdfLang)} data-pdf="">
              <span className="max-2xl:hidden">{t("estimates.bar.pdfClient")} <span className="ml-1 rounded bg-white/20 px-1 text-micro" title={t("estimates.ui.pdfLang")}>{t("estimates.bar.langChip", { lang: pdfLang.toUpperCase() })}</span></span>
              <span className="max-sm:hidden 2xl:hidden">PDF <span className="ml-1 rounded bg-white/20 px-1 text-micro" title={t("estimates.bar.langChip", { lang: pdfLang.toUpperCase() })}>{pdfLang.toUpperCase()}</span></span>
              <span className="sm:hidden">{t("estmob.bar.pdf")}</span>
            </button>
            <Menu label={t("estimates.ui.pdfLang")} className="min-h-11 rounded-l-none rounded-r-[10px] border-l border-white/30 bg-ink px-2 text-white hover:bg-ink-2 hover:text-white"
              items={[...LANGS.map((l) => ({ label: LANG_NAME[l](), hint: l.toUpperCase(), onClick: () => download(l) })), { label: t("estimates.bar.view"), onClick: () => onPdf(pdfLang, false) }]}>
              <span aria-hidden className="text-micro">▾</span>
            </Menu>
          </div>
          {onShare && <button type="button" className="btn-ghost min-h-11 max-2xl:w-11 max-2xl:px-0" aria-label={t("estpdf.share")} onClick={() => download(pdfLang, true)} data-pdf-share="">
            <span className="max-2xl:sr-only">{t("estpdf.share")}</span>
            <svg className="2xl:hidden" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 15V3M7 8l5-5 5 5M5 12v8h14v-8" /></svg>
          </button>}
          {more.length > 0 && <span className={clsx("contents", !details && "max-sm:hidden")}><Menu label={t("estimates.bar.more")} items={more} className="h-11 w-11 border border-line" /></span>}
        </div>
      </div>
      <Floating anchor={pdfBtn} open={stop && blockers.length > 0} onClose={() => setStop(false)} prefer="above" width={380} label={t("estpdf.stopTitle", { n: blockers.length })}>
        <div data-pdf-stop="">
          <p className="font-semibold">{t("estpdf.stopTitle", { n: blockers.length })}</p>
          <p className="mt-1 text-small text-ink-2">{t("estpdf.stopText")}</p>
          <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto">
            {blockers.map((w, i) => (
              <li key={i} className="flex items-center gap-2 text-small">
                <span className="flex-1 text-warn-text">{warnText ? warnText(w) : w.text}</span>
                <button type="button" className="btn-ghost min-h-9 shrink-0" data-pdf-show=""
                  onClick={() => { setStop(false); if (w.code === "delivery_manual") { setDetails(true); setDeliveryTick((n) => n + 1); } else onShowRow?.(w); }}>{t("estpdf.show")}</button>
              </li>
            ))}
          </ul>
        </div>
      </Floating>
      <Floating anchor={pdfBtn} open={ask !== null} onClose={() => setAsk(null)} prefer="above" width={340} label={t("estimates.bar.askTitle", { n: open })}>
        <p className="font-semibold">{t("estimates.bar.askTitle", { n: open })}</p>
        <p className="mt-1 text-small text-ink-2">{t("estimates.bar.askText")}</p>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button type="button" className="btn-ghost min-h-10" onClick={() => { setAsk(null); onCheck(); }}>{t("estimates.bar.check")}</button>
          <button type="button" className="btn-primary min-h-10" onClick={() => { const a = ask!; setAsk(null); send(a.lang, a.share); }}>{t("estimates.bar.anyway")}</button>
        </div>
      </Floating>
    </div>
  );
}

/** A total of the bar that opens a small card above the bar to change it: a real button (44 px, a border on hover, a chevron). */
function Edit({ label, text, value, ro, title, children, width = 300, warn, openTick = 0, cls }: { label: string; /** shown name (translated); `label` stays the stable key */ text?: string; value: string; ro: boolean; title: string; children: ReactNode; width?: number; warn?: boolean;
  /** Phone: the class that hides it in the compact row. */ cls?: string;
  /** Changes → the card opens (the PDF check's «Показать» of the delivery). */ openTick?: number }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { if (openTick) { setOpen(true); btn.current?.scrollIntoView?.({ block: "nearest" }); } }, [openTick]);
  return (
    <>
      <button ref={btn} type="button" aria-haspopup="dialog" aria-expanded={open} title={title} onClick={() => setOpen((v) => !v)} data-bar-edit={label}
        className={clsx("flex min-h-11 items-center gap-2 rounded-xl border px-2.5 py-1 text-left transition-colors hover:border-ink/40 hover:bg-stone/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink", open ? "border-ink/40 bg-stone/60" : "border-line/70", cls)}>
        <span>
          <span className="block text-micro text-muted">{text ?? label}</span>
          <span className={clsx("block max-w-[11rem] truncate text-body tabular-nums", warn && "text-warn-text")}>{value}</span>
        </span>
        <span aria-hidden className="text-micro text-muted">▾</span>
      </button>
      <Floating anchor={btn} open={open} onClose={() => setOpen(false)} prefer="above" width={width} label={title}>
        <div className={clsx(ro && "pointer-events-none opacity-70")}>
          <div className="mb-2 font-semibold">{title}</div>
          {children}
        </div>
      </Floating>
    </>
  );
}

function IconBtn({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} disabled={disabled} onClick={onClick}
      className="flex h-11 w-11 items-center justify-center rounded-lg text-ink-2 hover:bg-stone disabled:opacity-30">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
    </button>
  );
}
