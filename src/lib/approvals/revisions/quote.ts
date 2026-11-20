/**
 * Версия 2 для КП (`quote.send`, `discount`, `quote.draft`): состав, количество, скидка, предоплата, сумма.
 *
 * Деньги считает только код. ИИ читает комментарий и выбирает ДЕЙСТВИЯ (убрать позицию, поставить количество, скидку, добавить
 * позицию каталога); любое число в его ответе обязано быть в комментарии владельца. Цены новых позиций берутся из каталога,
 * итог, скидку «под сумму» и предоплату считает `quoteTotals`. Лимиты проверяются заново по сегодняшней политике (`describeQuoteState`):
 * сумма или скидка выше порога — красная проверка на карточке, вид карточки меняется (`quote.send` / `discount`), «Да» решает
 * тот, у кого есть право на эту сумму. Отправленное КП не меняется: только черновик.
 */
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import type { Approval, ApprovalCheck, Quote, QuoteLine } from "@/lib/db/schema";
import { defineAgent } from "@/lib/ai/define-agent";
import { HttpError } from "@/lib/auth";
import { UserError } from "@/lib/crm/errors";
import { fmtMoney, quoteTotals, toCents } from "@/lib/money";
import { normalizeLines, vatSettings } from "@/lib/quote";
import { t as tl } from "@/i18n";
import { getApprovalPolicy, type ApprovalPolicy } from "../policy";
import { describeQuoteState, quoteFingerprint } from "../describe";
import { digitsOf } from "./text";
import { refuse, type PrepareOutcome, type RevisionHandler } from "./types";

export const QuoteReviseInput = z.object({ approvalId: z.string().uuid(), comment: z.string().max(2000) });
export type QuoteReviseInput = z.infer<typeof QuoteReviseInput>;
export const QuoteReviseOutput = z.object({
  remove_lines: z.array(z.number().int().min(1)).max(20).default([]).meta({ title: "Убрать позиции", description: "Номера строк" }),
  set_qty: z.array(z.object({ line: z.number().int().min(1), qty: z.number().positive().max(100000) })).max(20).default([]).meta({ title: "Новое количество" }),
  set_price_eur: z.array(z.object({ line: z.number().int().min(1), price: z.number().min(0).max(1_000_000) })).max(20).default([]).meta({ title: "Новая цена строки, €" }),
  add_items: z.array(z.object({ price_item_id: z.string().max(60), qty: z.number().positive().max(100000) })).max(10).default([]).meta({ title: "Добавить из каталога" }),
  discount_percent: z.number().min(0).max(100).nullable().default(null).meta({ title: "Скидка, %" }),
  discount_preset: z.string().max(80).nullable().default(null).meta({ title: "Пресет скидки (только черновик КП)" }),
  target_total_eur: z.number().positive().max(10_000_000).nullable().default(null).meta({ title: "Нужная итоговая сумма, €" }),
  prepay_percent: z.number().min(0).max(100).nullable().default(null).meta({ title: "Предоплата, %" }),
  changes: z.string().max(160).meta({ title: "Что изменено", description: "Одна фраза по-русски" }),
  not_done: z.string().max(160).default("").meta({ title: "Что не получилось сделать", description: "Пусто, если сделано всё" }),
});
export type QuoteReviseOutput = z.infer<typeof QuoteReviseOutput>;

export const QUOTE_REVISE_RULES = [
  "You turn the owner's comment on a commercial offer (quote) into a list of ACTIONS. You never compute money: the system recalculates the total, the discount and the prepayment itself.",
  "Lines are numbered in facts.lines (line = that number). Use only these actions: remove_lines, set_qty, set_price_eur, add_items (price_item_id from facts.catalog; the price comes from the catalog), discount_percent, discount_preset (only if facts.discount_presets is given; use a label from it), target_total_eur (when the owner names the desired total), prepay_percent.",
  "Every number you output (quantity, price, percent, total) must be written in the owner's comment. Never invent or round numbers. Leave a field empty when the comment does not ask for it.",
  "If the comment asks for something these actions cannot do, say so in not_done and do not guess. In `changes` write one short sentence in Russian: what you did.",
  "Rules of the owner (facts.owner_rules), if present, are mandatory.",
].join("\n");

const r2 = (n: number) => Math.round(n * 100) / 100;
const numberInComment = (n: number, comment: string) => digitsOf(comment).has(String(n).replace(/\D/g, ""));
const ZERO_WORDS = /(без скидк|убер\S* скидк|отмен\S* скидк|сн(?:им|ять|ими)\S* скидк|скидк\S* не нужн|скидк\S* ?(?:0|ноль)|bez atlaid|no discount)/i;

type CatalogItem = { id: string; name: string; unit: string; price: number };
export type QuoteWork = { lines: QuoteLine[]; discountPercent: number; prepayPercent: number };
export type OpsResult = { ok: true; work: QuoteWork; unsupported?: string } | { ok: false; message: string };

/**
 * Чистое применение действий ИИ к КП. Все числа сверяются с комментарием; цены новых позиций — из каталога; «под сумму» считает код.
 * `vat` — режим PVN, как в `computeTotals` (итог сравнивается с тем, что увидит клиент).
 */
export function applyQuoteOps(work: QuoteWork, out: QuoteReviseOutput, comment: string, o: { catalog: Map<string, CatalogItem>; vat: { mode: "included" | "excluded" | "off"; rate: number }; allowPriceEdit: boolean; presetPercent?: number | null }): OpsResult {
  let lines = work.lines.map((l) => ({ ...l }));
  const n = lines.length;
  const bad = (m: string): OpsResult => ({ ok: false, message: m });
  const inRange = (i: number) => i >= 1 && i <= n;
  for (const i of out.remove_lines) if (!inRange(i)) return bad(tl("decisions.revise.quoteBadLine", { line: i }));
  for (const q of out.set_qty) {
    if (!inRange(q.line)) return bad(tl("decisions.revise.quoteBadLine", { line: q.line }));
    if (!numberInComment(q.qty, comment)) return bad(tl("decisions.revise.quoteNumberNotInComment", { value: q.qty }));
  }
  for (const p of out.set_price_eur) {
    if (!o.allowPriceEdit) return bad(tl("decisions.revise.quotePriceFromCatalog"));
    if (!inRange(p.line)) return bad(tl("decisions.revise.quoteBadLine", { line: p.line }));
    if (!numberInComment(p.price, comment)) return bad(tl("decisions.revise.quoteNumberNotInComment", { value: p.price }));
  }
  for (const a of out.add_items) {
    if (!o.catalog.has(a.price_item_id)) return bad(tl("decisions.revise.quoteNoCatalogItem"));
    if (!numberInComment(a.qty, comment)) return bad(tl("decisions.revise.quoteNumberNotInComment", { value: a.qty }));
  }
  if (out.discount_percent !== null && out.discount_percent !== 0 && !numberInComment(out.discount_percent, comment)) return bad(tl("decisions.revise.quoteNumberNotInComment", { value: out.discount_percent }));
  if (out.discount_percent === 0 && !ZERO_WORDS.test(comment) && !numberInComment(0, comment)) return bad(tl("decisions.revise.quoteDiscountZero"));
  if (out.prepay_percent !== null && !numberInComment(out.prepay_percent, comment)) return bad(tl("decisions.revise.quoteNumberNotInComment", { value: out.prepay_percent }));
  if (out.target_total_eur !== null && !numberInComment(out.target_total_eur, comment)) return bad(tl("decisions.revise.quoteNumberNotInComment", { value: out.target_total_eur }));

  for (const q of out.set_qty) lines[q.line - 1].qty = q.qty;
  for (const p of out.set_price_eur) lines[p.line - 1].price = p.price;
  const drop = new Set(out.remove_lines);
  lines = lines.filter((_l, i) => !drop.has(i + 1));
  for (const a of out.add_items) { const c = o.catalog.get(a.price_item_id)!; lines.push({ title: c.name, qty: a.qty, unit: c.unit, price: c.price }); }
  if (!lines.length) return bad(tl("decisions.revise.quoteNoLines"));
  try { lines = normalizeLines(lines); } catch (e) { return bad(e instanceof HttpError ? e.message : tl("decisions.revise.quoteBadLines")); }
  if (!lines.length) return bad(tl("decisions.revise.quoteNoLines"));

  let discountPercent = o.presetPercent ?? out.discount_percent ?? work.discountPercent;
  const prepayPercent = out.prepay_percent ?? work.prepayPercent;
  const totalAt = (p: number) => quoteTotals({ lines: lines.map((l) => ({ qty: l.qty, price: toCents(l.price) })), discountPercent: p, prepayPercent, vat: o.vat }).total;
  if (out.target_total_eur !== null) {
    const target = Math.round(out.target_total_eur * 100);
    const full = totalAt(0);
    if (target > full) return bad(tl("decisions.revise.quoteTargetAbove", { total: fmtMoney(full) }));
    if (target === full) discountPercent = 0;
    else {
      let lo = 0, hi = 100;
      for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (totalAt(mid) > target) lo = mid; else hi = mid; }
      let p = Math.ceil(hi * 100) / 100;
      while (p < 100 && totalAt(p) > target) p = r2(p + 0.01);
      if (totalAt(p) > target) return bad(tl("decisions.revise.quoteTargetUnreachable"));
      discountPercent = r2(p);
    }
  }
  if (discountPercent < 0 || discountPercent > 100 || prepayPercent < 0 || prepayPercent > 100) return bad(tl("decisions.revise.quoteBadPercent"));
  if (totalAt(discountPercent) <= 0) return bad(tl("decisions.revise.quoteZeroTotal"));
  const next: QuoteWork = { lines, discountPercent: r2(discountPercent), prepayPercent: r2(prepayPercent) };
  if (JSON.stringify(next) === JSON.stringify(work)) return bad(tl("decisions.revise.quoteNoChange"));
  return { ok: true, work: next, unsupported: out.not_done || undefined };
}

/** Текст «Было / Стало» для КП: строки, скидка, итог (число — из кода). */
export function quoteText(w: QuoteWork, total: number): string {
  const rows = w.lines.map((l, i) => `${i + 1}. ${l.title} — ${l.qty} ${l.unit} × ${l.price} €`);
  if (w.discountPercent) rows.push(tl("decisions.revise.quoteDiscountLine", { pct: w.discountPercent }));
  rows.push(tl("decisions.revise.quoteTotalLine", { total: fmtMoney(total, { decimals: "always" }) }));
  return rows.join("\n");
}

const SEND_KINDS = ["quote.send", "discount"] as const;
const isSend = (k: string) => (SEND_KINDS as readonly string[]).includes(k);

async function catalogOf(): Promise<Map<string, CatalogItem>> {
  const { loadCatalog } = await import("@/lib/messaging/facts");
  const rows = await loadCatalog("homestory");
  return new Map(rows.filter((r) => r.id && r.price !== null).map((r) => [r.id!, { id: r.id!, name: r.name, unit: r.unit ?? "", price: r.price as number }]));
}

type DraftPayload = { lines: { price_item_id: string; qty: number; note?: string }[]; discount_preset: string | null };
const draftPayload = (a: Approval): DraftPayload | null => {
  const p = (a.editedPayload ?? a.payload) as Partial<DraftPayload>;
  return Array.isArray(p.lines) && p.lines.length ? { lines: p.lines as DraftPayload["lines"], discount_preset: typeof p.discount_preset === "string" ? p.discount_preset : null } : null;
};

type Loaded =
  | { mode: "send"; quote: Quote; work: QuoteWork; who: string }
  | { mode: "draft"; work: QuoteWork; payload: DraftPayload; catalog: Map<string, CatalogItem>; presets: { label: string; percent: number }[]; prepay: number; who: string; number: string };

async function whoOf(orderId: string | null): Promise<string> {
  if (!orderId) return "";
  const [o] = await db().select({ name: schema.contacts.name }).from(schema.orders).leftJoin(schema.contacts, eq(schema.contacts.id, schema.orders.contactId)).where(eq(schema.orders.id, orderId));
  return o?.name ?? "";
}

async function load(a: Approval): Promise<Loaded | null> {
  if (isSend(a.kind) && a.entityType === "quote" && a.entityId) {
    const [q] = await db().select().from(schema.quotes).where(eq(schema.quotes.id, a.entityId));
    if (!q) return null;
    return { mode: "send", quote: q, work: { lines: q.lines, discountPercent: Number(q.discountPercent), prepayPercent: Number(q.prepayPercent) }, who: await whoOf(q.orderId) };
  }
  if (a.kind === "quote.draft" && a.entityType === "order" && a.entityId) {
    const payload = draftPayload(a);
    if (!payload) return null;
    const { getSetting } = await import("@/lib/settings");
    const [catalog, presets, prepay, [o]] = await Promise.all([catalogOf(), getSetting("homestory.discountPresets"), getSetting("homestory.prepayPercent"),
      db().select({ number: schema.orders.number }).from(schema.orders).where(eq(schema.orders.id, a.entityId))]);
    const lines = payload.lines.map((l): QuoteLine => { const c = catalog.get(l.price_item_id); return { title: c ? (l.note?.trim() ? `${c.name}: ${l.note.trim()}` : c.name) : l.price_item_id, qty: l.qty, unit: c?.unit ?? "", price: c?.price ?? 0 }; });
    const preset = presets.find((p) => p.label === payload.discount_preset);
    return { mode: "draft", payload, catalog, presets, prepay: Number(prepay), who: await whoOf(null), number: String(o?.number ?? ""), work: { lines, discountPercent: preset?.percent ?? 0, prepayPercent: Number(prepay) } };
  }
  return null;
}

export const quoteReviseAgent = defineAgent<QuoteReviseInput, QuoteReviseOutput>({
  key: "card_quote_reviser", version: 1, title: "Версия 2 КП по комментарию",
  purpose: "Turn the owner's comment on a quote into actions (remove, quantity, discount, add a catalog item); the system recalculates the money.",
  input: QuoteReviseInput, output: QuoteReviseOutput, model: "fast", feature: "revision", manualStep: false, approval: null,
  instructions: QUOTE_REVISE_RULES,
  budgetHint: { maxOutputTokens: 800, timeoutMs: 40_000 },
  async context(_e, input) {
    const [a] = await db().select().from(schema.approvals).where(eq(schema.approvals.id, input.approvalId));
    const l = a ? await load(a) : null;
    if (!a || !l) throw new Error(tl("decisions.revise.kartochkuNelzyaPeredelat"));
    const catalog = l.mode === "draft" ? l.catalog : await catalogOf();
    const { lessonsFor } = await import("@/lib/ai/loop");
    const rules = (await lessonsFor("quote_drafter", "homestory", "quote.send").catch(() => [])).map((r) => r.rule);
    return {
      business: "homestory", classes: ["C1"],
      facts: {
        kind: a.kind, owner_comment: input.comment.slice(0, 600),
        lines: l.work.lines.map((x, i) => ({ line: i + 1, title: x.title, qty: x.qty, unit: x.unit, price_eur: x.price })),
        discount_percent: l.work.discountPercent, prepay_percent: l.work.prepayPercent,
        catalog: [...catalog.values()].slice(0, 80).map((c) => ({ price_item_id: c.id, name: c.name, unit: c.unit })),
        ...(l.mode === "draft" ? { discount_presets: l.presets.map((p) => p.label) } : {}),
        ...(rules.length ? { owner_rules: rules } : {}),
      },
    };
  },
});

const sha = (v: string) => Buffer.from(v).toString("base64url").slice(0, 16);

export const quoteHandler: RevisionHandler = {
  kinds: ["quote.send", "discount", "quote.draft"],

  async refusal(a) {
    const l = await load(a);
    if (!l) return tl("decisions.revise.refuseQuoteGone");
    if (l.mode === "send" && l.quote.status !== "draft") return tl("decisions.revise.refuseQuoteSent");
    return null;
  },

  async prepare(a, comment): Promise<PrepareOutcome> {
    const l = await load(a);
    if (!l) return refuse(tl("decisions.revise.refuseQuoteGone"));
    if (l.mode === "send" && l.quote.status !== "draft") return refuse(tl("decisions.revise.refuseQuoteSent"));
    const { runAgent } = await import("@/lib/ai/run-agent");
    const { SYSTEM } = await import("@/lib/mutate");
    const r = await runAgent<QuoteReviseInput, QuoteReviseOutput>("card_quote_reviser", { type: "approval", id: a.id }, { approvalId: a.id, comment }, SYSTEM, {
      idempotencyKey: `revise:${a.id}:${sha(comment)}`, business: "homestory", noManualStep: true,
    });
    const badAnswer = tl("decisions.revise.badAnswer");
    if (r.mode !== "ai" && (r.reason === "ai_failed" || r.issues?.length)) return { ok: false, code: "bad_answer", message: badAnswer };
    if (r.mode !== "ai" || !r.output) return { ok: false, code: "ai_unavailable", message: tl("decisions.revise.aiUnavailable", { reason: r.reasonText ?? tl("decisions.revise.noAnswer") }) };
    const out = r.output;
    const vat = await vatSettings();
    const catalog = l.mode === "draft" ? l.catalog : await catalogOf();
    const presets = l.mode === "draft" ? l.presets : [];
    // пресет скидки черновика: только из списка, процент берёт код; название или процент должны быть в комментарии
    let presetPercent: number | null = null;
    if (l.mode === "draft" && out.discount_preset) {
      const preset = presets.find((p) => p.label === out.discount_preset);
      if (!preset) return { ok: false, code: "bad_answer", message: tl("decisions.revise.quoteNoPreset") };
      if (!numberInComment(preset.percent, comment) && !comment.toLowerCase().includes(preset.label.toLowerCase())) return { ok: false, code: "bad_answer", message: tl("decisions.revise.quoteNumberNotInComment", { value: preset.percent }) };
      presetPercent = preset.percent;
    }
    const ops = applyQuoteOps(l.work, { ...out, discount_preset: null, ...(presetPercent !== null ? { discount_percent: null } : {}) }, comment,
      { catalog, vat: { mode: vat.mode, rate: vat.rate }, allowPriceEdit: l.mode === "send", presetPercent });
    if (!ops.ok) return { ok: false, code: "bad_answer", message: ops.message };
    if (l.mode === "draft" && ops.work.discountPercent !== l.work.discountPercent && ops.work.discountPercent !== 0 && !presets.some((p) => p.percent === ops.work.discountPercent)) {
      return { ok: false, code: "bad_answer", message: tl("decisions.revise.quoteDraftPresetOnly") };
    }
    const next = ops.work;
    const totalsOf = (w: QuoteWork) => quoteTotals({ lines: w.lines.map((x) => ({ qty: x.qty, price: toCents(x.price) })), discountPercent: w.discountPercent, prepayPercent: w.prepayPercent, vat: { mode: vat.mode, rate: vat.rate } });
    const was = totalsOf(l.work), now = totalsOf(next);
    const policy = await getApprovalPolicy();
    const changes = [r.output.changes || tl("decisions.revise.quoteChanged"), ops.unsupported ? tl("decisions.revise.quoteNotDone", { what: ops.unsupported }) : ""].filter(Boolean).join(". ");
    const recalculated: ApprovalCheck = { label: tl("decisions.revise.quoteRecalculated"), ok: true };

    if (l.mode === "send") {
      const q = l.quote;
      const state = { ...q, lines: next.lines, discountPercent: String(next.discountPercent), prepayPercent: String(next.prepayPercent) };
      const d = describeQuoteState(state, now, l.who, policy);
      const overTotal = now.total > policy.thresholds.quote_cents, overDisc = next.discountPercent > policy.thresholds.discount_pct;
      const kind = overTotal ? "quote.send" : overDisc ? "discount" : a.kind;
      const before = quoteFingerprint(q);
      return {
        ok: true, plan: {
          aiRunId: r.runId, changes, kind, title: d.title, summary: d.summary, preview: d.preview, checks: [...d.checks, recalculated], risk: d.risk, amountCents: d.amountCents,
          was: { title: a.title, text: quoteText(l.work, was.total) }, now: { title: d.title, text: quoteText(next, now.total) },
          async apply(tx) {
            const [cur] = await tx.select().from(schema.quotes).where(eq(schema.quotes.id, q.id)).for("update");
            if (!cur || cur.status !== "draft") throw new UserError(tl("decisions.revise.refuseQuoteSent"), 409);
            if (quoteFingerprint(cur) !== before) throw new UserError(tl("decisions.revise.quoteChangedMeanwhile"), 409);
            const [row] = await tx.update(schema.quotes).set({ lines: next.lines, discountPercent: String(next.discountPercent), prepayPercent: String(next.prepayPercent) })
              .where(and(eq(schema.quotes.id, q.id), eq(schema.quotes.status, "draft"))).returning();
            return row ? quoteFingerprint(row) : undefined;
          },
        },
      };
    }

    // quote.draft: правится заготовка в карточке; черновик КП появится после «Да», цены тогда снова из каталога
    const payload = l.payload;
    const removed = new Set(out.remove_lines), qtyBy = new Map(out.set_qty.map((x) => [x.line, x.qty]));
    const kept = payload.lines.map((x, i) => ({ x, n: i + 1 })).filter(({ n }) => !removed.has(n)).map(({ x, n }) => ({ ...x, qty: qtyBy.get(n) ?? x.qty }));
    const lines = [...kept, ...out.add_items.map((x) => ({ price_item_id: x.price_item_id, qty: x.qty, note: "" }))];
    const discountPreset = next.discountPercent === 0 ? null : (presets.find((p) => p.percent === next.discountPercent && (!out.discount_preset || p.label === out.discount_preset))?.label ?? null);
    const newPayload = { ...a.payload, lines, discount_preset: discountPreset };
    const overDisc = next.discountPercent > policy.thresholds.discount_pct, overTotal = now.total > policy.thresholds.quote_cents;
    const rows = [...next.lines.map((x, i) => [`${i + 1}. ${x.title}`, `${x.qty} ${x.unit} × ${fmtMoney(toCents(x.price))}`] as [string, string]),
      ...(next.discountPercent ? [[tl("decisions.revise.rowDiscount"), `${next.discountPercent} %${discountPreset ? ` («${discountPreset}»)` : ""}`] as [string, string]] : []), [tl("decisions.revise.rowTotal"), fmtMoney(now.total)]];
    const checks: ApprovalCheck[] = [
      ...(a.preview.revision ? a.checks.slice(0, -3) : a.checks),
      { label: tl("decisions.revise.checkTotal", { total: fmtMoney(now.total), cmp: overTotal ? ">" : "≤", limit: fmtMoney(policy.thresholds.quote_cents) }), ok: !overTotal },
      { label: tl("decisions.revise.checkDiscount", { pct: next.discountPercent, cmp: overDisc ? ">" : "≤", limit: policy.thresholds.discount_pct }), ok: !overDisc },
      recalculated,
    ];
    return {
      ok: true, plan: {
        aiRunId: r.runId, changes, title: a.title, payload: newPayload, preview: { ...a.preview, rows }, checks, risk: overTotal || overDisc ? "high" : a.risk, amountCents: now.total,
        entityVersion: a.entityVersion,
        was: { title: a.title, text: quoteText(l.work, was.total) }, now: { title: a.title, text: quoteText(next, now.total) },
      },
    };
  },
};
