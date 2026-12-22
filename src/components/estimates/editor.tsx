"use client";
/**
 * «Расчёт смет» editor: the sheet «Tāme» on the site, cleaner. Header (number, status, date, client card) and one row of client
 * fields → one block per window (the window on the left, a compact table per product on the right, add-actions under it) →
 * «Papildus pakalpojumi» → Piezīmes → «Оплаты» (collapsed, not in the PDF) → a bar always on screen with the totals and PDF.
 * On the right edge: «Помощник» (chat that proposes changes), «Вопросы» (the fill's assumptions, one tap each), «Жалюзи»
 * (supplier price for the active window), «Маржа» (internal cost, owner only).
 *
 * Like a sheet: Tab / Shift+Tab / Enter / arrows move between cells; a click on a row's name (or Shift+Space) selects the row,
 * on «Logs N» the window: Ctrl/⌘+C copies it, Ctrl/⌘+V pastes it next to the selection (a window — after the window), Delete
 * removes it; Ctrl/⌘+Z / Ctrl/⌘+Shift+Z (Ctrl+Y) undo / redo any change (a stack of whole documents). Formulas are not printed
 * under the cells: pointing at a number opens its formula and why (fields.tsx); the formula bar under the head (formula-bar.tsx)
 * shows the selected cell's formula whole and edits it like Excel. Live recalculation with the same pure
 * calculator as the server (src/lib/estimates/calc.ts), autosave with a revision lock.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { api } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import { calcEstimate, findItem, type EstimateResult, type Warning } from "@/lib/estimates/calc";
import { newBlock, newExtra, newPosition } from "@/lib/estimates/blank";
import type { BlockKind, CatalogItem, EstimateDoc, EstimateLang, EstimateRules, EstimateStatus, ExtraInput, LineInput, LineKey, PositionInput } from "@/lib/estimates/types";
import { changedCells, clipText, confirmAll, copyOf, DocHistory, dropQuestion, hasRowDiscount, isEmptyDoc, itemOfBlock, pasteInto, priceInDoc, QUICK_ROWS, questionRow, questionsByRow, removeAt, removeExtra, setFold, syncKinds, warningRow, windowTitle, type Clip, type Question, type Target } from "@/lib/estimates/ui";
import { supplierRulesFor } from "@/lib/suppliers/formula";
import { anwisRulesOf } from "@/lib/suppliers/anwis/formula";
import { syncSupplierTransports, transportBlocked } from "@/lib/suppliers/transport";
import { checkWarnings, pdfBlockers } from "@/lib/estimates/pdf-check";
import { NumCell } from "./fields";
import { FxContext, type FxCtx } from "./fx";
import { BarContext, BarStore, FormulaBar } from "./formula-bar";
import { SupplierDialog, type SupplierApply } from "./supplier-dialog";
import { WindowBlock, KIND_LV } from "./window-block";
import { ExtrasSection } from "./extras";
import { EstimateHeader } from "./header";
import { BottomBar } from "./bar";
import { Rail, QuestionsPanel, MarginPanel, openCount, type PanelId } from "./rail";
import { AssistantPanel, newAssistantDraft, type AssistantDraft } from "./assistant";
import { isImageFile } from "./photo-intake";
import { Icon } from "@/components/ui";
import { ASSISTANT_MAX_IMAGES } from "@/lib/estimates/assistant-types";
import { atEdge, focusCell, gridTarget } from "./grid";
import { Floating, type MenuItem } from "./popover";
import { t } from "@/i18n";
import { useConfirm } from "@/components/ui/confirm";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
type View = { id: string; number: number; status: EstimateStatus; rev: number; orderId: string | null; orderNumber: number | null; quoteId: string | null; contactId?: string | null; doc: EstimateDoc; updatedAt: string; sourceText?: string };
type Saved = { doc: EstimateDoc; rev: number };

/** Learning: the rules the last parse of the description had, and whether there is a description to parse again. */
type Learned = { rules: string[]; hasText: boolean };
const sameDoc = (a: EstimateDoc, b: EstimateDoc) => JSON.stringify(a) === JSON.stringify(b);

export function EstimateEditor({ initial, rules: rules0, catalog: catalog0, canWrite, canCost, canRules = canWrite, requisites, learned: learned0 = { rules: [], hasText: false }, oldRules: oldRules0, pricesChanged = false }: { initial: View; rules: EstimateRules; catalog: CatalogItem[]; canWrite: boolean; canCost: boolean;
  /** «Правило для новых смет…» of a formula card: the owner and the estimators (service.canEditRules). */ canRules?: boolean;
  /** Seller line as printed in the PDF. */ requisites: string; learned?: Learned;
  /** Rows whose system value the current rules would compute differently (why-rules.ts): their card says so. */ oldRules?: string[];
  /** The price list changed since this estimate's prices were taken: «Прайс изменился — обновить?». */ pricesChanged?: boolean }) {
  const router = useRouter();
  const toast = useToast();
  /** Fabrics saved to the price list from this estimate («Сохранить в прайс»): known at once, without a reload. */
  const [addedCat, setAddedCat] = useState<CatalogItem[]>([]);
  const catalog = useMemo(() => (addedCat.length ? [...catalog0, ...addedCat] : catalog0), [catalog0, addedCat]);
  const saveDefault = useCallback(async (key: string, value: number) => {
    try { await api("/api/estimates/catalog", { method: "POST", body: { op: "default", key, value } }); toast.ok(t("estimates.fx.savedDefault")); return true; } catch (e) { toast.error(e); return false; }
  }, [toast]);
  const fxCtx = useMemo<FxCtx>(() => ({ canDefault: canRules, saveDefault }), [canRules, saveDefault]);
  /** The formula bar's selected cell (formula-bar.tsx). */
  const [barStore] = useState(() => new BarStore());
  const [doc, setDocState] = useState<EstimateDoc>(initial.doc);
  /** The estimate's frozen rules (rates, montage, delivery); replaced by «Обновить цены из прайса». */
  const [rules, setRules] = useState<EstimateRules>(rules0);
  // «Обновить цены из прайса» keeps the estimate's own methods: the rows stay «by the rules of the estimate's day»
  const oldRules = useMemo(() => new Set(oldRules0 ?? []), [oldRules0]);
  const [meta, setMeta] = useState({ rev: initial.rev, status: initial.status, orderId: initial.orderId, orderNumber: initial.orderNumber, quoteId: initial.quoteId, contactId: initial.contactId ?? null });
  const metaRef = useRef(meta);
  metaRef.current = meta;
  const [save, setSave] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [conflict, setConflict] = useState(false);
  const [pdfLang, setPdfLang] = useState<EstimateLang>(initial.doc.language);
  const r: EstimateResult = useMemo(() => calcEstimate(doc, rules, catalog), [doc, rules, catalog]);
  const dirty = useRef(false);
  const revRef = useRef(initial.rev);
  const docRef = useRef(doc);
  const root = useRef<HTMLDivElement>(null);
  const ro = !canWrite;

  // ---------------------------------------------------------------- what a recalculation changed: lit for ~3 s, «Отменить» in the toast
  const [flash, setFlash] = useState<Set<string>>(() => new Set());
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hl, setHl] = useState<string | null>(null);
  const hlTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const point = useCallback((row: string | null) => {
    setHl(row);
    if (hlTimer.current) clearTimeout(hlTimer.current);
    if (row) hlTimer.current = setTimeout(() => setHl(null), 3000);
  }, []);
  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); if (hlTimer.current) clearTimeout(hlTimer.current); }, []);

  // ---------------------------------------------------------------- the document, its undo stack and autosave
  const history = useRef(new DocHistory<EstimateDoc>());
  const [, setHistTick] = useState(0);
  const put = useCallback((n: EstimateDoc) => { docRef.current = n; setDocState(n); }, []);
  const transports = useRef<{ anwis: number; zaluzi: number; dextera: number }>({ anwis: 0, zaluzi: 0, dextera: 0 });
  transports.current = { anwis: anwisRulesOf(rules.anwis).transport, zaluzi: supplierRulesFor(rules, "zaluzi").transport, dextera: supplierRulesFor(rules, "dextera").transport };
  /** Every edit: a copy is changed, the supplier transport line and the windows' product kinds follow, one undo step (same `tag` in a row = one step). */
  const update = useCallback((fn: (d: EstimateDoc) => void, tag?: string) => {
    if (!canWrite) return;
    const d = docRef.current;
    const n = structuredClone(d);
    fn(n);
    // owner 15.12: an estimate with blinds of a supplier carries ONE fee line «Transports (<supplier>)» (added with the first, removed with the last)
    syncSupplierTransports(d, n, transports.current);
    if (transportBlocked(d, n, transports.current)) toast.show({ text: t("estuxe.transport.blocked", { n: n.fees.length }), tone: "neutral", ms: 9000 });
    syncKinds(d, n);
    if (sameDoc(d, n)) return;
    history.current.push(d, tag);
    put(n);
    dirty.current = true;
    setSave("dirty"); setHistTick((x) => x + 1);
  }, [canWrite, put, toast]);

  /** The save on its way (a second flush waits for it instead of returning while the server still has the old document). */
  const inflight = useRef<Promise<boolean> | null>(null);
  /** Save now; true — the server has exactly what is on screen (the PDF may be made), false — the save failed (offline, 409). */
  const flush = useCallback(async (): Promise<boolean> => {
    if (inflight.current) await inflight.current;
    if (conflict) return false;
    if (!dirty.current) return true;
    const run = (async () => {
      dirty.current = false;
      setSave("saving");
      try {
        const res = await api<{ estimate: { rev: number; status: EstimateStatus } }>(`/api/estimates/${initial.id}`, { method: "PATCH", body: { doc: docRef.current, rev: revRef.current } });
        revRef.current = res.estimate.rev;
        setMeta((m) => ({ ...m, rev: res.estimate.rev }));
        setSave(dirty.current ? "dirty" : "saved");
        return true;
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 409) setConflict(true);
        dirty.current = true;
        setSave("error");
        toast.error(e);
        return false;
      }
    })();
    inflight.current = run;
    try { return await run; } finally { if (inflight.current === run) inflight.current = null; }
  }, [initial.id, conflict, toast]);

  // autosave 0.8 s after the last change; leaving with unsaved changes asks
  useEffect(() => { if (save !== "dirty") return; const h = setTimeout(() => void flush(), 800); return () => clearTimeout(h); }, [doc, save, flush]);
  // «Панель обновилась → Обновить»: the stale-tab bar asks for a save before it reloads the page
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const onFlush = (e: Event) => { if (dirty.current || inflight.current) (e as CustomEvent<{ wait: (p: Promise<unknown>) => void }>).detail?.wait(flushRef.current()); };
    window.addEventListener("panel:flush", onFlush);
    return () => window.removeEventListener("panel:flush", onFlush);
  }, []);
  useEffect(() => {
    const leave = (e: BeforeUnloadEvent) => { if (dirty.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, []);

  /** Take the server's document and revision (after an action that saved it); `undoable` — the person's action (one undo step). */
  const adopt = useCallback((e: Saved, undoable = false) => {
    if (undoable && !sameDoc(docRef.current, e.doc)) { history.current.push(docRef.current); setHistTick((x) => x + 1); }
    put(e.doc); revRef.current = e.rev; setMeta((m) => ({ ...m, rev: e.rev }));
    dirty.current = false; setSave("saved");
  }, [put]);
  const undo = useCallback(() => {
    const prev = history.current.undo(docRef.current);
    if (!prev) return;
    put(prev); dirty.current = true; setSave("dirty"); setHistTick((x) => x + 1);
  }, [put]);
  const redo = useCallback(() => {
    const next = history.current.redo(docRef.current);
    if (!next) return;
    put(next); dirty.current = true; setSave("dirty"); setHistTick((x) => x + 1);
  }, [put]);

  /**
   * Light up what changed from `before` to the current document for ~3 s and say it with «Отменить» (one undo step). `text` — the
   * toast («Пересчитано: N строк», «Применено N изменений»); null — only the light.
   */
  const flashFrom = useCallback((before: EstimateDoc, text: ((n: number) => string) | null, undoable = true) => {
    const after = docRef.current;
    const ch = changedCells(before, after, calcEstimate(before, rules, catalog), calcEstimate(after, rules, catalog));
    setFlash(ch.cells);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlash(new Set()), 3000);
    if (text && ch.rows) toast.show({ text: text(ch.rows), tone: "neutral", ms: 6000, ...(undoable ? { action: { label: t("estimates.kb.undoShort"), onClick: () => { const prev = history.current.undo(docRef.current); if (prev) { put(prev); dirty.current = true; setSave("dirty"); setHistTick((x) => x + 1); } } } } : {}) });
  }, [rules, catalog, toast, put]);

  /** The document the last assistant apply produced: its «Отменить» undoes it only while nothing was changed after it. */
  const applied = useRef<EstimateDoc | null>(null);
  const undoApply = useCallback(() => {
    if (!applied.current || !sameDoc(docRef.current, applied.current)) return false;
    applied.current = null;
    undo();
    return true;
  }, [undo]);
  const [keysOpen, setKeysOpen] = useState(false);

  /** 409 banner: reload the stored document; the person's unsaved version can be put back on top of it with one click. */
  const reload = async () => {
    const mine = docRef.current;
    try {
      const res = await api<{ estimate: { doc: EstimateDoc; rev: number; status: EstimateStatus; orderId: string | null } }>(`/api/estimates/${initial.id}`);
      adopt(res.estimate); setMeta((m) => ({ ...m, status: res.estimate.status, orderId: res.estimate.orderId }));
      setConflict(false);
      toast.show({ text: t("estimates.ui.reloaded"), tone: "neutral", ms: 15000, action: { label: t("estimates.ui.reapply"), onClick: () => { history.current.push(docRef.current); put(mine); dirty.current = true; setSave("dirty"); } } });
    } catch (e) { toast.error(e); }
  };
  /** «Отметить отправленной» (after a download / share): the status «Отправлена» in one tap. */
  const setStatus = async (st: EstimateStatus) => { const res = await act<{ estimate: { rev: number } }>({ action: "status", status: st }); if (res) { revRef.current = res.estimate.rev; setMeta((m) => ({ ...m, status: st, rev: res.estimate.rev })); } };
  const offerSent = () => {
    if (!canWrite || (metaRef.current.status !== "draft" && metaRef.current.status !== "ready")) return;
    toast.show({ text: t("estpdf.sentAsk"), tone: "neutral", ms: 12000, action: { label: t("estpdf.markSent"), onClick: () => void setStatus("sent") } });
  };
  /** The save failed: no PDF (it would be made from the older stored document), «Повторить» tries the save and the PDF again. */
  const notSaved = (again: () => void) => toast.show({ text: t("estpdf.notSaved"), tone: "bad", ms: 15000, action: { label: t("estpdf.retry"), onClick: again } });
  /** Save first, then open the PDF (it is made from the stored document); when the save fails, nothing is downloaded. */
  const openPdf = async (lang: EstimateLang, download: boolean) => {
    setPdfLang(lang);
    const w = download ? null : window.open("about:blank", "_blank");
    if (!(await flush())) { w?.close(); notSaved(() => void openPdf(lang, download)); return; }
    const url = `/api/estimates/${initial.id}/pdf?lang=${lang}${download ? "&download=1" : ""}`;
    if (w) w.location.href = url; else window.location.href = url;
    if (download) offerSent();
  };
  /** «Поделиться» (a phone): the PDF as a file into WhatsApp / mail. When the browser wants a fresh tap for it, the toast gives one. */
  const sharePdf = async (lang: EstimateLang) => {
    setPdfLang(lang);
    if (!(await flush())) { notSaved(() => void sharePdf(lang)); return; }
    let file: File;
    try {
      const res = await fetch(`/api/estimates/${initial.id}/pdf?lang=${lang}`);
      if (!res.ok) throw new Error(t("estpdf.shareFail"));
      file = new File([await res.blob()], `Tame_${initial.number}_${lang}.pdf`, { type: "application/pdf" });
    } catch (e) { toast.error(e); return; }
    const go = async () => {
      try { await navigator.share({ files: [file], title: `Tāme Nr. ${initial.number}` }); offerSent(); } catch (e) {
        const name = (e as { name?: string }).name;
        if (name === "NotAllowedError") toast.show({ text: t("estpdf.shareReady"), tone: "neutral", ms: 15000, action: { label: t("estpdf.share"), onClick: () => void go() } });
        else if (name !== "AbortError") toast.error(e);
      }
    };
    await go();
  };
  const [canShare, setCanShare] = useState(false);
  useEffect(() => {
    try { setCanShare(typeof navigator.share === "function" && !!navigator.canShare?.({ files: [new File([""], "a.pdf", { type: "application/pdf" })] })); } catch { setCanShare(false); }
  }, []);

  const act = useCallback(async <T,>(body: unknown, ok?: string): Promise<T | null> => {
    await flush();
    try { const res = await api<T>(`/api/estimates/${initial.id}`, { method: "POST", body }); if (ok) toast.ok(ok); return res; } catch (e) { toast.error(e); return null; }
  }, [flush, initial.id, toast]);

  // ---------------------------------------------------------------- «Пересчитать по тексту заново» (the assistant panel offers it)
  const [learned, setLearned] = useState<Learned>(learned0);
  const { ask, dialog: askDialog } = useConfirm();
  const removeEstimate = async () => {
    if (!(await ask({ title: t("estimates.ui.deleteTitle", { number: initial.number }), text: t("estimates.ui.deleteText"), ok: t("estimates.ui.deleteOk"), no: t("estimates.ui.deleteNo"), danger: true }))) return;
    const res = await act<{ estimate: { rev: number } }>({ action: "status", status: "archived" });
    if (res) { toast.ok(t("estimates.ui.deleted")); router.push("/orders/estimates"); }
  };
  const reparse = async () => {
    if (!(await ask({ title: t("common.confirm.reparse.title"), text: t("common.confirm.reparse.text"), ok: t("common.confirm.reparse.ok"), no: t("common.confirm.reparse.no") }))) return;
    await flush();
    try {
      const res = await api<{ estimate: Saved; learned: Learned }>(`/api/estimates/${initial.id}`, { method: "POST", body: { action: "reparse", rev: revRef.current } });
      adopt(res.estimate, true); setLearned(res.learned);
      toast.ok(t("estimates.learn.reparsed"));
    } catch (e) { toast.error(e); }
  };

  // ---------------------------------------------------------------- «Подобрать строки» and the answers to the questions (smart fill on the server)
  const [suggesting, setSuggesting] = useState<string | null>(null);
  /** Hand edits a recount could not carry (their row is gone or means something else now): said, with «Вернуть» = one undo step (audit №5). */
  const handLost = (n: number) => toast.show({ text: t("estimates.ui.handLost", { n }), tone: "neutral", ms: 15000, action: { label: t("estimates.ui.handLostBack"), onClick: undo } });
  const lostRef = useRef(handLost);
  lostRef.current = handLost;
  const suggest = async (positionId: string, choice?: { key: string; item?: number; value: string }) => {
    setSuggesting(positionId);
    await flush();
    try {
      const before = docRef.current;
      const res = await api<{ estimate: Saved; lost?: number }>(`/api/estimates/${initial.id}`, { method: "POST", body: { action: "suggest", positionId, rev: revRef.current, ...(choice ? { choice } : {}) } });
      adopt(res.estimate, true);
      flashFrom(before, (n) => t("estimates.ui.recounted", { n }));
      if (res.lost) handLost(res.lost);
      else if (!choice) toast.ok(t("estimates.ui.suggested"));
    } catch (e) { toast.error(e); } finally { setSuggesting(null); }
  };

  // ---------------------------------------------------------------- the window size is the truth (owner 15.12, смета №437)
  // Platums / Augstums / Karnīze / Logu skaits typed in a window that came from the smart fill: the stored input follows them and
  // the lines are recomputed on the server (hand edits kept), debounced like the autosave. Not an undo step of its own: undoing the
  // size brings the lines of before back too.
  const resizeIds = useRef(new Set<string>());
  const [resizeTick, setResizeTick] = useState(0);
  const [recalc, setRecalc] = useState(false);
  const resizing = useRef(false);
  const markResize = useCallback((id: string) => { resizeIds.current.add(id); setResizeTick((n) => n + 1); }, []);
  const runResize = useCallback(async () => {
    if (resizing.current || conflict) return;
    const ids = [...resizeIds.current].filter((id) => docRef.current.positions.some((p) => p.id === id && p.smart?.input));
    resizeIds.current.clear();
    if (!ids.length) return;
    resizing.current = true; setRecalc(true);
    try {
      for (const id of ids) {
        await flush();
        const mine = JSON.stringify(docRef.current.positions.find((p) => p.id === id));
        const res = await api<{ estimate: Saved; lost?: number }>(`/api/estimates/${initial.id}`, { method: "POST", body: { action: "suggest", positionId: id, rev: revRef.current, resize: true } });
        revRef.current = res.estimate.rev; setMeta((m) => ({ ...m, rev: res.estimate.rev }));
        const before = docRef.current;
        if (!dirty.current) { put(res.estimate.doc); setSave("saved"); flashFrom(before, (n) => t("estimates.ui.recounted", { n })); if (res.lost) lostRef.current(res.lost); continue; }
        // typed meanwhile: only the window that was recomputed from exactly what was sent is replaced; otherwise it is asked again
        const server = res.estimate.doc.positions.find((p) => p.id === id);
        if (server && JSON.stringify(docRef.current.positions.find((p) => p.id === id)) === mine) { put({ ...docRef.current, positions: docRef.current.positions.map((p) => (p.id === id ? server : p)) }); flashFrom(before, (n) => t("estimates.ui.recounted", { n })); if (res.lost) lostRef.current(res.lost); }
        else resizeIds.current.add(id);
      }
    } catch (e) { toast.error(e); } finally {
      resizing.current = false; setRecalc(false);
      if (resizeIds.current.size) setResizeTick((n) => n + 1);
    }
  }, [conflict, flush, initial.id, toast, put, flashFrom]);
  useEffect(() => {
    if (!resizeTick || resizeIds.current.size === 0) return;
    const h = setTimeout(() => void runResize(), 500);
    return () => clearTimeout(h);
  }, [resizeTick, doc, runResize]);

  // ---------------------------------------------------------------- catalog helpers
  const fabrics = useMemo(() => catalog.filter((c) => c.kind === "fabric"), [catalog]);
  const tapes = useMemo(() => catalog.filter((c) => c.kind === "tape"), [catalog]);
  const extrasCat = useMemo(() => catalog.filter((c) => ["service", "rail", "blind", "hardware", "tkalns"].includes(c.kind) && c.price), [catalog]);
  const pickExtra = (e: ExtraInput, name: string) => {
    e.name = name;
    const it = findItem(extrasCat, ["service", "rail", "blind", "hardware", "tkalns"], name);
    if (it && it.name.toLowerCase() === name.trim().toLowerCase()) {
      e.price = it.price ?? e.price; e.unit = it.unit === "m" ? "m" : "gab."; e.rail = it.kind === "rail"; if (it.cost !== null) e.cost = it.cost;
    }
  };
  // owner 13.12: a fabric / tape picked from the list takes its price at once (the metres are already known) — the same as an extra line
  const pickLine = (l: LineInput, kind: "fabric" | "tape", name: string) => {
    l.name = name; l.why = null;
    const it = findItem(kind === "fabric" ? fabrics : tapes, [kind], name);
    // any name the catalog knows (the name itself or an alias such as «Blek 24 col 12») takes its price
    if (it && it.price) { l.price = it.price; l.needs = null; l.snap = null; }
  };
  const warnText = (w: Warning) => {
    const s = ({ no_size: t("estimates.ui.wNoSize"), no_price: t("estimates.ui.wNoPrice"), blinds_min: t("estimates.ui.wBlindsMin", { min: eur(rules.montage.blindsMin) }), delivery_manual: t("estimates.ui.wDelivery"), no_positions: t("estimates.ui.wNoPositions") } as Record<string, string>)[w.code] ?? w.code;
    const pi = w.positionId ? doc.positions.findIndex((p) => p.id === w.positionId) : -1;
    return `${s}${w.text ? `: ${w.text}` : ""}${pi >= 0 ? ` (${windowTitle(pi)})` : ""}`;
  };

  /** «Обновить цены из прайса» (the head button and the «Прайс изменился» note). */
  const [priceNote, setPriceNote] = useState(pricesChanged);
  const refreshPrices = async () => {
    const res = await act<{ estimate: Saved; rules: EstimateRules; changed: number }>({ action: "refresh_prices", rev: revRef.current });
    if (!res) return;
    adopt(res.estimate, true); setRules(res.rules); setPriceNote(false);
    toast.ok(res.changed ? t("estimates.ui.refreshed") : t("estimates.ui.refreshedSame"));
  };

  // ---------------------------------------------------------------- panels, active window, supplier dialog
  const [panel, setPanel] = useState<PanelId | null>(null);
  /** What is typed / attached in the Assistant but not sent: kept when the panel is closed for «Вопросы». */
  const asstDraft = useRef<AssistantDraft>(newAssistantDraft());
  /** Photos dropped on the estimate (or picked in the empty zone) on their way to the assistant. */
  const [incoming, setIncoming] = useState<{ files: File[]; send: boolean } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const toAssistant = (files: FileList | File[] | null | undefined, send: boolean) => {
    const all = [...(files ?? [])];
    const list = all.filter(isImageFile).slice(0, ASSISTANT_MAX_IMAGES);
    if (all.some((f) => !isImageFile(f))) toast.show({ text: t("estuxe.photo.notImage"), tone: "neutral" });
    if (!list.length) return;
    setIncoming({ files: list, send }); setPanel("assistant");
  };
  useEffect(() => { if (canWrite && isEmptyDoc(initial.doc)) setPanel("assistant"); }, [canWrite, initial.doc]);
  const [activePi, setActivePi] = useState(0);
  const [sup, setSup] = useState<{ pi: number; ei: number } | null>(null);
  const applySupplier = (pi: number, ei: number, a: SupplierApply) => update((d) => {
    const x = d.positions[pi];
    if (!x) return;
    const e = ei >= 0 && x.extras[ei] ? x.extras[ei] : newExtra({ qty: 1, unit: "gab." });
    if (ei < 0 || !x.extras[ei]) x.extras.push(e);
    if (!e.name.trim() || ei < 0) e.name = a.name;
    e.variant = a.variant; e.price = a.sell; e.needs = null; e.supplier = a.link; e.why = null;
    if (a.purchase !== null) e.cost = a.purchase;
    if (e.qty === null || e.qty === 0) e.qty = 1;
  });
  const openBlinds = (pi = activePi) => {
    if (!doc.positions.length) { toast.show({ text: t("estimates.win.addFirst"), tone: "neutral" }); return; }
    setSup({ pi: Math.min(pi, doc.positions.length - 1), ei: -1 });
  };

  // ---------------------------------------------------------------- selection, copy / paste, delete
  const [sel, setSel] = useState<Target | null>(null);
  const clip = useRef<{ c: Clip; text: string } | null>(null);
  /** Where a focused cell or handle is: its row → window / block / line / extra. */
  const targetOf = useCallback((el: Element | null): Target | null => {
    const row = (el as HTMLElement | null)?.closest?.("[data-row]")?.getAttribute("data-row") ?? (el as HTMLElement | null)?.getAttribute?.("data-row");
    if (!row) return null;
    const [pid, a, b] = row.split(":");
    const d = docRef.current;
    const pi = d.positions.findIndex((p) => p.id === pid);
    if (pi < 0) return null;
    if (a === "e") { const ei = d.positions[pi].extras.findIndex((e) => e.id === b); return ei >= 0 ? { pi, ei } : { pi }; }
    const bi = d.positions[pi].blocks.findIndex((x) => x.id === a);
    if (bi >= 0 && b) return { pi, bi, key: b as LineKey };
    return { pi };
  }, []);
  const focusTarget = (tg: Target) => requestAnimationFrame(() => {
    const p = docRef.current.positions[tg.pi];
    if (!p) return;
    const q = tg.ei !== undefined ? `[data-row="${p.id}:e:${p.extras[tg.ei]?.id}"]` : tg.bi !== undefined && tg.key ? `[data-row="${p.id}:${p.blocks[tg.bi]?.id}:${tg.key}"]` : null;
    const el = q ? root.current?.querySelector<HTMLElement>(q) : root.current?.querySelector<HTMLElement>(`#win-${p.id} [data-handle]`);
    if (el) focusCell(el); else document.getElementById(`win-${p.id}`)?.scrollIntoView({ block: "nearest" });
  });
  const KIND_OF = (c: Clip) => (c.t === "window" ? t("estimates.kb.kWindow") : c.t === "block" ? t("estimates.kb.kBlock") : t("estimates.kb.kRow"));
  const doCopy = (tg: Target) => {
    const c = copyOf(docRef.current, tg);
    if (!c) return;
    const text = clipText(c);
    clip.current = { c, text };
    void navigator.clipboard?.writeText(text).catch(() => {});
    toast.show({ text: t("estimates.kb.copied", { what: KIND_OF(c) }), tone: "neutral", ms: 3500 });
  };
  const doPaste = (tg: Target | null) => {
    const c = clip.current?.c;
    if (!c || ro) return false;
    let at: Target | null = null;
    update((d) => { at = pasteInto(d, tg ?? { pi: Math.min(activePi, d.positions.length - 1) }, c); });
    if (!at) { toast.show({ text: t("estimates.kb.pasteNo"), tone: "neutral" }); return true; }
    setSel(at); focusTarget(at);
    if (c.t === "window") setActivePi((at as Target).pi);
    return true;
  };
  const doRemove = (tg: Target) => {
    if (ro) return;
    let ok = false;
    update((d) => { ok = removeAt(d, tg); });
    if (!ok) return;
    setSel(null);
    toast.show({ text: t("estimates.kb.removed"), tone: "neutral", action: { label: t("estimates.kb.undoShort"), onClick: undo } });
  };

  // ---------------------------------------------------------------- the keyboard: a sheet
  const newRow = (tg: Target) => {
    const e = newExtra();
    const pi = tg.pi;
    setPos(pi, (x) => { x.extras.splice(tg.ei !== undefined ? tg.ei + 1 : x.extras.length, 0, e); });
    const pid = docRef.current.positions[pi]?.id;
    requestAnimationFrame(() => focusCell(root.current?.querySelector<HTMLElement>(`[data-row="${pid}:e:${e.id}"][data-col="0"]`) ?? null));
  };
  const handlers = useRef({ undo, redo, doCopy, doPaste, doRemove, flush, targetOf, sel, panel, newRow });
  handlers.current = { undo, redo, doCopy, doPaste, doRemove, flush, targetOf, sel, panel, newRow };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = handlers.current;
      if (e.defaultPrevented) return;
      const el = e.target as HTMLElement;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "s") { e.preventDefault(); void h.flush(); return; }
      if (el.closest?.("[data-modal-layer]") || el.closest?.("[data-native-keys]")) return;
      const inEditor = el === document.body || !!root.current?.contains(el) || !!el.closest?.("[data-floating]");
      if (!inEditor) return;
      const field = el.matches?.("input, textarea, select");
      const typing = field && el.dataset.dirty === "1";
      // «?» — the list of keys (not while typing)
      if (e.key === "?" && !field && !mod) { e.preventDefault(); setKeysOpen(true); return; }
      // undo / redo: the editor's, unless a field is being typed in (then the field's own)
      if (mod && !e.altKey && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y") && !typing) {
        e.preventDefault();
        if (field) (el as HTMLInputElement).blur();
        if (e.key.toLowerCase() === "y" || e.shiftKey) h.redo(); else h.undo();
        if (field) requestAnimationFrame(() => { if (document.contains(el)) focusCell(el); });
        return;
      }
      const selected = h.sel;
      // copy the selected row / block / window (a text selection inside a field copies the text, as usual)
      if (mod && e.key.toLowerCase() === "c" && selected && (!field || el.dataset.handle !== undefined)) { e.preventDefault(); h.doCopy(selected); return; }
      if ((e.key === "Delete" || e.key === "Backspace") && selected && (el.dataset.handle !== undefined || el === document.body)) { e.preventDefault(); h.doRemove(selected); return; }
      if (e.key === "Escape" && selected && !typing) { setSel(null); return; }
      if (e.key === "Escape" && h.panel && !field) { setPanel(null); return; }
      // Ctrl/⌘+D on a selected row: a copy of it right under it
      if (mod && e.key.toLowerCase() === "d" && selected && (el.dataset.handle !== undefined || el === document.body) && !ro) {
        e.preventDefault();
        const c = copyOf(docRef.current, selected);
        if (c && c.t !== "line") { let at: Target | null = null; update((d) => { at = pasteInto(d, selected, c); }); if (at) { setSel(at); focusTarget(at); } }
        return;
      }
      if (!el.dataset.row || el.dataset.col === undefined) return;
      // inside the grid
      // Ctrl/⌘+D: the value of the cell above (fill down, as in a sheet); Delete: the cell is cleared (a number goes back to its calculation)
      if (mod && e.key.toLowerCase() === "d" && !ro && el instanceof HTMLInputElement) {
        e.preventDefault();
        const up = root.current ? gridTarget(root.current, el, "up") : null;
        if (up instanceof HTMLInputElement && up.dataset.col === el.dataset.col) { typeInto(el, up.value); el.blur(); requestAnimationFrame(() => { if (document.contains(el)) focusCell(el); }); }
        return;
      }
      if (e.key === "Delete" && !typing && !ro && el instanceof HTMLInputElement && !mod) {
        e.preventDefault();
        typeInto(el, ""); el.blur(); requestAnimationFrame(() => { if (document.contains(el)) focusCell(el); });
        return;
      }
      // Ctrl/⌘+Enter: a new line under this one (an extra row; from a product row — a new row of the window's «Papildus»)
      if (e.key === "Enter" && mod && !ro) { const tg = h.targetOf(el); if (tg) { e.preventDefault(); h.newRow(tg); } return; }
      if (e.key === " " && e.shiftKey) { const tg = h.targetOf(el); if (tg) { e.preventDefault(); setSel(tg); } return; }
      const listOpen = !!(el as HTMLInputElement).list && typing;
      let dir: "next" | "prev" | "up" | "down" | "left" | "right" | null = null;
      if (e.key === "Tab") dir = e.shiftKey ? "prev" : "next";
      else if (e.key === "Enter" && !mod) dir = e.shiftKey ? "up" : "down";
      else if (e.key === "ArrowDown" && !listOpen && !e.altKey) dir = "down";
      else if (e.key === "ArrowUp" && !listOpen && !e.altKey) dir = "up";
      else if (e.key === "ArrowRight" && atEdge(el, "right")) dir = "right";
      else if (e.key === "ArrowLeft" && atEdge(el, "left")) dir = "left";
      if (!dir || !root.current) return;
      const to = gridTarget(root.current, el, dir);
      if (!to) { if (e.key === "Enter") { e.preventDefault(); el.blur(); } return; }
      e.preventDefault();
      focusCell(to);
    };
    // Ctrl/⌘+V with our own copy on the clipboard pastes rows / windows, also when a cell has the focus
    const onPaste = (e: ClipboardEvent) => {
      const h = handlers.current;
      const c = clip.current;
      const el = e.target as HTMLElement;
      if (!c || el.closest?.("[data-modal-layer]") || el.closest?.("[data-native-keys]")) return;
      if (!(el === document.body || root.current?.contains(el))) return;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      const field = el.matches?.("input, textarea") && !el.dataset.handle;
      if (field && text !== c.text) return;
      if (!field && text && text !== c.text) return;
      e.preventDefault();
      h.doPaste(h.sel ?? h.targetOf(el));
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => { window.removeEventListener("keydown", onKey); window.removeEventListener("paste", onPaste); };
  }, []);
  // a click into a cell ends the row selection; a click into empty space too
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const el = e.target as HTMLElement;
      if (!el.closest?.("[data-handle]") && !el.closest?.("[data-floating]") && !el.closest?.('[role="menu"]')) setSel(null);
      // owner 17.12: a click on an empty place hides the formula and brings back the hint (a click on a number selects it again on focus)
      if (!el.closest?.("[data-fx-bar]") && !el.closest?.("[data-fx-card]") && !el.closest?.("[data-floating]") && !el.closest?.('[role="menu"]') && !el.closest?.("[data-bar-sel]")) barStore.clear();
    };
    document.addEventListener("pointerdown", down);
    return () => document.removeEventListener("pointerdown", down);
  }, []);

  // ---------------------------------------------------------------- windows
  const setPos = (pi: number, fn: (p: PositionInput) => void, tag?: string) => update((d) => { if (d.positions[pi]) fn(d.positions[pi]); }, tag);
  const addWindow = () => {
    const p = newPosition({ blocks: [], productType: "" });
    update((d) => { d.positions.push(p); });
    setActivePi(docRef.current.positions.length - 1);
    requestAnimationFrame(() => focusCell(root.current?.querySelector<HTMLElement>(`[data-row="${p.id}:w"][data-col="2"]`) ?? null));
  };
  /** A new row of the window's «Карниз и монтаж» (the section opens), the cursor in its first cell. */
  const addExtra = (pi: number, e = newExtra(), col = 0) => {
    const pid = docRef.current.positions[pi]?.id;
    if (pid) setRailsClosed((s) => { const n = new Set(s); n.delete(pid); return n; });
    setPos(pi, (x) => { x.extras.push(e); });
    requestAnimationFrame(() => focusCell(root.current?.querySelector<HTMLElement>(`[data-row="${pid}:e:${e.id}"][data-col="${col}"]`) ?? null));
  };
  const addRail = (pi: number) => {
    const x = docRef.current.positions[pi];
    const n = Math.max(1, (x?.blocks ?? []).filter((b) => b.kind !== "roman" && b.kind !== "other").length);
    addExtra(pi, newExtra({ name: "Sliedes", variant: "KS, balts", unit: "m", price: 2000, rail: true, auto: { base: "cornice", k: n, add: 0 } }), 3);
  };
  /** «+ строка ▾» of a product table: tiebacks / wall hooks / tassels with the price this estimate already has, else the price list's. */
  const addQuick = (pi: number, i: number) => {
    const q = QUICK_ROWS[i];
    if (!q) { addExtra(pi); return; }
    const known = priceInDoc(docRef.current, q.find);
    const it = known ? null : extrasCat.find((c) => q.find.test(c.name) || (Array.isArray(c.data?.aliases) && (c.data.aliases as unknown[]).some((a) => typeof a === "string" && q.find.test(a))));
    const price = known?.price ?? it?.price ?? 0;
    addExtra(pi, newExtra({ name: q.name, variant: known?.variant ?? "", unit: known?.unit ?? q.unit, qty: q.qty, price, needs: price ? null : "price", ...(it?.cost != null ? { cost: it.cost } : {}) }), price ? 2 : 3);
  };
  /** «рисунок +0,50» at the fabric: the fill counts the block again with the repeat (or without it). */
  const onPattern = (pi: number, bi: number, on: boolean) => {
    const p = docRef.current.positions[pi];
    const item = p ? itemOfBlock(p, bi) : null;
    if (p && item !== null) void suggest(p.id, { key: "patterned", item, value: on ? "1" : "0" });
  };
  /** «Сохранить в прайс»: a fabric the price list has no price for, with the price typed here (owner 16.12: IKS 968A typed every time). */
  const savePrice = async (pi: number, bi: number, name: string, price: number) => {
    const kind = docRef.current.positions[pi]?.blocks[bi]?.kind;
    try {
      const res = await api<{ item: CatalogItem }>("/api/estimates/catalog", { method: "POST", body: { op: "create", kind: "fabric", name, price, data: { blockKind: kind === "tulle" || kind === "blackout" ? kind : "curtain" } } });
      setAddedCat((xs) => [...xs, { id: res.item.id, kind: "fabric", code: res.item.code, name: res.item.name, unit: res.item.unit, price: res.item.price, cost: res.item.cost, data: res.item.data ?? {} }]);
      toast.ok(t("estux.toPrices.done", { name, price: eur(price) }));
    } catch (e) { toast.error(e); }
  };
  const addBlock = (pi: number, k: BlockKind) => {
    const b = newBlock(k, {}, rules);
    setPos(pi, (x) => { x.blocks.push(b); });
    const pid = docRef.current.positions[pi]?.id;
    requestAnimationFrame(() => focusCell(root.current?.querySelector<HTMLElement>(`[data-row="${pid}:${b.id}:fabric"][data-col="1"]`) ?? null));
  };
  const winMenu = (p: PositionInput, pi: number): MenuItem[] => [
    { label: t("estimates.win.rowDiscount"), onClick: () => showDiscount(pi) },
    { label: t("estimates.win.copy"), hint: "Ctrl+C", onClick: () => { setSel({ pi }); doCopy({ pi }); } },
    { label: t("estimates.win.duplicate"), onClick: () => { const c = copyOf(docRef.current, { pi }); if (c) { let at: Target | null = null; update((d) => { at = pasteInto(d, { pi }, c); }); if (at) { setActivePi(pi + 1); focusTarget(at); } } } },
    { label: t("estimates.ui.up"), disabled: pi === 0, onClick: () => update((d) => { const [x] = d.positions.splice(pi, 1); d.positions.splice(pi - 1, 0, x); }) },
    { label: t("estimates.ui.down"), disabled: pi === doc.positions.length - 1, onClick: () => update((d) => { const [x] = d.positions.splice(pi, 1); d.positions.splice(pi + 1, 0, x); }) },
    { label: t("estimates.win.remove"), danger: true, onClick: () => doRemove({ pi }) },
  ];
  const blockMenu = (pi: number, bi: number): MenuItem[] => [
    { label: t("estimates.win.rowDiscount"), onClick: () => showDiscount(pi) },
    { label: t("estimates.win.copyBlock"), hint: "Ctrl+C", onClick: () => { setSel({ pi, bi }); doCopy({ pi, bi }); } },
    { label: t("estimates.win.duplicateBlock"), onClick: () => { const c = copyOf(docRef.current, { pi, bi }); if (c) update((d) => { pasteInto(d, { pi, bi }, c); }); } },
    { label: t("estimates.ui.removeBlock"), danger: true, onClick: () => doRemove({ pi, bi }) },
  ];

  // ---------------------------------------------------------------- questions
  const answer = (q: Question, value: string) => void suggest(q.positionId, { key: q.key, item: q.item, value });
  const keep = (q: Question) => update((d) => dropQuestion(d, q.positionId, q.index));
  const keepAll = () => { let n = 0; update((d) => { n = confirmAll(d); }); if (n) toast.show({ text: t("estimates.q.keptAll", { n }), tone: "neutral", action: { label: t("estimates.kb.undoShort"), onClick: undo } }); };
  /** Scroll to the question's row (its window opens), light it up; `edit` — the cursor into its quantity cell. */
  const showQuestion = (q: Question, edit = false) => showRow(q.positionId, questionRow(docRef.current, q), edit ? ["2", "3"] : null);
  /** A calculation warning («Важно»): its line, or the bar (delivery) / the top (no windows). */
  const showWarning = (w: Warning) => {
    if (!w.positionId) { (root.current?.querySelector<HTMLElement>("[data-bar]") ?? root.current)?.scrollIntoView({ block: "center", behavior: "smooth" }); return; }
    showRow(w.positionId, (w as Warning & { row?: string }).row ?? warningRow(docRef.current, w), null);
  };
  /** Scroll to a row of a window (it opens), light it up; `cols` — the cursor into the first of these cells there is. */
  const showRow = (positionId: string, row: string | null, cols: string[] | null) => {
    const pi = docRef.current.positions.findIndex((p) => p.id === positionId);
    if (pi < 0) return;
    setActivePi(pi);
    setCollapsed((s) => { if (!s.has(positionId)) return s; const n = new Set(s); n.delete(positionId); return n; });
    if (row?.includes(":e:") || row?.endsWith(":m")) setRailsClosed((s) => { const n = new Set(s); n.delete(positionId); return n; });
    point(row);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = row ? root.current?.querySelector<HTMLElement>(`[data-line-row="${row}"]`) ?? root.current?.querySelector<HTMLElement>(`[data-row="${row}"]`) : null;
      (el ?? document.getElementById(`win-${positionId}`))?.scrollIntoView({ block: "center", behavior: "smooth" });
      if (cols && row) {
        const cells = [...(root.current?.querySelectorAll<HTMLElement>(`[data-row="${row}"]`) ?? [])];
        focusCell(cols.map((c) => cells.find((x) => x.dataset.col === c)).find(Boolean) ?? cells[0] ?? null);
      }
    }));
  };
  const [qFocus, setQFocus] = useState<string | null>(null);
  const openQuestions = (row: string | null = null) => { setQFocus(row); setPanel("questions"); };

  // ---------------------------------------------------------------- windows open / closed, «Карниз и монтаж» open / closed, the «Atlaide» column
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [railsClosed, setRailsClosed] = useState<Set<string>>(() => new Set());
  const [discOn, setDiscOn] = useState<Set<string>>(() => new Set());
  const showDiscount = (pi: number) => {
    const p = docRef.current.positions[pi];
    if (!p) return;
    setDiscOn((s) => new Set(s).add(p.id));
    requestAnimationFrame(() => focusCell(root.current?.querySelector<HTMLElement>(`#win-${p.id} [data-col="4"]`) ?? null));
  };
  const toggle = (set: React.Dispatch<React.SetStateAction<Set<string>>>, id: string, on: boolean) => set((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });

  /** «Сборка»: a suggested block asks the fill again (metres, tape, sewing follow); a typed block takes the ratio itself. */
  const onFold = (pi: number, bi: number, v: number | null) => {
    const p = docRef.current.positions[pi];
    if (!p) return;
    const item = itemOfBlock(p, bi);
    if (item !== null) { void suggest(p.id, { key: "ratio", item, value: v === null ? "" : String(v) }); return; }
    const before = docRef.current;
    setPos(pi, (x) => { if (x.blocks[bi]) setFold(x.blocks[bi], v, rules); });
    flashFrom(before, null);
  };

  const autoKindAll = r.productType;
  const saveText = recalc ? t("estimates.ui.recalc") : save === "saving" ? t("estimates.ui.saving") : save === "dirty" ? t("estimates.ui.unsaved") : save === "error" ? t("estimates.ui.saveError") : t("estimates.ui.saved");
  const more: MenuItem[] = [
    ...(canWrite ? [{ label: t("estimates.ui.duplicate"), onClick: async () => { const res = await act<{ estimate: { id: string } }>({ action: "duplicate" }, t("estimates.ui.duplicated")); if (res) router.push(`/orders/estimates/${res.estimate.id}`); } }] : []),
    ...(canWrite && meta.orderId ? [{ label: t("estimates.ui.toQuote"), onClick: async () => { const res = await act<{ quoteId: string; orderId: string }>({ action: "to_quote" }, t("estimates.ui.toQuoteDone")); if (res) router.push(`/orders/${res.orderId}/quote?v=${res.quoteId}`); } }] : []),
    ...(canWrite && initial.sourceText && learned.hasText ? [{ label: t("estimates.learn.reparse"), onClick: () => void reparse() }] : []),
    { label: t("estimates.kb.help"), hint: "?", onClick: () => setKeysOpen(true) },
  ];
  const winWarn = (p: PositionInput) => { const w = r.warnings.find((x) => x.positionId === p.id && x.code === "no_size"); return w ? t("estimates.ui.wNoSize") : null; };
  const nQuestions = openCount(doc, r);
  const qRows = useMemo(() => questionsByRow(doc), [doc]);
  // one list of warnings for the panel, the badge and the PDF check: «нет цены» for every printed row (pdf-check.ts)
  const checked = useMemo(() => checkWarnings(doc, r), [doc, r]);
  const rc = useMemo<EstimateResult>(() => ({ ...r, warnings: checked }), [r, checked]);
  const allCollapsed = doc.positions.length > 0 && doc.positions.every((p) => collapsed.has(p.id));
  const empty = isEmptyDoc(doc);
  const paid = r.paid;

  return (
    <FxContext.Provider value={fxCtx}>
    <BarContext.Provider value={barStore}>
    <div ref={root} className="relative space-y-4 pr-[76px] max-sm:pr-0 max-sm:pb-14" data-est-root=""
      {...(canWrite ? {
        onDragOver: (e: React.DragEvent) => { if ([...e.dataTransfer.types].includes("Files")) { e.preventDefault(); setDragOver(true); } },
        onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); },
        onDrop: (e: React.DragEvent) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDragOver(false); toAssistant(e.dataTransfer.files, false); } },
      } : {})}>
      {askDialog}
      {dragOver && <div className="pointer-events-none fixed inset-0 z-[70] flex items-center justify-center bg-ink/30" data-drop-overlay=""><span className="rounded-2xl bg-white px-6 py-4 text-body font-semibold shadow-pop">{t("estimates.photo.dropAny")}</span></div>}
      <datalist id="est-fabrics">{fabrics.map((f) => <option key={f.id} value={f.name}>{f.price ? eur(f.price) : ""}</option>)}</datalist>
      <datalist id="est-tapes">{tapes.map((f) => <option key={f.id} value={f.name}>{f.price ? eur(f.price) : ""}</option>)}</datalist>
      <datalist id="est-extras">{extrasCat.map((f) => <option key={f.id} value={f.name}>{f.price ? `${eur(f.price)} / ${f.unit}` : ""}</option>)}</datalist>
      <datalist id="est-rooms">{["Virtuve", "Guļamistaba", "Viesistaba", "Dzīvojamā istaba", "Bērnu istaba", "Kabinets", "Gaitenis"].map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="est-products">{["Aizkari", "Žalūzijas", "Romiešu aizkari", "Aizkari, žalūzijas", "Aizkari, romiešu aizkari", "Rullo žalūzijas"].map((x) => <option key={x} value={x} />)}</datalist>

      {initial.sourceText && (() => {
        const empty = doc.positions.filter((p) => r.warnings.some((x) => x.positionId === p.id && x.code === "no_size")).length;
        const bad = canWrite && doc.positions.length > 0 && empty * 2 >= doc.positions.length;
        return (
          <div className="space-y-2" data-source-text="">
            {bad && (
              <div role="alert" className="card border-bad/40 bg-bad/5 p-3 text-small" data-parse-empty="">
                {t("estimates.src.empty", { empty, total: doc.positions.length })}
                {learned.hasText && <button type="button" className="btn-ghost ml-2" onClick={() => void reparse()}>{t("estimates.learn.reparse")}</button>}
              </div>
            )}
            <details className="rounded-2xl border border-line bg-white px-4 py-2 text-small" open={bad}>
              <summary className="cursor-pointer text-muted">{t("estimates.src.title")}</summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words font-sans text-ink" data-source-pre="">{initial.sourceText}</pre>
              <button type="button" className="btn-quiet mt-1" onClick={() => { void navigator.clipboard?.writeText(initial.sourceText ?? "").then(() => toast.ok(t("estimates.src.copied"))).catch(() => undefined); }}>{t("estimates.src.copy")}</button>
            </details>
          </div>
        );
      })()}

      {conflict && (
        <div role="alert" className="card border-bad/40 bg-bad/5 p-3 text-small">
          {t("estimates.ui.conflict")} <button type="button" className="btn-ghost ml-2" onClick={() => void reload()}>{t("estimates.ui.reload")}</button>
        </div>
      )}

      <EstimateHeader number={initial.number} status={meta.status} doc={doc} ro={ro} autoKind={autoKindAll} contactId={meta.contactId} orderId={meta.orderId} orderNumber={meta.orderNumber} requisites={requisites}
        setDoc={update} act={act}
        onStatus={(st) => setStatus(st)}
        onRefresh={() => void refreshPrices()}
        onDelete={() => void removeEstimate()}
        onOrder={(o, e) => { setMeta((m) => ({ ...m, ...o })); if (e) adopt(e); }}
        onClient={(id, e) => { setMeta((m) => ({ ...m, contactId: id })); if (e) adopt(e); }} />

      {priceNote && canWrite && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-2xl border border-warn/40 bg-warn/10 px-4 py-2.5 text-small" data-price-note="">
          <span className="flex-1 text-warn-text">{t("estuxe.prices.changed")}</span>
          <button type="button" className="btn-primary min-h-10" onClick={() => void refreshPrices()}>{t("estuxe.prices.update")}</button>
          <button type="button" className="btn-ghost min-h-10" onClick={() => setPriceNote(false)}>{t("estuxe.prices.notNow")}</button>
        </div>
      )}

      {/* ---------------- the formula bar: pinned under the top bar, the selected cell's formula whole */}
      {doc.positions.length > 0 && <FormulaBar store={barStore} />}

      {empty && canWrite && <EmptyPhotoZone onFiles={(f) => toAssistant(f, true)} />}
      {/* ---------------- the windows */}
      {doc.positions.map((p, pi) => (
        <WindowBlock key={p.id} p={p} pi={pi} pr={r.positions[pi]} ro={ro} rules={rules} oldRules={oldRules} active={pi === activePi && doc.positions.length > 1} sel={sel} recalc={recalc}
          montageOn={doc.montageMode === "with"} collapsed={collapsed.has(p.id)} onCollapse={(v) => toggle(setCollapsed, p.id, v)}
          set={(fn, tag) => setPos(pi, fn, tag)} onResize={() => markResize(p.id)} pickLine={pickLine} pickExtra={pickExtra} menu={winMenu(p, pi)}
          select={(tg) => setSel(tg)} onActivate={() => { if (activePi !== pi) setActivePi(pi); }}
          addQuick={(i) => addQuick(pi, i)} addExtra={(rail) => (rail ? addRail(pi) : addExtra(pi))} addBlock={(k) => addBlock(pi, k)} addBlind={() => openBlinds(pi)} onSuggest={() => void suggest(p.id)} openSupplier={(ei) => setSup({ pi, ei })}
          removeExtra={(ei) => doRemove({ pi, ei })} blockMenu={(bi) => blockMenu(pi, bi)} onFold={(bi, v) => onFold(pi, bi, v)} warn={winWarn(p)}
          showDisc={discOn.has(p.id) || hasRowDiscount(r.positions[pi], p)} extrasOpen={!railsClosed.has(p.id)} onExtrasOpen={(v) => toggle(setRailsClosed, p.id, !v)}
          flash={flash} hl={hl} qRows={qRows} onQuestions={(row) => openQuestions(row)} busy={suggesting === p.id}
          catalog={catalog} onPattern={(bi, on) => onPattern(pi, bi, on)} onSavePrice={canWrite ? (bi, name, price) => void savePrice(pi, bi, name, price) : undefined} />
      ))}
      {doc.positions.length === 0 && !canWrite && (
        <div className="rounded-2xl border border-dashed border-line bg-white px-6 py-10 text-center">
          <p className="text-body font-semibold">{t("estimates.win.noneTitle")}</p>
          <p className="mt-1 text-small text-muted">{t("estimates.win.noneHint")}</p>
        </div>
      )}
      {(canWrite || doc.positions.length > 1) && (
        <div className="flex flex-wrap items-center gap-2">
          {canWrite && <button type="button" className="btn-ghost" onClick={addWindow}>+ {t("estimates.win.add")}</button>}
          {doc.positions.length > 1 && (
            <button type="button" className="btn-quiet" data-collapse-all="" onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(doc.positions.map((p) => p.id)))}>
              {allCollapsed ? t("estimates.win.expandAll") : t("estimates.win.collapseAll")}
            </button>
          )}
        </div>
      )}

      {doc.positions.length > 0 && <ExtrasSection doc={doc} ro={ro} setDoc={update} />}

      {/* ---------------- Piezīmes (printed in the PDF) */}
      <section className="rounded-2xl border border-line bg-white px-4 py-3">
        <label htmlFor="est-notes" className="text-body font-semibold">Piezīmes</label>
        <span className="ml-2 text-small text-muted">{t("estimates.notes.hint")}</span>
        <NotesArea value={doc.notes} disabled={ro} onChange={(v) => update((d) => { d.notes = v; })} />
      </section>

      {/* ---------------- payments: for the office only, never in the client's PDF */}
      <details className="group rounded-2xl border border-line bg-white" open={false}>
        <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3">
          <span className="text-body font-semibold">{t("estimates.pay.title")}</span>
          <span className="text-small text-muted tabular-nums">{t("estimates.pay.sum", { paid: eur(paid), left: eur(r.balance) })}</span>
          <span className="flex-1" />
          <span className="text-micro text-muted">{t("estimates.pay.notInPdf")}</span>
          <span aria-hidden className="text-muted transition-transform group-open:rotate-180">▾</span>
        </summary>
        <div className="overflow-x-auto px-4 pb-3">
          <table className="w-full min-w-[520px] text-small">
            <thead><tr className="text-left text-micro text-muted"><th className="py-1 font-medium">#</th><th className="font-medium">{t("estimates.ui.payLabel")}</th><th className="font-medium">Datums</th><th className="text-right font-medium">Summa, €</th><th className="text-right font-medium">Atlikums, €</th></tr></thead>
            <tbody>
              {doc.payments.map((p, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-1 pr-2 text-muted">{i + 1}.</td>
                  <td className="pr-2"><input aria-label={t("estimates.ui.payLabel")} disabled={ro} value={p.label} onChange={(e) => update((d) => { d.payments[i].label = e.target.value; }, `pay-label-${i}`)} className="w-full rounded-md border border-transparent px-2 py-1 text-small hover:border-line focus:border-ink focus:outline-none" /></td>
                  <td className="pr-2"><input type="date" aria-label="Datums" className="rounded-md border border-transparent px-2 py-1 text-small hover:border-line focus:border-ink focus:outline-none" disabled={ro} value={p.date} onChange={(e) => update((d) => { d.payments[i].date = e.target.value; })} /></td>
                  <td className="w-32 pr-2"><NumCell label="Summa" money disabled={ro} value={p.amount} onChange={(v) => update((d) => { d.payments[i].amount = v; })} /></td>
                  <td className="w-32 text-right tabular-nums">{p.amount ? eur(r.payments[i]?.balance ?? 0) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {canWrite && doc.payments.length < 6 && <button type="button" className="btn-quiet mt-1" onClick={() => update((d) => { d.payments.push({ label: "", date: "", amount: null }); })}>+ {t("estimates.pay.add")}</button>}
          {canWrite && doc.payments.length >= 6 && <p className="mt-1 text-small text-muted" data-limit="payments">{t("estuxe.pay.max", { n: 6 })}</p>}
        </div>
      </details>

      <BottomBar doc={doc} r={r} rules={rules} ro={ro} setDoc={update} saveText={saveText} saveBad={save === "error"}
        canUndo={history.current.canUndo} canRedo={history.current.canRedo} onUndo={undo} onRedo={redo}
        pdfLang={pdfLang} onPdf={(l, dl) => { if (docRef.current.language !== l) update((d) => { d.language = l; }); void openPdf(l, dl); }} more={more} open={nQuestions} onCheck={() => openQuestions()}
        blockers={pdfBlockers(checked)} warnText={warnText} onShowRow={(w) => { if (w.positionId) showRow(w.positionId, w.row ?? null, ["3"]); }}
        onShare={canShare ? (l) => void sharePdf(l) : undefined} />

      <Rail panel={panel} onPanel={setPanel} onBlinds={() => openBlinds()} questions={nQuestions} canCost={canCost} canWrite={canWrite} />
      {panel === "assistant" && canWrite && (
        <AssistantPanel draft={asstDraft.current} estimateId={initial.id} empty={empty} canRules={canRules} onClose={() => setPanel(null)} getRev={() => revRef.current} flush={async () => { await flush(); }}
          onApplied={(e, pr) => {
            const before = docRef.current;
            adopt(e, true); applied.current = e.doc;
            const n = pr.changes.filter((c) => c.field !== t("estimates.assistant.f.sum")).length;
            flashFrom(before, null);
            toast.show({ text: t("estimates.asst.appliedToast", { n }), tone: "ok", ms: 8000, action: { label: t("estimates.kb.undoShort"), onClick: () => void undoApply() } });
          }}
          onUndoApply={undoApply}
          onStale={async () => { try { const res = await api<{ estimate: Saved }>(`/api/estimates/${initial.id}`); adopt(res.estimate); setConflict(false); } catch (e) { toast.error(e); } }}
          learned={learned} onReparse={() => void reparse()} incoming={incoming} onIncomingTaken={() => setIncoming(null)} />
      )}
      {panel === "questions" && (
        <QuestionsPanel doc={doc} r={rc} ro={ro} busy={suggesting} onClose={() => setPanel(null)} onAnswer={answer} onKeep={keep} onKeepAll={keepAll}
          onShow={(q) => showQuestion(q)} onEdit={(q) => showQuestion(q, true)} onShowWarning={showWarning} warnText={warnText} focus={qFocus} />
      )}
      {panel === "margin" && canCost && (
        <MarginPanel doc={doc} r={r} ro={ro} onClose={() => setPanel(null)} setCostOther={(v) => update((d) => { d.costOther = v; })} />
      )}
      {sup !== null && doc.positions[sup.pi] && (() => {
        const p = doc.positions[sup.pi];
        return (
          <SupplierDialog open onClose={() => setSup(null)} link={sup.ei >= 0 ? p.extras[sup.ei]?.supplier ?? null : null} w={p.width ?? p.cornice} h={p.height}
            rules={{ zaluzi: supplierRulesFor(rules, "zaluzi"), dextera: supplierRulesFor(rules, "dextera") }} anwis={anwisRulesOf(rules.anwis)} formulas={rules.formulas} canCost={canCost}
            onApply={(a) => { applySupplier(sup.pi, sup.ei, a); setSup(null); }} />
        );
      })()}
      {keysOpen && <KeysHelp onClose={() => setKeysOpen(false)} />}
      <span className="sr-only" aria-live="polite">{sel ? t("estimates.kb.selected", { what: sel.ei !== undefined ? t("estimates.kb.kRow") : sel.key ? t("estimates.kb.kRow") : sel.bi !== undefined ? KIND_LV[doc.positions[sel.pi]?.blocks[sel.bi]?.kind ?? "other"] : windowTitle(sel.pi) }) : ""}</span>
    </div>
    </BarContext.Provider>
    </FxContext.Provider>
  );
}

/** A value typed into a cell as if by hand (React sees an input event): Ctrl/⌘+D and Delete of the grid. */
function typeInto(el: HTMLInputElement, v: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
  setter?.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The empty estimate: a big zone «Перетащите фото эскиза или нажмите, чтобы сфотографировать» (a phone offers camera or gallery); the photos go to the assistant at once. */
export function EmptyPhotoZone({ onFiles }: { onFiles: (f: FileList | File[]) => void }) {
  const [over, setOver] = useState(false);
  return (
    <label data-empty-drop="" onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(false); onFiles(e.dataTransfer.files); }}
      className={`flex cursor-pointer flex-col items-center rounded-2xl border-2 border-dashed px-6 py-10 text-center ${over ? "border-primary bg-primary/5" : "border-line bg-white hover:border-ink"}`}>
      <input type="file" accept="image/*,.heic,.heif" multiple className="sr-only" onChange={(e) => { if (e.target.files?.length) onFiles(e.target.files); e.target.value = ""; }} />
      <Icon name="camera" className="h-8 w-8 text-ink-2" />
      <span className="mt-2 text-body font-semibold">{t("estimates.photo.dropEmpty")}</span>
      <span className="mt-1 text-small text-muted">{t("estimates.photo.dropEmptySub")}</span>
    </label>
  );
}

/** Controlled notes: follows the document (assistant, reload) while not being typed in; commits on leaving the field. One line, grows with the text. */
function NotesArea({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (!focused.current) setText(value); }, [value]);
  useEffect(() => { const a = area.current; if (a) { a.style.height = "auto"; a.style.height = `${Math.min(400, a.scrollHeight + 2)}px`; } }, [text]);
  return <textarea ref={area} id="est-notes" rows={1} className={clsx("input mt-2 min-h-[38px] resize-none overflow-hidden")} disabled={disabled} value={text} placeholder={t("estimates.notes.placeholder")} onFocus={() => { focused.current = true; }}
    onChange={(e) => { e.currentTarget.dataset.dirty = "1"; setText(e.target.value); }}
    onBlur={(e) => { focused.current = false; delete e.currentTarget.dataset.dirty; if (text !== value) onChange(text); }} />;
}

/** «Клавиши»: every key of the editor (also on «?» when not typing). */
function KeysHelp({ onClose }: { onClose: () => void }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const rows: [string, string][] = [
    ["Tab / Shift+Tab", t("estimates.keys.tab")], ["Enter / Shift+Enter, ↑ ↓", t("estimates.keys.enter")], ["← →", t("estimates.keys.arrows")],
    ["Ctrl/⌘+Enter", t("estimates.keys.newRow")], ["Ctrl/⌘+D", t("estimates.keys.fillDown")], ["Delete", t("estimates.keys.clear")],
    ["=2,4*2+0,3", t("estimates.keys.formula")], ["Shift+Space", t("estimates.keys.selectRow")], ["Ctrl/⌘+C · Ctrl/⌘+V", t("estimates.keys.copy")],
    ["Delete", t("estimates.keys.remove")], ["Ctrl/⌘+Z · Ctrl/⌘+Shift+Z", t("estimates.keys.undo")], ["Ctrl/⌘+S", t("estimates.keys.save")], ["Esc", t("estimates.keys.esc")], ["?", t("estimates.keys.help")],
  ];
  return (
    <>
      <span ref={anchor} aria-hidden className="fixed left-1/2 top-1/3" />
      <Floating anchor={anchor} open onClose={onClose} width={520} label={t("estimates.kb.help")}>
        <div className="mb-2 flex items-center gap-2">
          <b className="flex-1 text-body">{t("estimates.kb.help")}</b>
          <button type="button" autoFocus aria-label={t("estimates.rail.close")} onClick={onClose} className="flex h-9 w-9 items-center justify-center rounded-full text-h text-muted hover:bg-stone hover:text-ink">×</button>
        </div>
        <table className="w-full text-small" data-keys="">
          <tbody>{rows.map(([k, v], i) => <tr key={i} className="border-t border-line"><td className="whitespace-nowrap py-1.5 pr-3 font-mono text-micro text-ink">{k}</td><td className="py-1.5 text-ink-2">{v}</td></tr>)}</tbody>
        </table>
      </Floating>
    </>
  );
}
