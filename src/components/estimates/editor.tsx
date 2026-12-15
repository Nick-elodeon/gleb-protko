"use client";
/**
 * «Расчёт смет» editor: the sheet «Tāme» on the site. Same blocks and order as the sheet: header → «Pasūtījuma parametri» →
 * «Detalizēti parametri» (positions with curtain blocks and «Papildus pakalpojumi», montage) → transport, notes, delivery /
 * montage choice → prepayment schedule → internal «Pašizmaksas aprēķins». Live recalculation with the same pure calculator as
 * the server (src/lib/estimates/calc.ts), autosave with a revision lock, a sticky totals bar with «PDF», duplicate, КП.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import clsx from "clsx";
import { useToast } from "@/components/ui/toast";
import { Icon, Pill } from "@/components/ui";
import { api, errorMessage } from "@/lib/api-client";
import { fmtMoney } from "@/lib/money";
import { calcEstimate, findItem, type EstimateResult } from "@/lib/estimates/calc";
import { clonePosition, newBlock, newExtra, newPosition } from "@/lib/estimates/blank";
import { BLOCK_KINDS, type BlockKind, type CatalogItem, type EstimateDoc, type EstimateLang, type EstimateRules, type EstimateStatus, type ExtraInput, type LineKey, type LineInput, type PositionInput } from "@/lib/estimates/types";
import { NumCell, TextCell } from "./fields";
import { FxContext, type FxCtx } from "./fx";
import { originalFx } from "@/lib/estimates/formula";
import { Why } from "./why";
import { SupplierDialog, looksLikeBlind, sourceText, type SupplierApply } from "./supplier-dialog";
import { supplierRulesFor } from "@/lib/suppliers/formula";
import { anwisRulesOf } from "@/lib/suppliers/anwis/formula";
import { syncSupplierTransports } from "@/lib/suppliers/transport";
import { t } from "@/i18n";

const eur = (c: number) => fmtMoney(c, { decimals: "always" });
type View = { id: string; number: number; status: EstimateStatus; rev: number; orderId: string | null; orderNumber: number | null; quoteId: string | null; doc: EstimateDoc; updatedAt: string };

const KIND_LABEL = (k: BlockKind) => ({ tulle: t("estimates.ui.kindTulle"), curtain: t("estimates.ui.kindCurtain"), blackout: t("estimates.ui.kindBlackout"), roman: t("estimates.ui.kindRoman"), other: t("estimates.ui.kindOther") })[k];
const LINE_LABEL: Record<LineKey, string> = { fabric: "Audums", work: "Darbs", tape: "Lenta", hooks: "Furnitūra" };
const STATUS_LABEL = (s: EstimateStatus) => ({ draft: t("estimates.ui.stDraft"), ready: t("estimates.ui.stReady"), sent: t("estimates.ui.stSent"), accepted: t("estimates.ui.stAccepted"), archived: t("estimates.ui.stArchived") })[s];
const STATUS_TONE: Record<EstimateStatus, "neutral" | "info" | "ok" | "warn"> = { draft: "neutral", ready: "info", sent: "info", accepted: "ok", archived: "warn" };
const LANGS: EstimateLang[] = ["lv", "ru", "en"];

/** Learning: the rules the last parse of the description had, and whether there is a description to parse again. */
type Learned = { rules: string[]; hasText: boolean };

export function EstimateEditor({ initial, rules: rules0, catalog, canWrite, canCost, requisites, learned: learned0 = { rules: [], hasText: false } }: { initial: View; rules: EstimateRules; catalog: CatalogItem[]; canWrite: boolean; canCost: boolean; /** Seller line as printed in the PDF. */ requisites: string; learned?: Learned }) {
  const router = useRouter();
  const toast = useToast();
  // «ƒ Показать формулы»: remembered in this browser
  const [showFx, setShowFx] = useState(false);
  useEffect(() => { try { setShowFx(localStorage.getItem("est-fx") === "1"); } catch { /* private mode */ } }, []);
  const toggleFx = () => setShowFx((v) => { try { localStorage.setItem("est-fx", v ? "0" : "1"); } catch { /* private mode */ } return !v; });
  const saveDefault = useCallback(async (key: string, value: number) => {
    try { await api("/api/estimates/catalog", { method: "POST", body: { op: "default", key, value } }); toast.ok(t("estimates.fx.savedDefault")); return true; } catch (e) { toast.error(e); return false; }
  }, [toast]);
  const fxCtx = useMemo<FxCtx>(() => ({ show: showFx, canDefault: canWrite, saveDefault }), [showFx, canWrite, saveDefault]);
  const [doc, setDoc] = useState<EstimateDoc>(initial.doc);
  /** The estimate's frozen rules (rates, montage, delivery); replaced by «Обновить цены из прайса». */
  const [rules, setRules] = useState<EstimateRules>(rules0);
  const [meta, setMeta] = useState({ rev: initial.rev, status: initial.status, orderId: initial.orderId, orderNumber: initial.orderNumber, quoteId: initial.quoteId });
  const [save, setSave] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [conflict, setConflict] = useState(false);
  const [pdfLang, setPdfLang] = useState<EstimateLang>(initial.doc.language);
  const r: EstimateResult = useMemo(() => calcEstimate(doc, rules, catalog), [doc, rules, catalog]);
  const dirty = useRef(false);
  const revRef = useRef(initial.rev);
  const docRef = useRef(doc);
  docRef.current = doc;

  const transports = useRef<{ anwis: number; zaluzi: number; dextera: number }>({ anwis: 0, zaluzi: 0, dextera: 0 });
  transports.current = { anwis: anwisRulesOf(rules.anwis).transport, zaluzi: supplierRulesFor(rules, "zaluzi").transport, dextera: supplierRulesFor(rules, "dextera").transport };
  const update = useCallback((fn: (d: EstimateDoc) => void) => {
    if (!canWrite) return;
    // owner 15.12: an estimate with blinds of a supplier carries ONE fee line «Transports (<supplier>)» (added with the first, removed with the last)
    setDoc((d) => { const n = structuredClone(d); fn(n); syncSupplierTransports(d, n, transports.current); return n; });
    dirty.current = true;
    setSave("dirty");
  }, [canWrite]);

  const flush = useCallback(async () => {
    if (!dirty.current || conflict) return;
    dirty.current = false;
    setSave("saving");
    try {
      const res = await api<{ estimate: { rev: number; status: EstimateStatus } }>(`/api/estimates/${initial.id}`, { method: "PATCH", body: { doc: docRef.current, rev: revRef.current } });
      revRef.current = res.estimate.rev;
      setMeta((m) => ({ ...m, rev: res.estimate.rev }));
      setSave(dirty.current ? "dirty" : "saved");
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (status === 409) setConflict(true);
      dirty.current = true;
      setSave("error");
      toast.error(e);
    }
  }, [initial.id, conflict, toast]);

  // autosave 0.8 s after the last change; Ctrl/⌘+S saves now; leaving with unsaved changes asks
  useEffect(() => { if (save !== "dirty") return; const h = setTimeout(() => void flush(), 800); return () => clearTimeout(h); }, [doc, save, flush]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") { e.preventDefault(); void flush(); } };
    const leave = (e: BeforeUnloadEvent) => { if (dirty.current) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("keydown", key); window.addEventListener("beforeunload", leave);
    return () => { window.removeEventListener("keydown", key); window.removeEventListener("beforeunload", leave); };
  }, [flush]);

  /** Take the server's document and revision (after an action that saved it). */
  const adopt = (e: { doc: EstimateDoc; rev: number }) => {
    setDoc(e.doc); revRef.current = e.rev; setMeta((m) => ({ ...m, rev: e.rev }));
    dirty.current = false; setSave("saved");
  };
  /** 409 banner: reload the stored document; the person's unsaved version can be put back on top of it with one click. */
  const reload = async () => {
    const mine = docRef.current;
    try {
      const res = await api<{ estimate: { doc: EstimateDoc; rev: number; status: EstimateStatus; orderId: string | null } }>(`/api/estimates/${initial.id}`);
      adopt(res.estimate); setMeta((m) => ({ ...m, status: res.estimate.status, orderId: res.estimate.orderId }));
      setConflict(false);
      toast.show({ text: t("estimates.ui.reloaded"), tone: "neutral", ms: 15000, action: { label: t("estimates.ui.reapply"), onClick: () => { setDoc(mine); dirty.current = true; setSave("dirty"); } } });
    } catch (e) { toast.error(e); }
  };
  /** Save first, then open the PDF (it is made from the stored document). */
  const openPdf = async (download: boolean) => {
    const w = download ? null : window.open("about:blank", "_blank");
    await flush();
    const url = `/api/estimates/${initial.id}/pdf?lang=${pdfLang}${download ? "&download=1" : ""}`;
    if (w) w.location.href = url; else window.location.href = url;
  };

  const act = async <T,>(body: unknown, ok?: string): Promise<T | null> => {
    await flush();
    try { const res = await api<T>(`/api/estimates/${initial.id}`, { method: "POST", body }); if (ok) toast.ok(ok); return res; } catch (e) { toast.error(e); return null; }
  };

  // ---------------------------------------------------------------- fill from text
  const [fillText, setFillText] = useState("");
  const [fillMode, setFillMode] = useState<"append" | "replace">(doc.positions.length && doc.positions.some((p) => p.width) ? "append" : "replace");
  const [filling, setFilling] = useState(false);
  const fill = async () => {
    if (fillText.trim().length < 3) return;
    setFilling(true);
    await flush();
    try {
      const res = await api<{ estimate: { doc: EstimateDoc; rev: number }; parse: { mode: string; reasonText: string | null; positions: number }; learned?: Learned }>(`/api/estimates/${initial.id}`, { method: "POST", body: { action: "parse", text: fillText, mode: fillMode, rev: revRef.current } });
      setDoc(res.estimate.doc); revRef.current = res.estimate.rev; setMeta((m) => ({ ...m, rev: res.estimate.rev }));
      if (res.learned) { setLearned(res.learned); setTaught(null); }
      dirty.current = false; setSave("saved"); setFillText("");
      if (res.parse.mode === "simple") toast.show({ text: `${res.parse.reasonText ?? ""} ${t("estimates.ui.simpleFilled", { n: res.parse.positions })}`.trim(), tone: "neutral", ms: 9000 });
      else toast.ok(t("estimates.ui.filled", { n: res.parse.positions }));
    } catch (e) { toast.error(e); } finally { setFilling(false); }
  };

  // ---------------------------------------------------------------- learning: «Что не так?» → a rule at once; «Пересчитать по тексту заново»
  const [learned, setLearned] = useState<Learned>(learned0);
  const [taught, setTaught] = useState<{ rule: string; reparsed: boolean; offer: boolean } | null>(null);
  const [teaching, setTeaching] = useState(false);
  const teach = async (text: string): Promise<boolean> => {
    setTeaching(true);
    await flush();
    try {
      const res = await api<{ lesson: { rule: string }; reparsed: boolean; canReparse: boolean; estimate: { doc: EstimateDoc; rev: number } | null; learned: Learned }>(`/api/estimates/${initial.id}`, { method: "POST", body: { action: "teach", text, rev: revRef.current } });
      if (res.estimate) adopt(res.estimate);
      setLearned(res.learned);
      setTaught({ rule: res.lesson.rule, reparsed: res.reparsed, offer: !res.reparsed && res.canReparse });
      return true;
    } catch (e) { toast.error(e); return false; } finally { setTeaching(false); }
  };
  const reparse = async () => {
    if (!window.confirm(t("estimates.learn.reparseConfirm"))) return;
    setTeaching(true);
    await flush();
    try {
      const res = await api<{ estimate: { doc: EstimateDoc; rev: number }; learned: Learned }>(`/api/estimates/${initial.id}`, { method: "POST", body: { action: "reparse", rev: revRef.current } });
      adopt(res.estimate); setLearned(res.learned);
      setTaught((x) => (x ? { ...x, reparsed: true, offer: false } : x));
      toast.ok(t("estimates.learn.reparsed"));
    } catch (e) { toast.error(e); } finally { setTeaching(false); }
  };

  // ---------------------------------------------------------------- «Подобрать строки» and assumption chips (smart fill on the server)
  const [suggesting, setSuggesting] = useState<string | null>(null);
  const suggest = async (positionId: string, choice?: { key: string; item?: number; value: string }) => {
    setSuggesting(positionId);
    await flush();
    try {
      const res = await api<{ estimate: { doc: EstimateDoc; rev: number } }>(`/api/estimates/${initial.id}`, { method: "POST", body: { action: "suggest", positionId, rev: revRef.current, ...(choice ? { choice } : {}) } });
      setDoc(res.estimate.doc); revRef.current = res.estimate.rev; setMeta((m) => ({ ...m, rev: res.estimate.rev }));
      dirty.current = false; setSave("saved");
      if (!choice) toast.ok(t("estimates.ui.suggested"));
    } catch (e) { toast.error(e); } finally { setSuggesting(null); }
  };

  // ---------------------------------------------------------------- the window size is the truth (owner 15.12, смета №437)
  // «Loga platums / augstums», «Karniz, m», «Logu skaits» typed in a position that came from the smart fill: the stored input follows
  // them and the lines are recomputed on the server (hand edits kept), debounced like the autosave.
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
        const res = await api<{ estimate: { doc: EstimateDoc; rev: number } }>(`/api/estimates/${initial.id}`, { method: "POST", body: { action: "suggest", positionId: id, rev: revRef.current, resize: true } });
        revRef.current = res.estimate.rev; setMeta((m) => ({ ...m, rev: res.estimate.rev }));
        if (!dirty.current) { setDoc(res.estimate.doc); setSave("saved"); continue; }
        // typed meanwhile: only the position that was recomputed from exactly what was sent is replaced; otherwise it is asked again
        const server = res.estimate.doc.positions.find((p) => p.id === id);
        if (server && JSON.stringify(docRef.current.positions.find((p) => p.id === id)) === mine) setDoc((d) => ({ ...d, positions: d.positions.map((p) => (p.id === id ? server : p)) }));
        else resizeIds.current.add(id);
      }
    } catch (e) { toast.error(e); } finally {
      resizing.current = false; setRecalc(false);
      if (resizeIds.current.size) setResizeTick((n) => n + 1);
    }
  }, [conflict, flush, initial.id, toast]);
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
  const warnText = (code: string) => ({ no_size: t("estimates.ui.wNoSize"), no_price: t("estimates.ui.wNoPrice"), blinds_min: t("estimates.ui.wBlindsMin", { min: eur(rules.montage.blindsMin) }), delivery_manual: t("estimates.ui.wDelivery"), no_positions: t("estimates.ui.wNoPositions") } as Record<string, string>)[code] ?? code;

  const ro = !canWrite;
  const H = ({ children }: { children: React.ReactNode }) => <h2 className="text-h text-ink">{children}</h2>;

  return (
    <FxContext.Provider value={fxCtx}>
    <div className="space-y-4">
      <datalist id="est-fabrics">{fabrics.map((f) => <option key={f.id} value={f.name}>{f.price ? eur(f.price) : ""}</option>)}</datalist>
      <datalist id="est-tapes">{tapes.map((f) => <option key={f.id} value={f.name}>{f.price ? eur(f.price) : ""}</option>)}</datalist>
      <datalist id="est-extras">{extrasCat.map((f) => <option key={f.id} value={f.name}>{f.price ? `${eur(f.price)} / ${f.unit}` : ""}</option>)}</datalist>
      <datalist id="est-rooms">{["Virtuve", "Guļamistaba", "Viesistaba", "Dzīvojamā istaba", "Bērnu istaba", "Kabinets", "Gaitenis"].map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="est-products">{["Aizkari", "Žalūzijas", "Romiešu aizkari", "Aizkari, žalūzijas", "Rullo žalūzijas"].map((x) => <option key={x} value={x} />)}</datalist>

      {conflict && (
        <div role="alert" className="card border-bad/40 bg-bad/5 p-3 text-small">
          {t("estimates.ui.conflict")} <button type="button" className="btn-ghost ml-2" onClick={() => void reload()}>{t("estimates.ui.reload")}</button>
        </div>
      )}

      {/* ---------------- header: requisites, Nr., date, client, order (rows 1–8 of «Tāme») */}
      <section className="card p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-micro text-muted">{requisites}</div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-h">
              <span>Pasūtījuma specifikācija Nr. {doc.number}</span>
              <Pill tone={STATUS_TONE[meta.status]}>{STATUS_LABEL(meta.status)}</Pill>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-small text-muted">{t("estimates.ui.date")}
              <input type="date" className="input ml-2 inline-block w-auto py-1" disabled={ro} value={doc.date} onChange={(e) => update((d) => { d.date = e.target.value; })} />
            </label>
            <select aria-label={t("estimates.ui.status")} className="input w-auto py-1" disabled={ro} value={meta.status}
              onChange={async (e) => { const st = e.target.value as EstimateStatus; const res = await act<{ estimate: { rev: number } }>({ action: "status", status: st }); if (res) { revRef.current = res.estimate.rev; setMeta((m) => ({ ...m, status: st, rev: res.estimate.rev })); } }}>
              {(["draft", "ready", "sent", "accepted", "archived"] as EstimateStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL(s)}</option>)}
            </select>
            {canWrite && (
              <button type="button" className="btn-quiet" title={t("estimates.ui.refreshHint")} onClick={async () => {
                await flush();
                const res = await act<{ estimate: { doc: EstimateDoc; rev: number }; rules: EstimateRules; changed: number }>({ action: "refresh_prices", rev: revRef.current });
                if (!res) return;
                setDoc(res.estimate.doc); setRules(res.rules); revRef.current = res.estimate.rev; setMeta((m) => ({ ...m, rev: res.estimate.rev }));
                dirty.current = false; setSave("saved");
                toast.ok(res.changed ? t("estimates.ui.refreshed") : t("estimates.ui.refreshedSame"));
              }}>↻ {t("estimates.ui.refresh")}</button>
            )}
            <button type="button" className="btn-quiet" aria-pressed={showFx} title={t("estimates.fx.showHint")} onClick={toggleFx}>{showFx ? t("estimates.fx.hide") : t("estimates.fx.show")}</button>
            <select aria-label={t("estimates.ui.language")} className="input w-auto py-1" disabled={ro} value={doc.language} onChange={(e) => { const l = e.target.value as EstimateLang; update((d) => { d.language = l; }); setPdfLang(l); }}>
              {LANGS.map((l) => <option key={l} value={l}>{l.toUpperCase()}</option>)}
            </select>
          </div>
        </div>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Field label="Pasūtītājs (V., Uzv.)"><TextCell label={t("estimates.ui.client")} disabled={ro} value={doc.client.name} onChange={(v) => update((d) => { d.client.name = v; })} /></Field>
            <Field label="Adrese"><TextCell label={t("estimates.ui.address")} disabled={ro} value={doc.client.address} onChange={(v) => update((d) => { d.client.address = v; })} /></Field>
            <Field label="Telefona numurs"><TextCell label={t("estimates.ui.phone")} disabled={ro} value={doc.client.phone} onChange={(v) => update((d) => { d.client.phone = v; })} /></Field>
          </div>
          <div className="space-y-2">
            <Field label="Pasūtījuma numurs"><TextCell label={t("estimates.ui.orderNo")} disabled={ro} value={doc.orderNo} onChange={(v) => update((d) => { d.orderNo = v; })} /></Field>
            <Field label="Pasūtījuma datums"><input type="date" aria-label={t("estimates.ui.orderDate")} className="input py-1" disabled={ro} value={doc.orderDate} onChange={(e) => update((d) => { d.orderDate = e.target.value; })} /></Field>
            <Field label="Priekšlaicīga pasūtījuma izpilde"><TextCell label={t("estimates.ui.early")} disabled={ro} value={doc.early} onChange={(v) => update((d) => { d.early = v; })} /></Field>
          </div>
        </div>
        <OrderLink estimateId={initial.id} orderId={meta.orderId} orderNumber={meta.orderNumber} disabled={ro} onLinked={(o, e) => { setMeta((m) => ({ ...m, ...o })); if (e) adopt(e); }} act={act} />
      </section>

      {/* ---------------- fill from a description */}
      {canWrite && (
        <section className="card p-4">
          <H>{t("estimates.ui.fillTitle")}</H>
          <p className="mt-1 text-small text-muted">{t("estimates.ui.fillHint")}</p>
          <textarea className="input mt-2 min-h-[84px]" value={fillText} placeholder={t("estimates.ui.fillPlaceholder")} onChange={(e) => setFillText(e.target.value)}
            onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") void fill(); }} />
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <button type="button" className="btn-primary" disabled={filling || fillText.trim().length < 3} onClick={() => void fill()}>
              <Icon name="spark" className="h-4 w-4" />{filling ? t("estimates.ui.filling") : t("estimates.ui.fill")}
            </button>
            <label className="flex items-center gap-1.5 text-small"><input type="radio" checked={fillMode === "append"} onChange={() => setFillMode("append")} />{t("estimates.ui.fillAppend")}</label>
            <label className="flex items-center gap-1.5 text-small"><input type="radio" checked={fillMode === "replace"} onChange={() => setFillMode("replace")} />{t("estimates.ui.fillReplace")}</label>
          </div>
        </section>
      )}

      {canWrite && (
        <LearnBox learned={learned} taught={taught} busy={teaching} onTeach={teach} onReparse={() => void reparse()} />
      )}

      {/* ---------------- Pasūtījuma parametri (C11..J15) */}
      <section className="card p-4">
        <H>Pasūtījuma parametri</H>
        <div className="mt-3 grid gap-x-8 gap-y-2 text-small sm:grid-cols-2">
          <div className="space-y-2">
            <Row k="Izstrādājuma veids"><TextCell label={t("estimates.ui.productType")} list="est-products" disabled={ro} value={doc.productType} placeholder={r.productType} onChange={(v) => update((d) => { d.productType = v; })} /></Row>
            <Row k="Logu skaits"><b className="tabular-nums">{r.windows}</b></Row>
            <Row k="Montāža"><span className="tabular-nums">{doc.montageMode === "with" ? eur(r.montage) : "Bez montāžas"}</span></Row>
            <Row k="Transporta pakalpojumi"><span className="tabular-nums">{doc.delivery.mode === "client" ? "Klients patstāvīgi" : eur(r.delivery)}</span></Row>
          </div>
          <div className="space-y-2">
            <Row k="Kopējā summa"><span className="tabular-nums">{eur(r.total)}</span></Row>
            <Row k="Atlaide, %"><span className="w-24"><NumCell label={t("estimates.ui.discount")} disabled={ro} value={doc.discount || null} auto={0} max={100} onChange={(v) => update((d) => { d.discount = v ?? 0; })} /></span></Row>
            <Row k="Kopējā summa ar piemēroto atlaidi"><b className="tabular-nums text-h">{eur(r.totalWithDiscount)}</b></Row>
            <Row k="T. sk. PVN (21/121)"><span className="tabular-nums">{eur(r.vat)}</span></Row>
          </div>
        </div>
        {r.warnings.length > 0 && (
          <ul className="mt-3 space-y-1 text-small text-warn-text">
            {r.warnings.map((w, i) => <li key={i}>⚠ {warnText(w.code)}{w.text ? `: ${w.text}` : ""}{w.positionId ? ` (${posName(doc, w.positionId)})` : ""}</li>)}
          </ul>
        )}
      </section>

      {/* ---------------- Detalizēti parametri */}
      <div className="flex items-center justify-between">
        <H>Detalizēti parametri</H>
        {canWrite && <button type="button" className="btn-ghost" onClick={() => update((d) => { d.positions.push(newPosition()); })}><Icon name="plus" className="h-4 w-4" />{t("estimates.ui.addPosition")}</button>}
      </div>
      {doc.positions.map((p, pi) => (
        <PositionCard key={p.id} p={p} pi={pi} count={doc.positions.length} r={r} ro={ro} rules={rules} canCost={canCost}
          set={(fn) => update((d) => fn(d.positions[pi]))}
          move={(dir) => update((d) => { const [x] = d.positions.splice(pi, 1); d.positions.splice(pi + dir, 0, x); })}
          remove={() => update((d) => { d.positions.splice(pi, 1); })}
          duplicate={() => update((d) => { d.positions.splice(pi + 1, 0, clonePosition(d.positions[pi])); })}
          pickExtra={pickExtra} pickLine={pickLine} suggest={(choice) => void suggest(p.id, choice)} busy={suggesting === p.id} onResize={() => markResize(p.id)}
        />
      ))}
      {doc.positions.length === 0 && <div className="card p-6 text-center text-small text-muted">{t("estimates.ui.noPositions")}</div>}

      {/* ---------------- transport, montage, fees, notes, choice (C17, C53..I59) */}
      <section className="card p-4">
        {/* Piezīmes (C53) stand before the delivery / montage choice (C57..I59), as in the sheet */}
        <div className="mb-4">
          <div className="label">Piezīmes</div>
          <NotesArea value={doc.notes} disabled={ro} onChange={(v) => update((d) => { d.notes = v; })} />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <div className="label">Piegāde uz adresi</div>
            <div className="flex flex-wrap gap-3 text-small">
              <label className="flex items-center gap-1.5"><input type="radio" disabled={ro} checked={doc.delivery.mode === "client"} onChange={() => update((d) => { d.delivery.mode = "client"; })} />Klients patstāvīgi</label>
              <label className="flex items-center gap-1.5"><input type="radio" disabled={ro} checked={doc.delivery.mode === "company"} onChange={() => update((d) => { d.delivery.mode = "company"; })} />Uzņēmums piegādā</label>
            </div>
            {doc.delivery.mode === "company" && (
              <div className="mt-2 grid grid-cols-[1fr_1fr_140px] gap-2">
                <select aria-label={t("estimates.ui.zone")} className="input py-1 text-small" disabled={ro} value={doc.delivery.zone} onChange={(e) => update((d) => { d.delivery.zone = e.target.value; d.delivery.price = null; })}>
                  {rules.delivery.map((z) => <option key={z.key} value={z.key}>{z.label}{z.price !== null ? ` — ${eur(z.price)}` : ""}</option>)}
                </select>
                <TextCell label={t("estimates.ui.place")} placeholder={t("estimates.ui.place")} disabled={ro} value={doc.delivery.place} onChange={(v) => update((d) => { d.delivery.place = v; })} />
                <span className="flex items-center"><NumCell label={t("estimates.ui.deliveryPrice")} money disabled={ro} value={doc.delivery.price} auto={rules.delivery.find((z) => z.key === doc.delivery.zone)?.price ?? null} onChange={(v) => update((d) => { d.delivery.price = v; })} suffix="€"
                  f={r.deliveryF} shown={r.delivery} onFormula={(v, qf) => update((d) => { d.delivery.price = v; if (qf) d.delivery.qf = qf; else delete d.delivery.qf; })}
                  onFx={(fx, v) => update((d) => { d.delivery.price = v; d.delivery.fx = fx; delete d.delivery.qf; })} /><Why text={doc.delivery.why} /></span>
              </div>
            )}
          </div>
          <div>
            <div className="label">Montāža</div>
            <div className="flex flex-wrap gap-3 text-small">
              <label className="flex items-center gap-1.5"><input type="radio" disabled={ro} checked={doc.montageMode === "without"} onChange={() => update((d) => { d.montageMode = "without"; })} />Bez montāžas</label>
              <label className="flex items-center gap-1.5"><input type="radio" disabled={ro} checked={doc.montageMode === "with"} onChange={() => update((d) => { d.montageMode = "with"; })} />Ar montāžu</label>
            </div>
            <p className="mt-2 text-micro text-muted">{t("estimates.ui.montageRule", { perMeter: eur(rules.montage.perMeter), blinds: eur(rules.montage.blinds), min: eur(rules.montage.blindsMin) })}</p>
          </div>
        </div>
        <details className="mt-3 text-small" open={doc.fees.length > 0 || doc.floors > 1}>
          <summary className="cursor-pointer text-muted">{t("estimates.ui.moreFees")}</summary>
          <div className="mt-2 space-y-2">
            {doc.fees.map((f, i) => (
              <div key={i} className="grid grid-cols-[1fr_120px_32px] gap-2">
                <TextCell label={t("estimates.ui.feeName")} disabled={ro} value={f.name} placeholder={t("estimates.ui.feeExample")} onChange={(v) => update((d) => { d.fees[i].name = v; })} />
                <NumCell label={t("estimates.ui.feePrice")} money disabled={ro} value={f.price} onChange={(v) => update((d) => { d.fees[i].price = v ?? 0; })} suffix="€" />
                {canWrite && <button type="button" className="btn-quiet px-1" aria-label={t("estimates.ui.remove")} onClick={() => update((d) => { d.fees.splice(i, 1); })}>✕</button>}
              </div>
            ))}
            {canWrite && doc.fees.length < 6 && <button type="button" className="btn-quiet" onClick={() => update((d) => { d.fees.push({ name: "", price: 0 }); })}>+ {t("estimates.ui.addFee")}</button>}
            <label className="flex items-center gap-2">Stāvu skaits <span className="w-20"><NumCell label={t("estimates.ui.floors")} disabled={ro} value={doc.floors} required={1} min={1} max={50} onChange={(v) => update((d) => { d.floors = Math.max(1, Math.round(v ?? 1)); })} /></span></label>
          </div>
        </details>
      </section>

      {/* ---------------- prepayment schedule (C71..J75) */}
      <section className="card p-4">
        <H>Priekšapmaksa</H>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[520px] text-small">
            <thead><tr className="text-left text-micro text-muted"><th className="py-1">#</th><th>{t("estimates.ui.payLabel")}</th><th>Datums</th><th className="text-right">Summa, EUR</th><th className="text-right">Atlikums, EUR</th></tr></thead>
            <tbody>
              {doc.payments.map((p, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-1 pr-2 text-muted">{i + 1}.</td>
                  <td className="pr-2"><TextCell label={t("estimates.ui.payLabel")} disabled={ro} value={p.label} onChange={(v) => update((d) => { d.payments[i].label = v; })} /></td>
                  <td className="pr-2"><input type="date" aria-label="Datums" className="input py-1 text-small" disabled={ro} value={p.date} onChange={(e) => update((d) => { d.payments[i].date = e.target.value; })} /></td>
                  <td className="w-32 pr-2"><NumCell label="Summa" money disabled={ro} value={p.amount} onChange={(v) => update((d) => { d.payments[i].amount = v; })} /></td>
                  <td className="w-32 text-right tabular-nums">{p.amount ? eur(r.payments[i]?.balance ?? 0) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-micro text-muted">{t("estimates.ui.signHint")}</p>
      </section>

      {/* ---------------- Pašizmaksas aprēķins (internal) */}
      {canCost && (
        <section className="card border-dashed p-4">
          <div className="flex items-center justify-between"><H>Pašizmaksas aprēķins</H><Pill tone="warn">{t("estimates.ui.internal")}</Pill></div>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[520px] text-small">
              <thead><tr className="text-left text-micro text-muted"><th className="py-1">Nosaukums</th><th>Auduma veids</th><th className="text-right">Metri/skaits</th><th className="text-right">Iepirkuma cena</th><th className="text-right">Summa</th></tr></thead>
              <tbody>
                {r.cost.rows.map((c, i) => (
                  <tr key={i} className="border-t border-line">
                    <td className="py-1">{({ fabric: "Audums", work: "Darbs", tape: "Lente", hooks: "Furnitūra", rail: "Stanga", other: "Citi" } as const)[c.key]}</td>
                    <td>{c.name}</td><td className="text-right tabular-nums">{String(c.qty).replace(".", ",")}</td>
                    <td className={clsx("text-right tabular-nums", !c.unit && "text-warn-text")}>{c.unit ? eur(c.unit) : "?"}</td><td className="text-right tabular-nums">{eur(c.total)}</td>
                  </tr>
                ))}
                <tr className="border-t border-line"><td className="py-1">Citi</td><td /><td /><td /><td className="w-32"><NumCell label="Citi" money disabled={ro} value={doc.costOther || null} onChange={(v) => update((d) => { d.costOther = v ?? 0; })} /></td></tr>
              </tbody>
            </table>
          </div>
          <div className="mt-3 grid gap-1 text-small sm:w-96 sm:ml-auto">
            <Row k={r.cost.complete ? t("estimates.ui.costTotal") : t("estimates.ui.costKnown")}><b className="tabular-nums">{eur(r.cost.total)}</b></Row>
            <Row k={t("estimates.ui.revenueNet")}><span className="tabular-nums">{eur(r.cost.revenueNet)}</span></Row>
            {r.cost.complete
              ? <Row k={t("estimates.ui.margin")}><b className={clsx("tabular-nums", r.cost.margin < 0 ? "text-bad-text" : "text-ok-text")}>{eur(r.cost.margin)}{r.cost.marginPercent !== null ? ` · ${String(r.cost.marginPercent).replace(".", ",")} %` : ""}</b></Row>
              : <Row k={t("estimates.ui.margin")}><span className="text-right text-warn-text">{t("estimates.ui.marginIncomplete", { list: r.cost.missing.slice(0, 6).join(", ") + (r.cost.missing.length > 6 ? "…" : "") })}</span></Row>}
          </div>
          <p className="mt-2 text-micro text-muted">{t("estimates.ui.costHint")}</p>
        </section>
      )}

      {/* ---------------- sticky totals and actions */}
      <div className="sticky bottom-0 z-sticky -mx-4 border-t border-line bg-white/95 px-4 py-2 shadow-[0_-4px_16px_rgba(0,0,0,.06)] backdrop-blur pb-[max(8px,env(safe-area-inset-bottom))]">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="text-small">
            <div className="text-micro text-muted">{t("estimates.ui.totalWithDiscount")}</div>
            <div className="text-h tabular-nums">{eur(r.totalWithDiscount)}</div>
          </div>
          <div className="text-small text-muted tabular-nums">{t("estimates.ui.vatShort")} {eur(r.vat)}{r.discount ? ` · −${eur(r.discount)}` : ""}</div>
          <div className="text-micro text-muted" aria-live="polite">
            {recalc ? t("estimates.ui.recalc") : save === "saving" ? t("estimates.ui.saving") : save === "dirty" ? t("estimates.ui.unsaved") : save === "error" ? <span className="text-bad-text">{t("estimates.ui.saveError")}</span> : t("estimates.ui.saved")}
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <select aria-label={t("estimates.ui.pdfLang")} className="input w-auto py-1.5 text-small" value={pdfLang} onChange={(e) => setPdfLang(e.target.value as EstimateLang)}>
              {LANGS.map((l) => <option key={l} value={l}>PDF {l.toUpperCase()}</option>)}
            </select>
            <a className="btn-primary" href={`/api/estimates/${initial.id}/pdf?lang=${pdfLang}`} target="_blank" rel="noopener" onClick={(ev) => { ev.preventDefault(); void openPdf(false); }}><Icon name="note" className="h-4 w-4" />{t("estimates.ui.makePdf")}</a>
            <a className="btn-ghost" href={`/api/estimates/${initial.id}/pdf?lang=${pdfLang}&download=1`} onClick={(ev) => { ev.preventDefault(); void openPdf(true); }} title={t("estimates.ui.sendHint")}>{t("estimates.ui.sendClient")}</a>
            {canWrite && <button type="button" className="btn-ghost" onClick={async () => { const res = await act<{ estimate: { id: string } }>({ action: "duplicate" }, t("estimates.ui.duplicated")); if (res) router.push(`/orders/estimates/${res.estimate.id}`); }}>{t("estimates.ui.duplicate")}</button>}
            {canWrite && meta.orderId && (
              <button type="button" className="btn-ghost" onClick={async () => { const res = await act<{ quoteId: string; orderId: string }>({ action: "to_quote" }, t("estimates.ui.toQuoteDone")); if (res) router.push(`/orders/${res.orderId}/quote?v=${res.quoteId}`); }}>{t("estimates.ui.toQuote")}</button>
            )}
          </div>
        </div>
      </div>
    </div>
    </FxContext.Provider>
  );
}

/**
 * «Что не так? Напишите — система запомнит»: one line and a button; the rule is shown back («Запомнил: …»). «Учтено правил: N» opens
 * the list of the rules the description was parsed with.
 */
function LearnBox({ learned, taught, busy, onTeach, onReparse }: { learned: Learned; taught: { rule: string; reparsed: boolean; offer: boolean } | null; busy: boolean; onTeach: (text: string) => Promise<boolean>; onReparse: () => void }) {
  const [text, setText] = useState("");
  const send = async () => { if (text.trim().length >= 4 && !busy && (await onTeach(text.trim()))) setText(""); };
  return (
    <section className="card p-4" aria-label={t("estimates.learn.title")}>
      <label className="block text-small font-semibold text-ink" htmlFor="est-teach">{t("estimates.learn.title")}</label>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <input id="est-teach" className="input min-w-[16rem] flex-1" value={text} maxLength={300} placeholder={t("estimates.learn.placeholder")}
          onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void send(); } }} />
        <button type="button" className="btn-primary" disabled={busy || text.trim().length < 4} onClick={() => void send()}>{busy ? t("estimates.learn.busy") : t("estimates.learn.remember")}</button>
      </div>
      {taught && (
        <p className="mt-2 text-small" role="status">
          <span className="text-ok-text">{t("estimates.learn.remembered", { rule: taught.rule })}</span>
          {taught.reparsed && <span className="text-muted"> {t("estimates.learn.reparsedToo")}</span>}
        </p>
      )}
      {taught?.offer && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-small">
          <span className="text-muted">{t("estimates.learn.offerHint")}</span>
          <button type="button" className="btn-ghost" disabled={busy} onClick={onReparse}>{t("estimates.learn.reparse")}</button>
        </div>
      )}
      {learned.rules.length > 0 && (
        <details className="mt-2 text-micro text-muted">
          <summary className="cursor-pointer" title={learned.rules.map((r) => `• ${r}`).join("\n")}>{t("estimates.learn.applied", { n: learned.rules.length })}</summary>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{learned.rules.map((r, i) => <li key={i}>{r}</li>)}</ul>
        </details>
      )}
    </section>
  );
}

const posName = (doc: EstimateDoc, id: string) => { const i = doc.positions.findIndex((p) => p.id === id); return i < 0 ? "" : doc.positions[i].room || `#${i + 1}`; };

/** Controlled notes: follows the document (fill, «Подобрать строки», reload) while not being typed in; commits on leaving the field. */
function NotesArea({ value, disabled, onChange }: { value: string; disabled: boolean; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(value); }, [value]);
  return <textarea className="input min-h-[64px]" aria-label="Piezīmes" disabled={disabled} value={text} onFocus={() => { focused.current = true; }} onChange={(e) => setText(e.target.value)}
    onBlur={() => { focused.current = false; if (text !== value) onChange(text); }} />;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="mb-0.5 block text-micro text-muted">{label}</span>{children}</label>;
}
function Row({ k, children }: { k: string; children: React.ReactNode }) {
  return <div className="flex items-center justify-between gap-3"><span className="text-muted">{k}</span>{children}</div>;
}


function PositionCard({ p, pi, count, r, ro, rules, canCost, set, move, remove, duplicate, pickExtra, pickLine, suggest, busy, onResize }: {
  p: PositionInput; pi: number; count: number; r: EstimateResult; ro: boolean; rules: EstimateRules; canCost: boolean;
  set: (fn: (p: PositionInput) => void) => void; move: (dir: 1 | -1) => void; remove: () => void; duplicate: () => void; pickExtra: (e: ExtraInput, name: string) => void;
  pickLine: (l: LineInput, kind: "fabric" | "tape", name: string) => void;
  suggest: (choice?: { key: string; item?: number; value: string }) => void; busy: boolean; onResize: () => void;
}) {
  const pr = r.positions[pi];
  const [open, setOpen] = useState(true);
  /** «Цена от поставщика»: the extra line it is for (−1 = a new line). */
  const [sup, setSup] = useState<number | null>(null);
  const applySupplier = (ei: number, a: SupplierApply) => set((x) => {
    const e = ei >= 0 && x.extras[ei] ? x.extras[ei] : newExtra({ qty: 1, unit: "gab." });
    if (ei < 0 || !x.extras[ei]) x.extras.push(e);
    if (!e.name.trim() || ei < 0) e.name = a.name;
    e.variant = a.variant; e.price = a.sell; e.needs = null; e.supplier = a.link; e.why = null;
    if (a.purchase !== null) e.cost = a.purchase;
    if (e.qty === null || e.qty === 0) e.qty = 1;
  });
  if (!pr) return null;
  return (
    <section className="card overflow-hidden">
      <header className="flex flex-wrap items-center gap-2 border-b border-line bg-stone/60 px-4 py-2">
        <button type="button" className="btn-quiet px-1" aria-expanded={open} aria-label={t("estimates.ui.toggle")} onClick={() => setOpen(!open)}>{open ? "▾" : "▸"}</button>
        <span className="text-micro text-muted">Istabas nosaukums</span>
        <span className="w-44"><TextCell label={t("estimates.ui.room")} list="est-rooms" disabled={ro} value={p.room} placeholder={`#${pi + 1}`} onChange={(v) => set((x) => { x.room = v; })} /></span>
        <span className="w-44"><TextCell label={t("estimates.ui.productType")} list="est-products" disabled={ro} value={p.productType} onChange={(v) => set((x) => { x.productType = v; })} /></span>
        <span className="ml-auto text-small tabular-nums"><b>{eur(pr.total)}</b>{pr.windows > 1 ? <span className="text-muted"> ({eur(pr.perWindow)} × {pr.windows})</span> : null}</span>
        {!ro && (
          <button type="button" className="btn-ghost px-2.5 py-1 text-small" disabled={busy} title={t("estimates.ui.suggestHint")} onClick={() => suggest()}>
            <Icon name="spark" className="h-4 w-4" />{busy ? t("estimates.ui.filling") : t("estimates.ui.suggest")}
          </button>
        )}
        {!ro && (
          <span className="flex items-center gap-0.5">
            <button type="button" className="btn-quiet px-1.5" disabled={pi === 0} aria-label={t("estimates.ui.up")} title={t("estimates.ui.up")} onClick={() => move(-1)}>↑</button>
            <button type="button" className="btn-quiet px-1.5" disabled={pi === count - 1} aria-label={t("estimates.ui.down")} title={t("estimates.ui.down")} onClick={() => move(1)}>↓</button>
            <button type="button" className="btn-quiet px-1.5" title={t("estimates.ui.duplicatePos")} aria-label={t("estimates.ui.duplicatePos")} onClick={duplicate}>⧉</button>
            <button type="button" className="btn-quiet px-1.5 text-bad-text" title={t("estimates.ui.removePos")} aria-label={t("estimates.ui.removePos")} onClick={() => { if (window.confirm(t("estimates.ui.removePosConfirm"))) remove(); }}>✕</button>
          </span>
        )}
      </header>
      {open && (
        <div className="space-y-3 p-4">
          {p.smart && p.smart.assumptions.length > 0 && (
            <div className="rounded-lg border border-warn/40 bg-warn/5 p-3 text-small">
              <div className="mb-1.5 font-semibold text-warn-text">{t("estimates.ui.assumptions")}</div>
              <ul className="space-y-1.5">
                {p.smart.assumptions.map((a, i) => (
                  <li key={i} className="flex flex-wrap items-center gap-1.5">
                    <span>{a.text}</span>
                    {!ro && a.options?.map((o) => (
                      <button key={o.value} type="button" disabled={busy} className="chip-btn rounded-full border border-line bg-white px-2.5 py-0.5 text-small hover:border-ink"
                        onClick={() => suggest({ key: a.key, item: a.item, value: o.value })}>{o.label}</button>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
            <Field label="Logu skaits"><NumCell label={t("estimates.ui.windows")} disabled={ro} value={p.windows} required={1} min={1} max={200} onChange={(v) => { set((x) => { x.windows = Math.max(1, Math.round(v ?? 1)); }); onResize(); }} /></Field>
            <Field label="Loga platums, m"><NumCell label={t("estimates.ui.width")} disabled={ro} value={p.width} max={30} onChange={(v) => { set((x) => { x.width = v; }); onResize(); }} suffix="m" /></Field>
            <Field label="Loga augstums, m"><NumCell label={t("estimates.ui.height")} disabled={ro} value={p.height} max={30} onChange={(v) => { set((x) => { x.height = v; }); onResize(); }} suffix="m" /></Field>
            <Field label={t("estimates.ui.cornice")}><NumCell label={t("estimates.ui.cornice")} disabled={ro} value={p.cornice} auto={p.width} max={30} onChange={(v) => { set((x) => { x.cornice = v; }); onResize(); }} suffix="m" /></Field>
            <Field label="Montāža">
              <select aria-label={t("estimates.ui.montageKind")} className="input py-1 text-small" disabled={ro} value={p.montage.kind} onChange={(e) => set((x) => { x.montage.kind = e.target.value as PositionInput["montage"]["kind"]; x.montage.price = null; })}>
                <option value="curtain">{t("estimates.ui.montageCurtain")}</option><option value="blinds">{t("estimates.ui.montageBlinds")}</option><option value="none">{t("estimates.ui.montageNone")}</option>
              </select>
            </Field>
          </div>

          {p.blocks.map((b, bi) => {
            const br = pr.blocks[bi];
            return (
              <div key={b.id} className="overflow-x-auto rounded-lg border border-line">
                <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-1.5 text-small">
                  <select aria-label={t("estimates.ui.blockKind")} className="rounded-md border border-field-line bg-white px-2 py-1 text-small" disabled={ro} value={b.kind}
                    onChange={(e) => set((x) => { x.blocks[bi].kind = e.target.value as BlockKind; })}>
                    {BLOCK_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL(k)}</option>)}
                  </select>
                  {b.kind !== "roman" && b.kind !== "other" && (
                    <label className="flex items-center gap-1 text-muted">{t("estimates.ui.fold")} 1:
                      <span className="w-16"><NumCell label={t("estimates.ui.fold")} disabled={ro} value={b.fold} auto={rules.kinds[b.kind].fold} min={0.5} max={6} onChange={(v) => set((x) => { x.blocks[bi].fold = v; })} /></span>
                    </label>
                  )}
                  <span className="ml-auto tabular-nums">KOPĀ <b>{eur(br.total)}</b> <span className="text-muted">· t.sk. PVN {eur(br.vat)}</span></span>
                  {!ro && <button type="button" className="btn-quiet px-1.5" aria-label={t("estimates.ui.removeBlock")} title={t("estimates.ui.removeBlock")} onClick={() => set((x) => { x.blocks.splice(bi, 1); })}>✕</button>}
                </div>
                <table className="w-full min-w-[640px] text-small">
                  <thead><tr className="text-left text-micro text-muted"><th className="px-3 py-1 w-24">Nosaukums</th><th>Veids</th><th className="w-24 text-right">Skaits/metri</th><th className="w-24 text-right">Cena, EUR</th><th className="w-20 text-right">Atlaide, %</th><th className="w-28 pr-3 text-right">Kopējā summa</th></tr></thead>
                  <tbody>
                    {br.lines.map((l) => (
                      <tr key={l.key} className={clsx("border-t border-line", b.lines[l.key].needs === "price" && !l.price && "bg-warn/10")} title={b.lines[l.key].needs === "price" && !l.price ? t("estimates.ui.needsPrice") : undefined}>
                        <td className="whitespace-nowrap px-3 py-1 text-muted">{LINE_LABEL[l.key]}<Why text={b.lines[l.key].why} /></td>
                        <td className="pr-2">{l.key === "fabric" || l.key === "tape"
                          ? <TextCell label={`${LINE_LABEL[l.key]} · Veids`} list={l.key === "fabric" ? "est-fabrics" : "est-tapes"} disabled={ro} value={b.lines[l.key].name} placeholder={l.key === "tape" ? rules.tapeName : ""}
                              onChange={(v) => set((x) => { pickLine(x.blocks[bi].lines[l.key], l.key as "fabric" | "tape", v); })} />
                          : <TextCell label={`${LINE_LABEL[l.key]} · Veids`} disabled={ro} value={b.lines[l.key].name} onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].name = v; })} />}</td>
                        <td className="pr-2"><NumCell label={`${LINE_LABEL[l.key]} · Skaits`} disabled={ro} value={b.lines[l.key].qty} auto={b.lines[l.key].sv?.qty ?? l.qtyAuto} onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].qty = v; })}
                          f={l.f} shown={l.qty} onFormula={(v, qf) => set((x) => { const z = x.blocks[bi].lines[l.key]; z.qty = v; z.qf = qf; })}
                          onFx={(fx, v) => set((x) => { const z = x.blocks[bi].lines[l.key]; z.qty = v; z.fx = fx; z.qf = null; })}
                          onReset={b.lines[l.key].sv ? () => set((x) => { const z = x.blocks[bi].lines[l.key]; z.qty = z.sv!.qty; z.qf = null; z.fx = originalFx(z.fx); }) : undefined} /></td>
                        <td className="pr-2"><NumCell label={`${LINE_LABEL[l.key]} · Cena`} money disabled={ro} value={l.priceManual ? b.lines[l.key].price : null} auto={l.priceManual ? (b.lines[l.key].sv?.price ?? l.priceAuto) : l.price} onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].price = v; if (v) x.blocks[bi].lines[l.key].needs = null; })} onReset={b.lines[l.key].sv ? () => set((x) => { const z = x.blocks[bi].lines[l.key]; z.price = z.sv!.price; }) : undefined} /></td>
                        <td className="pr-2"><NumCell label={`${LINE_LABEL[l.key]} · Atlaide`} disabled={ro} value={b.lines[l.key].discount} auto={b.lines[l.key].sv ? b.lines[l.key].sv!.discount : l.discountManual ? undefined : l.discount} max={100} onChange={(v) => set((x) => { x.blocks[bi].lines[l.key].discount = v; })} onReset={b.lines[l.key].sv ? () => set((x) => { const z = x.blocks[bi].lines[l.key]; z.discount = z.sv!.discount; }) : undefined} /></td>
                        <td className="pr-3 text-right tabular-nums">{eur(l.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })}
          {!ro && (
            <div className="flex flex-wrap gap-1.5">
              {(["tulle", "blackout", "curtain", "roman"] as BlockKind[]).map((k) => (
                <button key={k} type="button" className="chip-btn rounded-full border border-line px-3 py-1 text-small hover:bg-stone" onClick={() => set((x) => { x.blocks.push(newBlock(k, {}, rules)); })}>+ {KIND_LABEL(k)}</button>
              ))}
            </div>
          )}

          {/* Papildus pakalpojumi */}
          <div className="overflow-x-auto rounded-lg border border-line">
            <div className="flex items-center gap-2 border-b border-line px-3 py-1.5 text-small">
              <b>Papildus pakalpojumi</b>
              <span className="ml-auto tabular-nums">KOPĀ <b>{eur(pr.extrasTotal)}</b> <span className="text-muted">· t.sk. PVN {eur(pr.extrasVat)}</span></span>
            </div>
            <table className="w-full min-w-[720px] text-small">
              <thead><tr className="text-left text-micro text-muted"><th className="px-3 py-1">Nosaukums</th><th>Veids</th><th className="w-24 text-right">Skaits/metri</th><th className="w-16">{t("estimates.ui.unit")}</th><th className="w-24 text-right">Cena, EUR</th><th className="w-20 text-right">Atlaide, %</th><th className="w-28 text-right">Kopējā summa</th><th className="w-8" /></tr></thead>
              <tbody>
                {p.extras.map((e, ei) => (
                  <tr key={e.id} className={clsx("border-t border-line", e.needs === "price" && !e.price && "bg-warn/10")} title={e.needs === "price" && !e.price ? t("estimates.ui.needsPrice") : undefined}>
                    <td className="px-3 py-1"><span className="flex items-center"><TextCell label="Nosaukums" list="est-extras" disabled={ro} value={e.name} onChange={(v) => set((x) => pickExtra(x.extras[ei], v))} /><Why text={e.why} /></span>
                      {e.supplier ? (
                        <button type="button" disabled={ro} className={clsx("mt-0.5 block text-left text-micro hover:underline", e.supplier.source === "live" || e.supplier.source === "pricelist" ? "text-muted" : "text-warn-text")} title={t("suppliers.dlg.open")} onClick={() => setSup(ei)}>
                          {e.supplier.supplier === "anwis" ? sourceText(e.supplier) : `${e.supplier.supplier === "zaluzi" ? "ZALUZI.LV" : "Dextera"} · ${sourceText(e.supplier)}`}
                        </button>
                      ) : !ro && looksLikeBlind(`${e.name} ${e.variant}`) ? (
                        <button type="button" className="mt-0.5 block text-micro text-primary hover:underline" onClick={() => setSup(ei)}>{t("suppliers.dlg.open")}</button>
                      ) : null}
                    </td>
                    <td className="pr-2"><TextCell label="Veids" disabled={ro} value={e.variant} onChange={(v) => set((x) => { x.extras[ei].variant = v; })} /></td>
                    <td className="pr-2"><NumCell label="Skaits" disabled={ro} value={e.qty} auto={e.sv?.qty ?? pr.extras[ei]?.qtyAuto ?? undefined} onChange={(v) => set((x) => { x.extras[ei].qty = v; })}
                      f={pr.extras[ei]?.f} shown={pr.extras[ei]?.qty} onFormula={(v, qf) => set((x) => { x.extras[ei].qty = v; x.extras[ei].qf = qf; })}
                      onFx={(fx, v) => set((x) => { x.extras[ei].qty = v; x.extras[ei].fx = fx; x.extras[ei].qf = null; })}
                      onReset={e.sv ? () => set((x) => { const z = x.extras[ei]; z.qty = z.sv!.qty; z.qf = null; z.fx = originalFx(z.fx); }) : undefined} /></td>
                    <td className="pr-2">
                      <select aria-label={t("estimates.ui.unit")} className="rounded-md border border-field-line bg-white px-1 py-1 text-small" disabled={ro} value={e.unit} onChange={(ev) => set((x) => { x.extras[ei].unit = ev.target.value; })}>
                        {["gab.", "m", "m²", "kompl."].map((u) => <option key={u} value={u}>{u}</option>)}
                      </select>
                    </td>
                    <td className="pr-2"><NumCell label="Cena" money disabled={ro} value={e.price} auto={e.sv?.price} onChange={(v) => set((x) => { x.extras[ei].price = v ?? 0; if (v) x.extras[ei].needs = null; })} onReset={e.sv ? () => set((x) => { x.extras[ei].price = x.extras[ei].sv!.price; }) : undefined}
                      f={pr.extras[ei]?.priceF ?? undefined} shown={e.price}
                      onFx={(fx, v) => set((x) => { const z = x.extras[ei]; z.price = v; if (z.supplier) z.supplier.fx = fx; })} /></td>
                    <td className="pr-2"><NumCell label="Atlaide" disabled={ro} value={e.discount || null} auto={0} max={100} onChange={(v) => set((x) => { x.extras[ei].discount = v ?? 0; })} /></td>
                    <td className="text-right tabular-nums">{eur(pr.extras[ei]?.total ?? 0)}</td>
                    <td className="text-center">{!ro && <button type="button" className="btn-quiet px-1" aria-label={t("estimates.ui.remove")} onClick={() => set((x) => { x.extras.splice(ei, 1); })}>✕</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!ro && (
              <div className="flex flex-wrap gap-1.5 border-t border-line px-3 py-2">
                <button type="button" className="btn-quiet" onClick={() => set((x) => { x.extras.push(newExtra()); })}>+ {t("estimates.ui.addLine")}</button>
                <button type="button" className="btn-quiet" onClick={() => set((x) => { const n = Math.max(1, x.blocks.filter((b) => b.kind !== "roman" && b.kind !== "other").length); x.extras.push(newExtra({ name: "Sliedes", unit: "m", price: 2000, rail: true, auto: { base: "cornice", k: n, add: 0 } })); })}>+ {t("estimates.ui.addRail")}</button>
                <button type="button" className="btn-quiet" onClick={() => setSup(-1)}>+ {t("suppliers.dlg.add")}</button>
              </div>
            )}
          </div>

          {sup !== null && (
            <SupplierDialog open onClose={() => setSup(null)} link={sup >= 0 ? p.extras[sup]?.supplier ?? null : null} w={p.width ?? p.cornice} h={p.height}
              rules={{ zaluzi: supplierRulesFor(rules, "zaluzi"), dextera: supplierRulesFor(rules, "dextera") }} anwis={anwisRulesOf(rules.anwis)} canCost={canCost} onApply={(a) => { applySupplier(sup, a); setSup(null); }} />
          )}
          <div className="flex flex-wrap items-center justify-end gap-3 text-small">
            <span className="text-muted">Montāžas maksa<Why text={p.montage.why} /></span>
            <span className="w-28"><NumCell label={t("estimates.ui.montagePrice")} money disabled={ro} value={p.montage.price} auto={p.montage.sv ?? pr.montageAuto} onChange={(v) => set((x) => { x.montage.price = v; })}
              f={pr.montageF} shown={pr.montage} onFormula={(v, qf) => set((x) => { x.montage.price = v; if (qf) x.montage.qf = qf; else delete x.montage.qf; })}
              onFx={(fx, v) => set((x) => { x.montage.price = v; x.montage.fx = fx; delete x.montage.qf; })}
              onReset={p.montage.sv !== undefined ? () => set((x) => { x.montage.price = x.montage.sv ?? null; delete x.montage.qf; const o = originalFx(x.montage.fx); if (o) x.montage.fx = o; }) : undefined} /></span>
            <span className="text-muted">·</span>
            <span>Kopējā summa{pr.windows > 1 ? ` (× ${pr.windows})` : ""}: <b className="tabular-nums">{eur(pr.total)}</b> <span className="text-muted">t.sk. PVN {eur(pr.vat)}</span></span>
          </div>
          <TextCell label={t("estimates.ui.posNote")} placeholder={t("estimates.ui.posNote")} disabled={ro} value={p.note} onChange={(v) => set((x) => { x.note = v; })} />
        </div>
      )}
    </section>
  );
}

function OrderLink({ estimateId, orderId, orderNumber, disabled, onLinked, act }: {
  estimateId: string; orderId: string | null; orderNumber: number | null; disabled: boolean;
  onLinked: (o: { orderId: string | null; orderNumber: number | null }, e?: { doc: EstimateDoc; rev: number }) => void;
  act: <T>(body: unknown, ok?: string) => Promise<T | null>;
}) {
  const [q, setQ] = useState("");
  const [list, setList] = useState<{ id: string; number: number; client: string; address: string }[]>([]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const h = setTimeout(async () => { try { setList((await api<{ orders: typeof list }>(`/api/estimates?orders=${encodeURIComponent(q)}`)).orders); } catch { setList([]); } }, 250);
    return () => clearTimeout(h);
  }, [q, open]);
  void estimateId;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3 text-small">
      <span className="text-muted">{t("estimates.ui.order")}</span>
      {orderId ? (
        <>
          <Link className="font-semibold text-primary hover:underline" href={`/orders/${orderId}`}>{t("estimates.ui.orderN", { number: orderNumber ?? "" })}</Link>
          {!disabled && <button type="button" className="btn-quiet" onClick={async () => { const r = await act<{ estimate: { doc: EstimateDoc; rev: number } }>({ action: "link_order", orderId: null }); if (r) onLinked({ orderId: null, orderNumber: null }, r.estimate); }}>{t("estimates.ui.unlink")}</button>}
        </>
      ) : disabled ? <span className="text-muted">—</span> : open ? (
        <div className="relative w-full max-w-md">
          <input autoFocus className="input py-1" placeholder={t("estimates.ui.orderSearch")} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") setOpen(false); }} />
          <ul className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-line bg-white shadow-lg">
            {list.map((o) => (
              <li key={o.id}><button type="button" className="w-full px-3 py-1.5 text-left hover:bg-stone" onClick={async () => { const r = await act<{ estimate: { doc: EstimateDoc; rev: number } }>({ action: "link_order", orderId: o.id }, t("estimates.ui.linked")); if (r) { onLinked({ orderId: o.id, orderNumber: o.number }, r.estimate); setOpen(false); } }}>
                <b>№{o.number}</b> {o.client} <span className="text-muted">{o.address}</span></button></li>
            ))}
            {list.length === 0 && <li className="px-3 py-2 text-muted">{t("estimates.ui.noOrders")}</li>}
          </ul>
        </div>
      ) : <button type="button" className="btn-quiet" onClick={() => setOpen(true)}>{t("estimates.ui.linkOrder")}</button>}
    </div>
  );
}
