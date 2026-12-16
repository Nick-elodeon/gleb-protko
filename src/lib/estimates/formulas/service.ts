/**
 * «Правила расчёта» on the server (owner 16.12): versions of the calculation formulas, the impact of a change on the last estimates and
 * on the golden set («эталон»), «Только эта смета», «Вернуть эту версию», the «Ждёт доработки» queue with a Telegram message to the
 * owner, and the one-off preparation of the golden set (lines, totals, the hand edits found in it → the knowledge base).
 * Only HomeStory estimates are read here; nothing of Polar.
 */
import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { db, schema } from "../../db";
import { HttpError } from "@/lib/auth";
import { t } from "@/i18n";
import { mutate, userActor, withTx } from "../../mutate";
import { calcEstimate } from "../calc";
import { checkFormula, FormulaError, wordsOf } from "../formula";
import { CTX_WORDS, type CtxKey } from "../formula-ctx";
import { REF_WORDS, type RefName } from "../formula";
import type { CatalogItem, EstimateDoc, EstimateRules } from "../types";
import type { Estimate } from "../../db/schema";
import { formulaOf, formulasOf, SLOT, SLOTS, type FormulaSet } from "./registry";
import { currentFormulas, invalidateFormulas, withFormulas } from "./store";
import { wordsFormula } from "./display";

const FT = () => schema.estimateFormulas;
const GT = () => schema.estimateGolden;
const QT = () => schema.estimateMethodRequests;

export type Actor = { id: string | null; name: string };

// ------------------------------------------------------------------ reading

export type FormulaVersion = { version: number; text: string; words: string; note: string; source: "seed" | "editor" | "assistant" | "rollback"; fromVersion: number | null; who: string; at: string | null; estimateNumber: number | null };
export type FormulaWord = { key: string; ru: string; lv: string };
export type FormulaSlotView = { key: string; group: string; unit: string; words: FormulaWord[]; current: FormulaVersion; seed: string; history: FormulaVersion[] };

/** The words a slot may read, RU / LV (row sizes and context words). */
export function slotWords(key: string): FormulaWord[] {
  const s = SLOT.get(key);
  if (!s) return [];
  return s.words.map((w) => (w in REF_WORDS ? { key: w, ru: REF_WORDS[w as RefName].ru, lv: REF_WORDS[w as RefName].lv } : { key: w, ru: CTX_WORDS[w as CtxKey].ru, lv: CTX_WORDS[w as CtxKey].lv }));
}

/** Every slot with its formula in force and its history (version 1 = the seed, then the stored versions, newest first). */
export async function listFormulas(): Promise<FormulaSlotView[]> {
  const rows = await db().select().from(FT()).orderBy(FT().key, desc(FT().version));
  const nums = await estimateNumbers(rows.map((r) => r.estimateId).filter((x): x is string => !!x));
  return SLOTS.map((s) => {
    const mine = rows.filter((r) => r.key === s.key);
    const seed: FormulaVersion = { version: 1, text: s.seed, words: wordsFormula(s.seed), note: "", source: "seed", fromVersion: null, who: "", at: null, estimateNumber: null };
    const history: FormulaVersion[] = [...mine.map((r) => ({
      version: r.version, text: r.text, words: wordsFormula(r.text), note: r.note, source: r.source, fromVersion: r.fromVersion, who: r.createdByName,
      at: r.createdAt.toISOString(), estimateNumber: r.estimateId ? nums.get(r.estimateId) ?? null : null,
    })), seed];
    return { key: s.key, group: s.group, unit: s.unit, words: slotWords(s.key), current: history[0], seed: s.seed, history };
  });
}

async function estimateNumbers(ids: string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = await db().select({ id: schema.estimates.id, number: schema.estimates.number }).from(schema.estimates).where(inArray(schema.estimates.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.number]));
}

// ------------------------------------------------------------------ checking a formula

/** A formula for a slot: reads, only words of this slot. Returns the canonical text; throws 422 with a RU message. */
export function validFormula(key: string, text: string): string {
  const s = SLOT.get(key);
  if (!s) throw new HttpError(422, t("formulas.err.slot"));
  const src = text.trim().replace(/^=/, "").trim();
  if (!src) throw new HttpError(422, t("formulas.err.empty"));
  if (src.length > 1000) throw new HttpError(422, t("formulas.err.long"));
  try { checkFormula(src); } catch (e) {
    if (e instanceof FormulaError) throw new HttpError(422, e.code === "word" ? t("formulas.err.word", { word: e.word ?? "", hint: e.hint ? t("formulas.err.hint", { hint: e.hint }) : "" }) : t("formulas.err.syntax", { at: e.message }));
    throw e;
  }
  const extra = wordsOf(src).filter((w) => !s.words.includes(w));
  if (extra.length) {
    const names = extra.map((w) => (w in REF_WORDS ? REF_WORDS[w as RefName].ru : CTX_WORDS[w as CtxKey]?.ru ?? w).replace(/_/g, " "));
    throw new HttpError(422, t("formulas.err.notHere", { words: names.join(", ") }));
  }
  return src;
}

// ------------------------------------------------------------------ impact

export type ImpactRow = { id: string; number: number; title: string; golden: boolean; before: number; after: number; handTotal: number };
export type Impact = { checked: number; golden: number; changed: ImpactRow[]; goldenChanged: number; failed: number };
export type ThisEstimate = { id: string; number: number; before: number; after: number; changes: { where: string; field: string; before: string | null; after: string | null }[] };

/** The estimate's automatic result with a set of formulas: every position from the smart fill computed afresh (hand edits aside). */
export async function freshDoc(doc: EstimateDoc, rules: EstimateRules, catalog: readonly CatalogItem[]): Promise<EstimateDoc> {
  const { suggestLines } = await import("../smart");
  const { positionsFromSmart, smartPositionOf } = await import("../fill");
  const { sellBy, supplierRulesFor, isFormulaSupplier } = await import("../../suppliers/formula");
  const { anwisRulesOf, anwisSellBy } = await import("../../suppliers/anwis/formula");
  const F = formulasOf(rules);
  const d = structuredClone(doc);
  d.positions = d.positions.map((p) => {
    if (!p.smart?.input) return p;
    const input = smartPositionOf(p);
    // a supplier blind: its sell price by the formulas too (the purchase / price-list price stays)
    for (const it of input.items) {
      if (it.type !== "blind" || !it.supplier) continue;
      const s = it.supplier;
      if (s.supplier === "anwis" && s.list != null) it.price = anwisSellBy(s.list, anwisRulesOf(rules.anwis), F).sell;
      else if (s.purchase != null && isFormulaSupplier(s.supplier)) it.price = sellBy(s.purchase, supplierRulesFor(rules, s.supplier), s.supplier, F).sell;
    }
    const si = { positions: [input], montage: d.montageMode === "with" };
    const [np] = positionsFromSmart(suggestLines(si, catalog, rules), si);
    np.id = p.id;
    np.room = p.room || np.room;
    np.windows = p.windows;
    return np;
  });
  return d;
}

async function totalWith(doc: EstimateDoc, rules: EstimateRules, catalog: readonly CatalogItem[]): Promise<number> {
  return calcEstimate(await freshDoc(doc, rules, catalog), rules, catalog).totalWithDiscount;
}

/** The estimates a change is checked on: the last 20 (not archived) and every golden one. */
async function impactEstimates(): Promise<{ rows: Estimate[]; golden: Set<string> }> {
  const last = await db().select().from(schema.estimates).where(ne(schema.estimates.status, "archived")).orderBy(desc(schema.estimates.createdAt)).limit(20);
  const g = await db().select({ id: GT().estimateId }).from(GT());
  const golden = new Set(g.map((x) => x.id));
  const missing = [...golden].filter((id) => !last.some((e) => e.id === id));
  const more = missing.length ? await db().select().from(schema.estimates).where(inArray(schema.estimates.id, missing)) : [];
  return { rows: [...last, ...more], golden };
}

/**
 * What a formula change would do: each estimate computed afresh (as a NEW estimate from the same input would be) with the formulas
 * in force and with the change; prices are today's for both, only the method differs. Golden estimates that move are counted.
 */
export async function impactOf(key: string, text: string, o: { estimateId?: string | null } = {}): Promise<{ impact: Impact; here: ThisEstimate | null }> {
  const src = validFormula(key, text);
  const { loadCatalog, loadRules } = await import("../service");
  const [rules0, catalog] = await Promise.all([loadRules(), loadCatalog()]);
  const A = rules0.formulas ?? {};
  const B: FormulaSet = { ...A, [key]: { text: src, version: (A[key]?.version ?? 1) + 1 } };
  const ra = withFormulas(rules0, A), rb = withFormulas(rules0, B);
  const { rows, golden } = await impactEstimates();
  const impact: Impact = { checked: 0, golden: 0, changed: [], goldenChanged: 0, failed: 0 };
  for (const e of rows) {
    try {
      const before = await totalWith(e.doc, ra, catalog), after = await totalWith(e.doc, rb, catalog);
      impact.checked++;
      const g = golden.has(e.id);
      if (g) impact.golden++;
      if (before !== after) {
        impact.changed.push({ id: e.id, number: e.number, title: e.title, golden: g, before, after, handTotal: e.totalCents });
        if (g) impact.goldenChanged++;
      }
    } catch (err) {
      impact.failed++;
      console.error("[estimate-formulas] impact", e.number, (err as Error).message);
    }
  }
  impact.changed.sort((x, y) => Number(y.golden) - Number(x.golden) || Math.abs(y.after - y.before) - Math.abs(x.after - x.before));
  let here: ThisEstimate | null = null;
  if (o.estimateId) {
    const { getEstimate, rulesFor } = await import("../service");
    const e = await getEstimate(o.estimateId);
    const own = await rulesFor(e);
    const a = withFormulas(own, own.formulas ?? {}), b = withFormulas(own, { ...(own.formulas ?? {}), [key]: { text: src, version: B[key].version } });
    const { refillAll } = await import("./apply");
    const da = e.doc, db2 = refillAll(e.doc, b, catalog);
    const ca = calcEstimate(da, a, catalog), cb = calcEstimate(db2, b, catalog);
    const { diffDocs } = await import("../assistant-ops");
    here = { id: e.id, number: e.number, before: ca.totalWithDiscount, after: cb.totalWithDiscount, changes: diffDocs(da, db2, ca, cb, 40) };
  }
  return { impact, here };
}

// ------------------------------------------------------------------ writing

/** «Применить для всех новых смет» / the editor's «Сохранить»: a new version of the slot (audit: who, when, why). */
export async function applyFormula(i: { key: string; text: string; note?: string; source?: "editor" | "assistant" | "rollback"; fromVersion?: number | null; estimateId?: string | null; proposalId?: string | null }, actor: Actor): Promise<{ key: string; version: number; text: string }> {
  const src = validFormula(i.key, i.text);
  const cur = formulaOf(await currentFormulas(0), i.key);
  if (cur.text.trim() === src && i.source !== "rollback") throw new HttpError(422, t("formulas.err.same"));
  const out = await withTx(async (tx) => {
    const [last] = await tx.select({ v: FT().version }).from(FT()).where(eq(FT().key, i.key)).orderBy(desc(FT().version)).limit(1);
    const version = Math.max(1, last?.v ?? 1) + 1;
    await tx.insert(FT()).values({
      key: i.key, version, text: src, note: (i.note ?? "").replace(/\s+/g, " ").trim().slice(0, 600), source: i.source ?? "editor", fromVersion: i.fromVersion ?? null,
      estimateId: i.estimateId ?? null, proposalId: i.proposalId ?? null, createdBy: actor.id, createdByName: actor.name.slice(0, 120),
    });
    await mutate(tx, { entityType: "estimate_formula", entityId: i.key, action: "update", actor: userActor(actor.id), changes: { text: [cur.text, src], version: [cur.version, version] } });
    return { key: i.key, version, text: src };
  });
  invalidateFormulas();
  return out;
}

/** «Вернуть эту версию»: the old text becomes a new version (history is never rewritten). Version 1 = the code's seed. */
export async function rollbackFormula(key: string, version: number, note: string, actor: Actor) {
  const s = SLOT.get(key);
  if (!s) throw new HttpError(422, t("formulas.err.slot"));
  let text: string;
  if (version === 1) text = s.seed;
  else {
    const [r] = await db().select().from(FT()).where(and(eq(FT().key, key), eq(FT().version, version)));
    if (!r) throw new HttpError(404, t("formulas.err.version"));
    text = r.text;
  }
  const cur = formulaOf(await currentFormulas(0), key);
  if (cur.text.trim() === text.trim()) throw new HttpError(422, t("formulas.err.same"));
  return applyFormula({ key, text, note: note || t("formulas.rollbackNote", { v: version }), source: "rollback", fromVersion: version }, actor);
}

// ------------------------------------------------------------------ «Ждёт доработки»

export type MethodRequest = { id: string; estimateId: string | null; estimateNumber: number | null; text: string; summary: string; status: "new" | "in_progress" | "done"; who: string; at: string; updatedAt: string };
const reqView = (r: typeof schema.estimateMethodRequests.$inferSelect): MethodRequest => ({
  id: r.id, estimateId: r.estimateId, estimateNumber: r.estimateNumber, text: r.text, summary: r.summary, status: r.status, who: r.createdByName,
  at: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(),
});

export async function listRequests(): Promise<MethodRequest[]> {
  const rows = await db().select().from(QT()).orderBy(desc(QT().createdAt)).limit(200);
  return rows.map(reqView);
}

/**
 * A correction the assistant could not write as a formula: a row in «Ждёт доработки» and a Telegram message to the owner(s)
 * (`estimate_method_request`; HomeStory only, the person's words are the estimator's own — no client data beyond the estimate number).
 */
export async function queueRequest(i: { estimateId?: string | null; text: string; summary: string }, actor: Actor): Promise<MethodRequest> {
  let number: number | null = null;
  if (i.estimateId) {
    const [e] = await db().select({ number: schema.estimates.number }).from(schema.estimates).where(eq(schema.estimates.id, i.estimateId));
    number = e?.number ?? null;
  }
  const [r] = await db().insert(QT()).values({
    estimateId: i.estimateId ?? null, estimateNumber: number, text: i.text.trim().slice(0, 4000), summary: i.summary.replace(/\s+/g, " ").trim().slice(0, 1000),
    createdBy: actor.id, createdByName: actor.name.slice(0, 120),
  }).returning();
  try {
    const { ownerIds, notifyNow } = await import("../../engine/consumers");
    const to = await ownerIds();
    await notifyNow({
      to, kind: "estimate_method_request", entity: { type: "estimate_method_request", id: r.id }, actorId: actor.id,
      title: number ? t("formulas.tg.title", { n: number }) : t("formulas.tg.titleNo"),
      body: t("formulas.tg.body", { who: actor.name || "—", what: (r.summary || r.text).slice(0, 300) }),
      actions: [{ key: "open", label: t("formulas.tg.open") }], dedupeKey: `estimate_method_request:${r.id}`,
    });
  } catch (err) { console.error("[estimate-formulas] notify", (err as Error).message); }
  return reqView(r);
}

export async function setRequestStatus(id: string, status: MethodRequest["status"]): Promise<MethodRequest> {
  const [r] = await db().update(QT()).set({ status, updatedAt: new Date() }).where(eq(QT().id, id)).returning();
  if (!r) throw new HttpError(404, t("formulas.err.request"));
  return reqView(r);
}

// ------------------------------------------------------------------ the golden set

export type GoldenView = { estimateId: string; number: number; title: string; totalCents: number; edits: string[]; preparedAt: string | null };

export async function listGolden(): Promise<GoldenView[]> {
  const rows = await db().select({ g: GT(), title: schema.estimates.title }).from(GT()).innerJoin(schema.estimates, eq(schema.estimates.id, GT().estimateId)).orderBy(desc(GT().number));
  return rows.map(({ g, title }) => ({ estimateId: g.estimateId, number: g.number, title, totalCents: g.totalCents, edits: g.edits, preparedAt: g.preparedAt?.toISOString() ?? null }));
}

const n3 = (x: number | null | undefined) => (x === null || x === undefined ? "—" : String(Math.round(x * 1000) / 1000));
const eur = (c: number | null | undefined) => (c === null || c === undefined ? "—" : (c / 100).toFixed(2));

/**
 * The hand edits a document holds: a suggested value (`sv`) the person changed, a row added by hand, a typed montage. Only what is in
 * the document — nothing inferred. «Окно 1 · Virtuve · Audums Blek 24: количество 5.2 → 5.6».
 */
export function handEdits(doc: EstimateDoc): string[] {
  const out: string[] = [];
  doc.positions.forEach((p, i) => {
    const where = [t("formulas.golden.window", { n: i + 1 }), p.room.trim()].filter(Boolean).join(" · ");
    for (const b of p.blocks) for (const [k, l] of Object.entries(b.lines)) {
      if (!l.sv) continue;
      const name = `${k === "fabric" ? "Audums" : k === "work" ? "Darbs" : k === "tape" ? "Lenta" : "Furnitūra"}${l.name ? ` ${l.name}` : ""}`;
      if (l.qty !== null && Math.abs(l.qty - l.sv.qty) > 1e-9) out.push(`${where} · ${name}: ${t("formulas.golden.qty")} ${n3(l.sv.qty)} → ${n3(l.qty)}${l.qf ? ` (= ${l.qf})` : ""}`);
      if (l.price !== null && l.price !== l.sv.price) out.push(`${where} · ${name}: ${t("formulas.golden.price")} ${eur(l.sv.price)} → ${eur(l.price)} €`);
      if (l.name !== l.sv.name) out.push(`${where} · ${k}: ${t("formulas.golden.name")} «${l.sv.name}» → «${l.name}»`);
    }
    for (const e of p.extras) {
      const name = [e.name, e.variant].filter(Boolean).join(" ");
      if (!e.sv) { if (p.smart) out.push(`${where} · ${t("formulas.golden.added")}: ${name} ${n3(e.qty)} ${e.unit} × ${eur(e.price)} €`); continue; }
      if (e.qty !== null && Math.abs(e.qty - e.sv.qty) > 1e-9) out.push(`${where} · ${name}: ${t("formulas.golden.qty")} ${n3(e.sv.qty)} → ${n3(e.qty)}${e.qf ? ` (= ${e.qf})` : ""}`);
      if (e.price !== e.sv.price) out.push(`${where} · ${name}: ${t("formulas.golden.price")} ${eur(e.sv.price)} → ${eur(e.price)} €`);
    }
    for (const r of p.smart?.removed ?? []) out.push(`${where} · ${t("formulas.golden.removed")}: ${r.replace(/^[kn]:/, "").replace(/\|/g, " ")}`);
    if (p.montage.price !== null && p.montage.sv !== undefined && p.montage.price !== p.montage.sv) out.push(`${where} · ${t("formulas.golden.montage")}: ${eur(p.montage.sv)} → ${eur(p.montage.price)} €`);
  });
  return out.slice(0, 80);
}

/**
 * One-off (run by scripts/migrate.ts, idempotent): every golden estimate gets its lines and totals as computed now, the hand edits found
 * in it, and its worked example in the knowledge base (`estimate_learning.example`: the description and the final estimate, the same
 * shape the parser's examples have). An estimate whose draft differs from its final document is queued for the learner (it writes 0–3
 * general rules from that diff, deduped against the lessons). Nothing is invented: only what the documents hold.
 */
export async function prepareGolden(now = new Date()): Promise<{ prepared: number; examples: number; queued: number }> {
  const rows = await db().select({ g: GT(), e: schema.estimates }).from(GT()).innerJoin(schema.estimates, eq(schema.estimates.id, GT().estimateId)).where(isNull(GT().preparedAt));
  const out = { prepared: 0, examples: 0, queued: 0 };
  if (!rows.length) return out;
  const { loadCatalog, rulesFor } = await import("../service");
  const catalog = await loadCatalog();
  const shape = await import("../learn-shape");
  for (const { g, e } of rows) {
    try {
      const rules = await rulesFor(e);
      const r = calcEstimate(e.doc, rules, catalog);
      const lines: string[] = [];
      e.doc.positions.forEach((p, i) => {
        const pr = r.positions[i];
        const where = [t("formulas.golden.window", { n: i + 1 }), p.room.trim()].filter(Boolean).join(" · ");
        pr.blocks.forEach((b) => b.lines.forEach((l) => { if (l.qty) lines.push(`${where} · ${l.key}${l.name ? ` ${l.name}` : ""}: ${n3(l.qty)} × ${eur(l.price)} = ${eur(l.total)} €`); }));
        p.extras.forEach((x, j) => lines.push(`${where} · ${[x.name, x.variant].filter(Boolean).join(" ")}: ${n3(pr.extras[j].qty)} × ${eur(x.price)} = ${eur(pr.extras[j].total)} €`));
        if (pr.montage) lines.push(`${where} · Montāža: ${eur(pr.montage)} €`);
      });
      const snapshot = { ...(g.snapshot ?? {}), sourceText: e.sourceText, inputs: e.doc.positions.map((p) => p.smart?.input ?? null), lines: lines.slice(0, 200), totals: { total: r.totalWithDiscount, positions: r.positions.map((p) => p.total) } };
      await db().update(GT()).set({ snapshot, totalCents: r.totalWithDiscount, edits: handEdits(e.doc), preparedAt: now }).where(eq(GT().estimateId, g.estimateId));
      out.prepared++;
      const [lr] = await db().select().from(schema.estimateLearning).where(eq(schema.estimateLearning.estimateId, e.id));
      if (lr) {
        const final = shape.shapeOf(e.doc);
        const set: Partial<typeof schema.estimateLearning.$inferInsert> = {};
        if (!lr.example && lr.sourceText.trim()) { set.example = { text: shape.scrubText(lr.sourceText, e.doc.client), result: shape.exampleResult(final), kinds: shape.kindsOfText(lr.sourceText) }; out.examples++; }
        const diff = shape.diffShapes(shape.asShape(lr.base ?? lr.draft), final);
        if (diff.length && !lr.dueAt) { set.dueAt = now; out.queued++; }
        if (Object.keys(set).length) await db().update(schema.estimateLearning).set({ ...set, updatedAt: now }).where(eq(schema.estimateLearning.estimateId, e.id));
      }
    } catch (err) { console.error("[estimate-golden] prepare", e.number, (err as Error).message); }
  }
  return out;
}
