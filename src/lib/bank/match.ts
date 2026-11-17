/**
 * Matching of statement lines (pure functions, no database): incoming lines against open invoices and orders with a balance,
 * outgoing lines against existing expenses and a proposed expense category. Every suggestion carries a confidence
 * (high / medium / low) and the reasons in Russian. Nothing here applies anything: a person confirms.
 *
 * «Exact» (the only class «Подтвердить все точные» may touch) = the invoice number is found in the purpose / reference AND the amount
 * equals the invoice's remaining balance to the cent AND the currency is EUR.
 */
export type Confidence = "high" | "medium" | "low";
export const CONFIDENCE_LABEL: Record<Confidence, string> = { high: "Точное", medium: "Вероятное", low: "Возможное" };

export type MatchLine = { id: string; bookedOn: string; amountCents: number; currency: string; counterparty: string; purpose: string; reference: string };
export type InvoiceCand = { id: string; number: string; business: "polar" | "homestory"; orderId: string | null; totalCents: number; paidCents: number; buyerName: string; contactName: string };
export type OrderCand = { id: string; number: number; totalCents: number; paidCents: number; contactName: string };
export type ExpenseCand = { id: string; supplier: string; amountCents: number; spentOn: string | null; category: string; status: string; linkedLineId: string | null };

export type Suggestion = {
  type: "invoice" | "order" | "expense";
  id: string; label: string; confidence: Confidence; score: number; reasons: string[];
  /** Balance that is still open (invoice / order) or the expense amount. */
  remainingCents: number;
  /** Can this line be applied to the target as is (amount does not exceed the balance, EUR)? */
  applicable: boolean; note?: string;
  /** High-confidence invoice match: the only thing «Подтвердить все точные» applies. */
  exact: boolean;
};

const eur = (c: number) => (c / 100).toFixed(2).replace(".", ",") + " €";

// ------------------------------------------------------------------ text helpers

const ORG_WORDS = new Set(["sia", "as", "ik", "zs", "ooo", "ооо", "ltd", "llc", "gmbh", "oy", "ou", "sabiedriba", "individualais", "komersants", "the", "and", "un", "ip", "ип", "uab", "ab", "biedriba"]);

export function plain(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9а-яё]+/g, " ").trim();
}
const stem = (t: string) => (t.length > 5 ? t.slice(0, t.length - 2) : t.length > 4 ? t.slice(0, 4) : t);

export function nameTokens(s: string): string[] {
  return [...new Set(plain(s).split(" ").filter((t) => t.length >= 2 && !ORG_WORDS.has(t) && !/^\d+$/.test(t)).map(stem))];
}

/** 0 = no match, 1 = weak (one shared word or a surname), 2 = strong (all words of the shorter name, at least two words or a long single one). */
export function nameMatch(a: string, b: string): 0 | 1 | 2 {
  const ta = nameTokens(a), tb = nameTokens(b);
  if (!ta.length || !tb.length) return 0;
  const common = ta.filter((t) => tb.includes(t));
  if (!common.length || !common.some((t) => t.length >= 4)) return 0;
  const ratio = common.length / Math.min(ta.length, tb.length);
  if (ratio >= 1 && (common.length >= 2 || (ta.length === 1 && tb.length === 1 && common[0].length >= 5))) return 2;
  return ratio >= 0.5 ? 1 : 0;
}

/** Regex for an invoice number in free text: «PR-2026-0007», «PR 2026 7», «PR/2026/0007», «pr20260007»; not inside a longer number. */
export function invoiceNumberRegex(number: string): RegExp | null {
  const m = /^([A-Za-z0-9]{1,6})-(\d{4})-(\d{1,8})$/.exec(number.trim());
  if (!m) return null;
  const seq = String(Number(m[3]));
  return new RegExp(`(?<![A-Za-z0-9])${m[1]}[\\s\\-_/.]{0,2}${m[2]}[\\s\\-_/.]{0,2}0*${seq}(?![0-9])`, "i");
}

const dayNum = (d: string) => Math.round(Date.parse(`${d}T12:00:00Z`) / 86_400_000);

// ------------------------------------------------------------------ incoming

export function suggestForIncoming(line: MatchLine, invoices: InvoiceCand[], orders: OrderCand[], max = 5): Suggestion[] {
  if (line.amountCents <= 0) return [];
  const text = `${line.purpose} ${line.reference}`;
  const notEur = line.currency !== "EUR";
  const out: Suggestion[] = [];
  const invoiceOrders = new Set<string>();
  for (const inv of invoices) {
    const remaining = inv.totalCents - inv.paidCents;
    if (remaining <= 0) continue;
    const re = invoiceNumberRegex(inv.number);
    const hasNumber = !!re && re.test(text);
    const exactAmount = line.amountCents === remaining;
    const nm = Math.max(nameMatch(line.counterparty, inv.buyerName), nameMatch(line.counterparty, inv.contactName)) as 0 | 1 | 2;
    if (!hasNumber && !exactAmount && nm < 2) continue;
    const reasons: string[] = [];
    let score = 0;
    if (hasNumber) { reasons.push(`номер счёта ${inv.number} указан в назначении`); score += 100; }
    if (exactAmount) { reasons.push(`сумма ${eur(line.amountCents)} равна остатку по счёту`); score += 40; }
    else if (line.amountCents < remaining) { reasons.push(`сумма ${eur(line.amountCents)} меньше остатка ${eur(remaining)}: частичная оплата`); score += hasNumber ? 10 : 2; }
    else if (hasNumber) reasons.push(`сумма ${eur(line.amountCents)} больше остатка ${eur(remaining)}`);
    if (nm === 2) { reasons.push("плательщик совпадает с клиентом счёта"); score += 25; }
    else if (nm === 1) { reasons.push("имя плательщика похоже на клиента счёта"); score += 12; }
    const applicable = !notEur && line.amountCents <= remaining;
    const note = notEur ? `валюта ${line.currency}, не евро` : !applicable ? `сумма больше остатка (${eur(remaining)})` : undefined;
    const confidence: Confidence = hasNumber && exactAmount ? "high" : hasNumber || (exactAmount && nm >= 1) ? "medium" : "low";
    out.push({
      type: "invoice", id: inv.id, label: `Счёт ${inv.number} · ${inv.buyerName || inv.contactName}`, confidence, score, reasons, remainingCents: remaining, applicable, note,
      exact: confidence === "high" && applicable,
    });
    if (inv.orderId) invoiceOrders.add(inv.orderId);
  }
  for (const o of orders) {
    if (invoiceOrders.has(o.id)) continue; // the invoice of this order is already offered
    const remaining = o.totalCents - o.paidCents;
    if (remaining <= 0) continue;
    const hasNumber = new RegExp(`(?:заказ[а-я]*|order|pas[uū]t[iī]jum\\w*|№|nr\\.?|#)\\s*${o.number}(?![0-9])`, "i").test(text);
    const exactAmount = line.amountCents === remaining;
    const nm = nameMatch(line.counterparty, o.contactName);
    if (!hasNumber && !(exactAmount && nm >= 1) && nm < 2) continue;
    const reasons: string[] = [];
    let score = 0;
    if (hasNumber) { reasons.push(`заказ №${o.number} назван в назначении`); score += 60; }
    if (exactAmount) { reasons.push(`сумма равна остатку по заказу (${eur(remaining)})`); score += 30; }
    else if (line.amountCents < remaining) { reasons.push(`сумма меньше остатка ${eur(remaining)}: предоплата или часть`); score += 3; }
    if (nm === 2) { reasons.push("плательщик совпадает с клиентом заказа"); score += 25; } else if (nm === 1) { reasons.push("имя плательщика похоже на клиента заказа"); score += 12; }
    const applicable = !notEur && line.amountCents <= remaining;
    out.push({
      type: "order", id: o.id, label: `Заказ №${o.number} · ${o.contactName}`, confidence: hasNumber && exactAmount ? "medium" : hasNumber || exactAmount ? "medium" : "low",
      score, reasons, remainingCents: remaining, applicable, note: notEur ? `валюта ${line.currency}, не евро` : applicable ? undefined : `сумма больше остатка (${eur(remaining)})`, exact: false,
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

// ------------------------------------------------------------------ outgoing

export function suggestExpenseLinks(line: MatchLine, expenses: ExpenseCand[], max = 4): Suggestion[] {
  if (line.amountCents >= 0) return [];
  const amount = -line.amountCents;
  const out: Suggestion[] = [];
  for (const e of expenses) {
    if (e.amountCents !== amount || (e.linkedLineId && e.linkedLineId !== line.id)) continue;
    const diff = e.spentOn ? Math.abs(dayNum(e.spentOn) - dayNum(line.bookedOn)) : 99;
    const sup = Math.max(nameMatch(line.counterparty, e.supplier), nameMatch(line.purpose, e.supplier)) as 0 | 1 | 2;
    const reasons = [`сумма ${eur(amount)} совпадает`];
    if (e.spentOn) reasons.push(diff === 0 ? "дата та же" : `дата расхода отличается на ${diff} дн.`);
    if (sup) reasons.push(sup === 2 ? "поставщик совпадает" : "поставщик похож");
    let confidence: Confidence | null = null;
    if (diff <= 3 && sup >= 1) confidence = "high"; else if (diff <= 7 || sup >= 1) confidence = "medium"; else if (diff <= 45) confidence = "low";
    if (!confidence) continue;
    out.push({
      type: "expense", id: e.id, label: `Расход ${e.supplier || "без поставщика"} · ${e.spentOn ?? "без даты"}`, confidence, score: (confidence === "high" ? 100 : confidence === "medium" ? 60 : 20) - diff + sup * 10,
      reasons, remainingCents: e.amountCents, applicable: line.currency === "EUR", note: line.currency === "EUR" ? undefined : `валюта ${line.currency}, не евро`, exact: false,
    });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, max);
}

const CATEGORY_RULES: { key: string; words: string[] }[] = [
  { key: "rent", words: ["noma", "ires maksa", "rent", "аренда", "arenda"] },
  { key: "utilities", words: ["latvenergo", "elektr", "gaze", "gāze", "udens", "ūdens", "apkure", "tele2", "lmt", "bite ", "telia", "internet", "электро", "интернет", "rigas udens", "rīgas ūdens", "siltumtikli"] },
  { key: "marketing", words: ["facebook", "facebk", "meta ads", "instagram", "google ads", "tiktok", "reklam", "реклам"] },
  { key: "transport", words: ["omniva", "dpd", "venipak", "smartpost", "circle k", "neste", "viada", "degviela", "fuel", "taxi", "bolt", "uber", "citybee", "latvijas pasts", "kurjer", "kurier", "доставк"] },
  { key: "software", words: ["google workspace", "microsoft", "adobe", "canva", "notion", "openai", "anthropic", "github", "vercel", "zoom", "slack", "icloud", "apple.com", "figma", "cloudflare", "hosting", "domain", "abonement", "subscription"] },
  { key: "taxes", words: ["valsts ienemumu", "vid ", "vsaoi", "nodoklis", "nodokļ", "налог", "pvn"] },
  { key: "materials", words: ["audum", "tkan", "ткан", "fabric", "furnitur", "фурнитур", "dzija", "tekstil", "materiāl", "materials"] },
  { key: "equipment", words: ["instrument", "iekart", "equipment", "оборудован", "senukai", "ksenukai", "1a.lv", "elkor", "dateks", "depo"] },
  { key: "services", words: ["pakalpoj", "uznemumu ligum", "līgum", "ligum", "услуг", "konsult", "remont", "gramatved", "grāmatved", "komisij", "commission", "apkalposanas maksa"] },
];

export type CategorySuggestion = { key: string; reason: string };

/** A category for an outgoing line: past expenses of the same supplier first, then keywords; null = «выберите сами». */
export function suggestCategory(line: Pick<MatchLine, "counterparty" | "purpose">, past: { supplier: string; category: string }[], categoryKeys: string[]): CategorySuggestion | null {
  const votes = new Map<string, number>();
  for (const p of past) if (p.supplier && nameMatch(line.counterparty, p.supplier) === 2 && categoryKeys.includes(p.category)) votes.set(p.category, (votes.get(p.category) ?? 0) + 1);
  const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top) return { key: top[0], reason: `как у прошлых расходов этого поставщика (${top[1]})` };
  const hay = ` ${plain(`${line.counterparty} ${line.purpose}`)} `;
  const raw = `${line.counterparty} ${line.purpose}`.toLowerCase();
  for (const r of CATEGORY_RULES) {
    if (!categoryKeys.includes(r.key)) continue;
    const w = r.words.find((x) => hay.includes(` ${plain(x)}`) || raw.includes(x));
    if (w) return { key: r.key, reason: `по слову «${w.trim()}» в назначении` };
  }
  return null;
}
