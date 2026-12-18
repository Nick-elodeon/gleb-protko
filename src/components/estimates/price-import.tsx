"use client";
/**
 * «Загрузить прайс (PDF / фото)»: one button (and a drop anywhere on the page; on a phone the picker offers gallery / camera / files).
 * The files are read, then the window «Проверьте перед добавлением» shows what was found — nothing is in the price until «Добавить».
 * New lines are ticked by default, price changes of rows that already exist are a separate explicit tick (off). «Отменить» after the
 * add returns the price as it was (rows nobody edited since). Saved estimates are never touched.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import clsx from "clsx";
import { Dialog } from "@/components/ui/dialog";
import { Icon } from "@/components/ui";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import type { CatalogRow } from "@/lib/estimates/service";
import { BLOCK_KINDS } from "@/lib/estimates/types";
import {
  GROUPS, groupOf, kindsOfGroup, matchCatalog, priceStatus, euroToCents,
  type ApplyRow, type ImportGroup, type ImportKind, type ImportRow, type PriceType,
} from "@/lib/estimates/price-import-core";
import { t } from "@/i18n";

type Read = { rows: ImportRow[]; files: { name: string; ok: boolean; rows: number; error: string | null }[]; priceType: PriceType; truncated: boolean; notes: string[]; canCost: boolean };
type Line = ImportRow & { on: boolean; upd: boolean; priceText: string };
type Applied = { created: { id: string; stamp: string }[]; updated: { id: string; stamp: string; before: { price: number | null; cost: number | null; active: boolean; origin: string } }[]; skipped: { name: string; why: string }[]; items: CatalogRow[] };
type Phase = { s: "idle" } | { s: "reading"; n: number } | { s: "error"; text: string } | { s: "review"; read: Read } | { s: "saving" } | { s: "done"; a: Applied };

const GROUP_LABEL = (g: ImportGroup) => ({ fabric: t("estimates.prices.tFabric"), tape: t("estimates.prices.tTape"), service: t("estimates.prices.tService"), tkalns: "Tkalns" })[g];
const KIND_LABEL = (k: ImportKind) => ({ fabric: t("estimates.prices.tFabric"), tape: t("estimates.prices.tTape"), service: t("estimates.prices.kService"), rail: t("estimates.prices.kRail"), blind: t("estimates.prices.kBlind"), hardware: t("estimates.prices.kHardware"), tkalns: "Tkalns" })[k];
const BLOCK_LABEL = (k: (typeof BLOCK_KINDS)[number]) => ({ tulle: t("estimates.ui.kindTulle"), curtain: t("estimates.ui.kindCurtain"), blackout: t("estimates.ui.kindBlackout"), roman: t("estimates.ui.kindRoman"), other: t("estimates.ui.kindOther") })[k];
const eur = (c: number | null | undefined) => (c === null || c === undefined ? "—" : fmtMoney(c, { decimals: "always" }));
const parseEuro = (s: string): number | null => { const v = s.replace(/[\s  €]/g, "").replace(",", "."); if (!v) return null; const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null; };
const euroText = (n: number | null) => (n === null ? "" : String(n).replace(".", ","));
const isFileDrag = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
const OK_FILE = (f: File) => /^image\//.test(f.type) || f.type === "application/pdf" || /\.(pdf|jpe?g|png|webp|heic|heif)$/i.test(f.name);

export function PriceImport({ items, canCost, onItems }: { items: CatalogRow[]; canCost: boolean; onItems: (rows: CatalogRow[]) => void }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const [phase, setPhase] = useState<Phase>({ s: "idle" });
  const [over, setOver] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [type, setType] = useState<PriceType>("sell");
  const [group, setGroup] = useState<ImportGroup>("fabric");
  const [undone, setUndone] = useState<{ removed: number; restored: number; kept: number } | null>(null);
  const busy = phase.s === "reading" || phase.s === "saving";

  const send = useCallback(async (list: File[]) => {
    const files = list.filter(OK_FILE);
    if (!files.length) { setPhase({ s: "error", text: t("estprice.err.wrongType") }); return; }
    const ctl = new AbortController();
    abort.current = ctl;
    setPhase({ s: "reading", n: files.length }); setUndone(null);
    try {
      const fd = new FormData();
      for (const f of files) fd.append("file", f);
      const r = await api<Read>("/api/estimates/catalog/import", { method: "POST", body: fd, signal: ctl.signal });
      const pt: PriceType = r.canCost ? r.priceType : "sell";
      setType(pt);
      setLines(r.rows.map((x) => ({ ...x, on: true, upd: false, priceText: euroText(x.price) })));
      const first = GROUPS.find((g) => r.rows.some((x) => groupOf(x.kind) === g)) ?? "fabric";
      setGroup(first);
      setPhase({ s: "review", read: r });
    } catch (e) {
      if (ctl.signal.aborted) { setPhase({ s: "idle" }); return; }
      setPhase({ s: "error", text: e instanceof Error ? e.message : t("estprice.err.aiFailed") });
    }
  }, []);

  // A drop anywhere on the page: the whole screen is the target.
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => { if (isFileDrag(e)) { depth++; setOver(true); } };
    const overH = (e: DragEvent) => { if (isFileDrag(e)) e.preventDefault(); };
    const leave = (e: DragEvent) => { if (isFileDrag(e) && --depth <= 0) { depth = 0; setOver(false); } };
    const drop = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault(); depth = 0; setOver(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) void send(files);
    };
    document.addEventListener("dragenter", enter); document.addEventListener("dragover", overH); document.addEventListener("dragleave", leave); document.addEventListener("drop", drop);
    return () => { document.removeEventListener("dragenter", enter); document.removeEventListener("dragover", overH); document.removeEventListener("dragleave", leave); document.removeEventListener("drop", drop); };
  }, [send]);

  // «найдено» against the catalog as it is now; recomputed only when a name / kind / spelling changes, never when a price is typed.
  const sig = lines.map((l) => `${l.kind}|${l.name}|${l.aliases.join(",")}|${l.variant ?? ""}`).join("\n");
  const matches = useMemo(() => lines.map((l) => matchCatalog(l, items)), [sig, items]); // eslint-disable-line react-hooks/exhaustive-deps
  const view = lines.map((l, i) => {
    const m = matches[i];
    const priced = { ...l, price: parseEuro(l.priceText) };
    return { l, i, m, price: priced.price, st: priceStatus(priced, m, type) };
  });
  const counts = (g: ImportGroup) => view.filter((v) => groupOf(v.l.kind) === g).length;
  const set = (i: number, p: Partial<Line>) => setLines((xs) => xs.map((x, j) => (j === i ? { ...x, ...p } : x)));

  const creates = view.filter((v) => !v.m && v.l.on);
  const updates = view.filter((v) => v.m && v.l.upd && v.st.status === "changed");
  const total = creates.length + updates.length;
  const newCount = view.filter((v) => !v.m).length;
  const hereCount = view.filter((v) => v.m).length;
  const changedCount = view.filter((v) => v.m && v.st.status === "changed").length;

  const apply = async () => {
    const rows: ApplyRow[] = [
      ...creates.map((v): ApplyRow => ({
        action: "create", kind: v.l.kind, name: v.l.name.trim(), aliases: v.l.aliases, unit: v.l.unit, blockKind: v.l.blockKind, rollWidth: v.l.rollWidth, rollHeight: v.l.rollHeight, section: v.l.section, variant: v.l.variant,
        price: type === "sell" ? euroToCents(v.price) : null, cost: type === "cost" && canCost ? euroToCents(v.price) : null,
      })),
      ...updates.map((v): ApplyRow => ({ action: "update", id: v.m!.id, ...(type === "sell" ? { price: euroToCents(v.price) } : { cost: euroToCents(v.price) }) })),
    ].filter((r) => r.action === "update" || r.name);
    setPhase({ s: "saving" });
    try {
      const a = await api<Applied>("/api/estimates/catalog/import", { method: "PUT", body: { op: "apply", rows } });
      onItems(a.items);
      setPhase({ s: "done", a });
    } catch (e) { toast.error(e); setPhase((p) => (p.s === "saving" ? { s: "review", read: lastRead.current! } : p)); }
  };
  const lastRead = useRef<Read | null>(null);
  if (phase.s === "review") lastRead.current = phase.read;

  const undo = async (a: Applied) => {
    try {
      const r = await api<{ removed: number; restored: number; kept: number; items: CatalogRow[] }>("/api/estimates/catalog/import", { method: "PUT", body: { op: "undo", created: a.created, updated: a.updated } });
      onItems(r.items); setUndone({ removed: r.removed, restored: r.restored, kept: r.kept });
    } catch (e) { toast.error(e); }
  };

  const close = () => { abort.current?.abort(); setPhase({ s: "idle" }); setLines([]); setUndone(null); };
  const review = phase.s === "review" ? phase.read : phase.s === "saving" ? lastRead.current : null;

  return (
    <>
      <input ref={input} type="file" multiple accept="application/pdf,image/*,.pdf,.heic,.heif" className="sr-only" tabIndex={-1} data-price-input=""
        onChange={(e) => { const f = [...(e.target.files ?? [])]; e.target.value = ""; if (f.length) void send(f); }} />
      <button type="button" className="btn-ghost min-h-10" disabled={busy} onClick={() => input.current?.click()} data-price-import="">
        <Icon name="note" className="h-4 w-4" />{t("estprice.button")}
      </button>

      {over && (
        <div className="pointer-events-none fixed inset-0 z-dialog flex items-center justify-center bg-ink/30 p-6" data-price-drop="">
          <div className="rounded-2xl border-2 border-dashed border-primary bg-white px-8 py-6 text-center text-h font-semibold">{t("estprice.drop")}</div>
        </div>
      )}

      <Dialog open={phase.s === "reading"} onClose={close} title={t("estprice.reading.title")} size="sm"
        footer={<button type="button" className="btn-ghost min-h-10" onClick={close}>{t("estprice.cancel")}</button>}>
        <p className="text-small text-muted" role="status">{t("estprice.reading.text", { n: phase.s === "reading" ? phase.n : 0 })}</p>
        <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-stone"><div className="h-full w-1/3 animate-pulse rounded-full bg-primary" /></div>
      </Dialog>

      <Dialog open={phase.s === "error"} onClose={close} title={t("estprice.error.title")} size="sm"
        footer={<><button type="button" className="btn-ghost min-h-10" onClick={close}>{t("estprice.close")}</button><button type="button" className="btn-primary min-h-10" onClick={() => { setPhase({ s: "idle" }); input.current?.click(); }}>{t("estprice.error.again")}</button></>}>
        <p className="text-body" role="alert">{phase.s === "error" ? phase.text : ""}</p>
        <p className="mt-2 text-small text-muted">{t("estprice.error.hint")}</p>
      </Dialog>

      <Dialog open={!!review} onClose={close} persistent={phase.s === "saving"} title={t("estprice.review.title")} className="!max-w-5xl"
        description={review ? t("estprice.review.sub", { n: lines.length, a: newCount, b: hereCount }) : undefined}
        footer={review ? (
          <>
            <span className="mr-auto self-center text-micro text-muted">{t("estprice.review.history")}</span>
            <button type="button" className="btn-ghost min-h-10" disabled={phase.s === "saving"} onClick={close}>{t("estprice.cancel")}</button>
            <button type="button" className="btn-primary min-h-10" disabled={!total || phase.s === "saving"} onClick={() => void apply()} data-price-apply="">
              {phase.s === "saving" ? t("estprice.saving") : t("estprice.review.add", { n: total })}
            </button>
          </>
        ) : undefined}>
        {review && (
          <div className="space-y-3">
            {review.files.some((f) => !f.ok) && (
              <ul className="space-y-1 rounded-xl border border-bad/40 bg-bad/5 p-3 text-small" role="alert">
                {review.files.filter((f) => !f.ok).map((f) => <li key={f.name}>{f.error}</li>)}
              </ul>
            )}
            {(review.notes.length > 0 || review.truncated) && (
              <ul className="space-y-1 rounded-xl border border-line bg-stone/60 p-3 text-small">
                {review.truncated && <li>{t("estprice.review.truncated")}</li>}
                {review.notes.map((n) => <li key={n}>{n}</li>)}
              </ul>
            )}
            {canCost && (
              <div className="flex flex-wrap items-center gap-2 text-small">
                <span className="font-semibold">{t("estprice.review.priceIs")}</span>
                {(["sell", "cost"] as const).map((k) => (
                  <button key={k} type="button" aria-pressed={type === k} onClick={() => setType(k)}
                    className={clsx("chip-btn rounded-full border px-3 py-1", type === k ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone")}>
                    {k === "sell" ? t("estprice.review.sell") : t("estprice.review.cost")}
                  </button>
                ))}
                <span className="text-micro text-muted">{type === "cost" ? t("estprice.review.costHint") : t("estprice.review.sellHint")}</span>
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              {GROUPS.filter((g) => counts(g) > 0).map((g) => (
                <button key={g} type="button" aria-pressed={group === g} onClick={() => setGroup(g)}
                  className={clsx("chip-btn rounded-full border px-3 py-1 text-small", group === g ? "border-ink bg-ink text-white" : "border-line bg-white hover:bg-stone")}>{GROUP_LABEL(g)} · {counts(g)}</button>
              ))}
            </div>
            {changedCount > 0 && (
              <label className="flex items-center gap-2 text-small">
                <input type="checkbox" checked={view.filter((v) => v.m && v.st.status === "changed").every((v) => v.l.upd)}
                  onChange={(e) => setLines((xs) => xs.map((x, i) => (matches[i] && priceStatus({ price: parseEuro(x.priceText) }, matches[i], type).status === "changed" ? { ...x, upd: e.target.checked } : x)))} />
                {t("estprice.review.updAll", { n: changedCount })}
              </label>
            )}
            <div className="card overflow-x-auto">
              <table className="w-full min-w-[820px] text-small">
                <thead>
                  <tr className="text-left text-micro text-muted">
                    <th className="w-8 px-2 py-1" /><th className="px-2 py-1 font-semibold">{t("estimates.prices.name")}</th><th className="px-2 py-1 font-semibold">{t("estprice.review.status")}</th>
                    <th className="px-2 py-1 text-right font-semibold">{type === "cost" ? t("estimates.prices.purchase") : t("estimates.prices.sell")}, €</th>
                    {group === "fabric" && <><th className="px-2 py-1 font-semibold">{t("estimates.prices.kind")}</th><th className="px-2 py-1 text-right font-semibold">{t("estimates.prices.rollWidth")}</th></>}
                    {group === "service" && <th className="px-2 py-1 font-semibold">{t("estimates.prices.group")}</th>}
                    <th className="px-2 py-1 font-semibold">{t("estimates.prices.aliases")}</th>
                  </tr>
                </thead>
                <tbody>
                  {view.filter((v) => groupOf(v.l.kind) === group).map((v) => {
                    const { l, i, m, st } = v;
                    return (
                      <tr key={l.key} className={clsx("border-t border-line align-top", m && "bg-stone/40")} data-import-row={m ? "exists" : "new"}>
                        <td className="px-2 py-1.5">
                          {m ? <span className="text-muted" aria-hidden>—</span>
                            : <input type="checkbox" aria-label={`${t("estprice.review.add1")}: ${l.name}`} checked={l.on} onChange={(e) => set(i, { on: e.target.checked })} />}
                        </td>
                        <td className="min-w-[200px] px-2 py-1">
                          <input className="w-full rounded-md border border-field-line bg-white px-2 py-1" aria-label={t("estimates.prices.name")} value={l.name} onChange={(e) => set(i, { name: e.target.value })} />
                          {l.variant && <span className="text-micro text-muted">{l.variant}</span>}
                        </td>
                        <td className="min-w-[190px] px-2 py-1.5">
                          {!m ? <span className="rounded-full bg-ok/10 px-2 py-0.5 text-micro font-semibold text-ok-text">{t("estprice.review.new")}</span> : (
                            <div className="space-y-1">
                              <span className="block text-micro text-muted">{t("estprice.review.exists")}: {m.name}{m.active ? "" : ` · ${t("estprice.review.removed")}`}</span>
                              {st.status === "same" && <span className="text-micro">{t("estprice.review.same")}</span>}
                              {st.status === "noprice" && <span className="text-micro text-muted">{t("estprice.review.noPrice")}</span>}
                              {st.status === "changed" && (
                                <label className="flex items-start gap-1.5 text-micro">
                                  <input type="checkbox" className="mt-0.5" checked={l.upd} onChange={(e) => set(i, { upd: e.target.checked })} aria-label={`${t("estprice.review.updOne")}: ${l.name}`} />
                                  <span><b className="tabular-nums">{eur(st.was)} → {eur(euroToCents(v.price))}</b><br />{t("estprice.review.updOne")}</span>
                                </label>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="w-28 px-2 py-1">
                          <input inputMode="decimal" className="w-full rounded-md border border-field-line bg-white px-2 py-1 text-right tabular-nums" aria-label={t("estimates.prices.price")} placeholder="—" value={l.priceText} onChange={(e) => set(i, { priceText: e.target.value })} />
                          {l.warn === "price" && <span className="block text-micro text-bad-text">{t("estprice.review.priceNotInText")}</span>}
                          {l.price === null && l.priceText.trim() === "" && !l.warn && <span className="block text-micro text-muted">{t("estprice.review.noPriceInFile")}</span>}
                        </td>
                        {group === "fabric" && (
                          <>
                            <td className="w-32 px-2 py-1">
                              <select className="w-full rounded-md border border-field-line bg-white px-1 py-1" aria-label={t("estimates.prices.kind")} value={l.blockKind ?? ""} onChange={(e) => set(i, { blockKind: (e.target.value || null) as Line["blockKind"] })}>
                                <option value="">{t("estprice.review.unknown")}</option>
                                {BLOCK_KINDS.map((k) => <option key={k} value={k}>{BLOCK_LABEL(k)}</option>)}
                              </select>
                            </td>
                            <td className="w-20 px-2 py-1 text-right tabular-nums">{l.rollWidth ? String(l.rollWidth).replace(".", ",") : "—"}</td>
                          </>
                        )}
                        {group === "service" && (
                          <td className="w-36 px-2 py-1">
                            <select className="w-full rounded-md border border-field-line bg-white px-1 py-1" aria-label={t("estimates.prices.group")} value={l.kind} onChange={(e) => set(i, { kind: e.target.value as ImportKind })}>
                              {kindsOfGroup("service").map((k) => <option key={k} value={k}>{KIND_LABEL(k)}</option>)}
                            </select>
                          </td>
                        )}
                        <td className="min-w-[160px] px-2 py-1">
                          <input className="w-full rounded-md border border-field-line bg-white px-2 py-1" aria-label={t("estimates.prices.aliases")} value={l.aliases.join(", ")}
                            onChange={(e) => set(i, { aliases: e.target.value.split(",").map((s) => s.trim()).filter(Boolean).slice(0, 12) })} />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {total > 0 && updates.length > 0 && <p className="text-small text-muted">{t("estprice.review.willUpdate", { n: updates.length })}</p>}
          </div>
        )}
      </Dialog>

      <Dialog open={phase.s === "done"} onClose={close} title={undone ? t("estprice.done.undoneTitle") : t("estprice.done.title")} size="sm"
        footer={phase.s === "done" ? (
          <>
            {!undone && <button type="button" className="btn-ghost min-h-10" onClick={() => void undo(phase.a)} data-price-undo="">{t("estprice.done.undo")}</button>}
            <button type="button" className="btn-primary min-h-10" onClick={close}>{t("estprice.close")}</button>
          </>
        ) : undefined}>
        {phase.s === "done" && (
          <div className="space-y-2 text-body" role="status">
            {undone ? (
              <p>{t("estprice.done.undoneText", { a: undone.removed, b: undone.restored })}{undone.kept ? ` ${t("estprice.done.kept", { n: undone.kept })}` : ""}</p>
            ) : (
              <>
                <p>{t("estprice.done.text", { a: phase.a.created.length, b: phase.a.updated.length })}</p>
                {phase.a.skipped.length > 0 && <p className="text-small text-muted">{t("estprice.done.skipped", { n: phase.a.skipped.length })}</p>}
              </>
            )}
            <p className="text-small text-muted">{t("estprice.review.history")}</p>
          </div>
        )}
      </Dialog>
    </>
  );
}
