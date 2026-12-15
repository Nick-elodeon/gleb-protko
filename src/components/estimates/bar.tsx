"use client";
/**
 * The bar at the bottom of the estimate, always on screen: Kopējā summa (big), t.sk. PVN, and Atlaide / Piegāde / Montāža — each
 * a button with a small card to change it (discount %, delivery zone Rīga 20 € / Mārupe… 30 € / another town by hand / the client
 * collects, montage with / without); then undo / redo, the save state, PDF LV / RU / EN, «Скачать для клиента» and «…».
 */
import { useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { fmtMoney } from "@/lib/money";
import type { EstimateResult } from "@/lib/estimates/calc";
import type { EstimateDoc, EstimateLang, EstimateRules } from "@/lib/estimates/types";
import { NumCell, TextCell } from "./fields";
import { Floating, Menu, type MenuItem } from "./popover";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
export const LANGS: EstimateLang[] = ["lv", "ru", "en"];

export function BottomBar({ doc, r, rules, ro, setDoc, saveText, saveBad, canUndo, canRedo, onUndo, onRedo, pdfLang, onPdf, more }: {
  doc: EstimateDoc; r: EstimateResult; rules: EstimateRules; ro: boolean;
  setDoc: (fn: (d: EstimateDoc) => void) => void;
  saveText: string; saveBad: boolean; canUndo: boolean; canRedo: boolean; onUndo: () => void; onRedo: () => void;
  pdfLang: EstimateLang; onPdf: (lang: EstimateLang, download: boolean) => void; more: MenuItem[];
}) {
  const zone = rules.delivery.find((z) => z.key === doc.delivery.zone);
  const deliveryText = doc.delivery.mode === "client" ? t("estimates.bar.clientPicks") : `${zone ? (zone.key === "riga" ? "Rīga" : zone.label.split(",")[0]) : ""}${r.delivery ? ` · ${eur(r.delivery)}` : r.warnings.some((w) => w.code === "delivery_manual") ? ` · ${t("estimates.bar.noPrice")}` : ""}`;
  return (
    <div className="sticky bottom-16 z-sticky -mx-4 mt-2 border-t border-line bg-white/95 px-4 py-2.5 shadow-[0_-4px_16px_rgba(0,0,0,.06)] backdrop-blur lg:bottom-0 md:-mx-8 md:px-8 pb-[max(10px,env(safe-area-inset-bottom))] print:hidden">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div>
          <div className="text-micro text-muted">Kopējā summa</div>
          <div className="text-title font-bold tabular-nums" aria-live="polite">{eur(r.totalWithDiscount)}</div>
        </div>
        <Stat label="t.sk. PVN">{eur(r.vat)}</Stat>
        <Edit label="Atlaide" value={doc.discount ? `${String(doc.discount).replace(".", ",")} % · −${eur(r.discount)}` : "0 %"} ro={ro} title={t("estimates.bar.discountTitle")}>
          <label className="flex items-center justify-between gap-3">
            <span>{t("estimates.ui.discount")}</span>
            <span className="w-24"><NumCell look="box" label={t("estimates.ui.discount")} suffix="%" disabled={ro} value={doc.discount || null} auto={0} max={100} onChange={(v) => setDoc((d) => { d.discount = v ?? 0; })} /></span>
          </label>
          {doc.discount > 0 && <p className="mt-2 text-micro text-muted tabular-nums">{eur(r.total)} − {eur(r.discount)} = {eur(r.totalWithDiscount)}</p>}
        </Edit>
        <Edit label="Piegāde" value={deliveryText} ro={ro} warn={r.warnings.some((w) => w.code === "delivery_manual")} title={t("estimates.bar.deliveryTitle")} width={340}>
          <fieldset className="space-y-1">
            <legend className="sr-only">Piegāde</legend>
            {rules.delivery.map((z) => (
              <label key={z.key} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-1.5 hover:bg-stone">
                <input type="radio" name="est-delivery" disabled={ro} checked={doc.delivery.mode === "company" && doc.delivery.zone === z.key}
                  onChange={() => setDoc((d) => { d.delivery.mode = "company"; d.delivery.zone = z.key; d.delivery.price = null; })} />
                <span className="flex-1">{z.label}</span><span className="tabular-nums text-muted">{z.price !== null ? eur(z.price) : t("estimates.bar.byHand")}</span>
              </label>
            ))}
            <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-1.5 hover:bg-stone">
              <input type="radio" name="est-delivery" disabled={ro} checked={doc.delivery.mode === "client"} onChange={() => setDoc((d) => { d.delivery.mode = "client"; })} />
              <span className="flex-1">Klients patstāvīgi</span><span className="text-muted">0 €</span>
            </label>
          </fieldset>
          {doc.delivery.mode === "company" && (
            <div className="mt-2 grid grid-cols-[1fr_110px] gap-2 border-t border-line pt-2">
              <TextCell look="box" label={t("estimates.ui.place")} placeholder={t("estimates.ui.place")} disabled={ro} value={doc.delivery.place} onChange={(v) => setDoc((d) => { d.delivery.place = v; })} />
              <NumCell look="box" label={t("estimates.ui.deliveryPrice")} title="Piegāde" why={doc.delivery.why} money suffix="€" disabled={ro} value={doc.delivery.price} auto={zone?.price ?? null}
                onChange={(v) => setDoc((d) => { d.delivery.price = v; })} f={r.deliveryF} shown={r.delivery}
                onFormula={(v, qf) => setDoc((d) => { d.delivery.price = v; if (qf) d.delivery.qf = qf; else delete d.delivery.qf; })}
                onFx={(fx, v) => setDoc((d) => { d.delivery.price = v; d.delivery.fx = fx; delete d.delivery.qf; })} />
            </div>
          )}
        </Edit>
        <Edit label="Montāža" value={doc.montageMode === "with" ? eur(r.montage) : "Bez montāžas"} ro={ro} title={t("estimates.bar.montageTitle")} width={340}>
          <fieldset className="space-y-1">
            <legend className="sr-only">Montāža</legend>
            <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-1.5 hover:bg-stone">
              <input type="radio" name="est-montage" disabled={ro} checked={doc.montageMode === "with"} onChange={() => setDoc((d) => { d.montageMode = "with"; })} />
              <span className="flex-1">Ar montāžu</span><span className="tabular-nums text-muted">{eur(r.montage)}</span>
            </label>
            <label className="flex min-h-9 cursor-pointer items-center gap-2 rounded-lg px-1.5 hover:bg-stone">
              <input type="radio" name="est-montage" disabled={ro} checked={doc.montageMode === "without"} onChange={() => setDoc((d) => { d.montageMode = "without"; })} />
              <span className="flex-1">Bez montāžas</span>
            </label>
          </fieldset>
          <p className="mt-2 text-micro text-muted">{t("estimates.ui.montageRule", { perMeter: eur(rules.montage.perMeter), blinds: eur(rules.montage.blinds), min: eur(rules.montage.blindsMin) })} {t("estimates.bar.montageWhere")}</p>
        </Edit>
        <div className="flex-1" />
        <div className="flex items-center gap-1">
          <IconBtn label={t("estimates.kb.undo")} disabled={!canUndo || ro} onClick={onUndo}><path d="M9 14 4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3" /></IconBtn>
          <IconBtn label={t("estimates.kb.redo")} disabled={!canRedo || ro} onClick={onRedo}><path d="m15 14 5-5-5-5M20 9H9a5 5 0 0 0 0 10h3" /></IconBtn>
          <span className={clsx("ml-1 min-w-[88px] text-micro", saveBad ? "text-bad-text" : "text-muted")} aria-live="polite">{saveText}</span>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex">
            <button type="button" className="btn-ghost rounded-r-none border-r-0" onClick={() => onPdf(pdfLang, false)}>PDF {pdfLang.toUpperCase()}</button>
            <Menu label={t("estimates.ui.pdfLang")} className="rounded-l-none rounded-r-[10px] border border-line px-2"
              items={[...LANGS.map((l) => ({ label: `PDF ${l.toUpperCase()}`, onClick: () => onPdf(l, false) })), { label: t("estimates.bar.download"), onClick: () => onPdf(pdfLang, true) }]}>
              <span aria-hidden className="text-micro">▾</span>
            </Menu>
          </div>
          <button type="button" className="btn-primary" title={t("estimates.ui.sendHint")} onClick={() => onPdf(pdfLang, true)}>{t("estimates.ui.sendClient")}</button>
          {more.length > 0 && <Menu label={t("estimates.bar.more")} items={more} className="h-10 w-10 border border-line" />}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return <div><div className="text-micro text-muted">{label}</div><div className="text-body tabular-nums">{children}</div></div>;
}

/** A total of the bar that opens a small card to change it. */
function Edit({ label, value, ro, title, children, width = 300, warn }: { label: string; value: string; ro: boolean; title: string; children: ReactNode; width?: number; warn?: boolean }) {
  const btn = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button ref={btn} type="button" aria-haspopup="dialog" aria-expanded={open} title={title} onClick={() => setOpen((v) => !v)}
        className="-mx-1.5 rounded-lg px-1.5 py-0.5 text-left hover:bg-stone focus-visible:outline focus-visible:outline-2 focus-visible:outline-ink">
        <div className="text-micro text-muted">{label} <span aria-hidden>▾</span></div>
        <div className={clsx("text-body tabular-nums underline decoration-dotted decoration-1 underline-offset-4", warn && "text-warn-text")}>{value}</div>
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
      className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-2 hover:bg-stone disabled:opacity-30">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>{children}</svg>
    </button>
  );
}
