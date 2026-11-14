/**
 * Money is handled as integer cents (EUR only). Never add numeric(12,2) strings or floats:
 * convert with toCents(), calculate with the helpers here, store with centsToDecimal().
 */

/** Integer number of cents. */
export type Cents = number;

/** Divide with rounding half away from zero (integers only). */
export function roundDiv(n: number, d: number): number {
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) throw new RangeError("roundDiv: bad arguments");
  const neg = (n < 0) !== (d < 0);
  const a = Math.abs(n), b = Math.abs(d);
  const q = Math.floor(a / b);
  const r = a - q * b;
  const res = r * 2 >= b ? q + 1 : q;
  return neg ? -res : res;
}

/** Parse a user-typed amount: "1 240,50", "1240.5", "1.240,50", "€ 12", "-5". Returns cents or null if not a number. */
export function parseMoney(input: string | number | null | undefined): Cents | null {
  if (input === null || input === undefined) return null;
  if (typeof input === "number") return Number.isFinite(input) ? toCents(input) : null;
  let s = input.replace(/[\s  €]/g, "").replace(/eur$/i, "");
  if (!s) return null;
  let sign = 1;
  if (s.startsWith("-") || s.startsWith("−")) { sign = -1; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);
  if (!/^[\d.,]+$/.test(s)) return null;
  const lastDot = s.lastIndexOf("."), lastComma = s.lastIndexOf(",");
  const sepPos = Math.max(lastDot, lastComma);
  let intPart = s, frac = "";
  if (sepPos >= 0) {
    const sepChar = s[sepPos];
    const count = s.split(sepChar).length - 1;
    const bothKinds = lastDot >= 0 && lastComma >= 0;
    const tail = s.slice(sepPos + 1), head = s.slice(0, sepPos);
    // "1.240" (one dot, 3 digits, short non-zero head) is read as thousands; "1,240" as 1.24 (comma = decimal in LV/RU).
    const dotThousands = !bothKinds && count === 1 && sepChar === "." && tail.length === 3 && /^[1-9]\d{0,2}$/.test(head);
    if (!bothKinds && count > 1) { intPart = s.split(sepChar).join(""); } // "1.240.500"
    else if (dotThousands) { intPart = head + tail; }
    else { intPart = head.replace(/[.,]/g, ""); frac = tail; }
  }
  if (!/^\d*$/.test(intPart) || !/^\d*$/.test(frac) || (!intPart && !frac)) return null;
  if (frac.length > 2) {
    // more than 2 decimals: round half up on the third digit
    const base = Number(intPart || "0") * 100 + Number(frac.slice(0, 2).padEnd(2, "0"));
    return sign * (base + (Number(frac[2]) >= 5 ? 1 : 0));
  }
  return sign * (Number(intPart || "0") * 100 + Number(frac.padEnd(2, "0") || "0"));
}

/** Convert a decimal string ("12.50", from numeric columns) or a number to cents. */
export function toCents(v: string | number | null | undefined): Cents {
  if (v === null || v === undefined || v === "") return 0;
  if (typeof v === "number") return Math.round(v * 100 + (v < 0 ? -1e-9 : 1e-9));
  const m = /^(-?)(\d+)(?:\.(\d{0,2})\d*)?$/.exec(v.trim());
  if (!m) {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new RangeError(`toCents: not a number: ${v}`);
    return toCents(n);
  }
  const cents = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0") || "0");
  return m[1] ? -cents : cents;
}

/** Cents to the decimal string stored in numeric(12,2) columns: 1234 -> "12.34". */
export function centsToDecimal(c: Cents): string {
  const neg = c < 0;
  const a = Math.abs(Math.round(c));
  return `${neg ? "-" : ""}${Math.floor(a / 100)}.${String(a % 100).padStart(2, "0")}`;
}

/** Display: 124050 -> "1 240,50 €" (thin non-breaking spaces; whole amounts drop the decimals unless forced). */
export function fmtMoney(c: Cents, opts: { decimals?: "auto" | "always"; symbol?: boolean } = {}): string {
  const neg = c < 0;
  const a = Math.abs(Math.round(c));
  const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const frac = a % 100;
  const showFrac = opts.decimals === "always" || frac !== 0;
  const body = `${whole}${showFrac ? `,${String(frac).padStart(2, "0")}` : ""}`;
  return `${neg ? "−" : ""}${body}${opts.symbol === false ? "" : " €"}`;
}
export const fmt = fmtMoney;

/** Sum of cents. */
export function sumCents(list: Cents[]): Cents {
  return list.reduce((s, x) => s + x, 0);
}

/** Percent is given as a number with up to 2 decimals (e.g. 21, 12.5). Result rounded half up, once. */
export function percentOf(c: Cents, percent: number): Cents {
  const bp = Math.round(percent * 100); // basis points
  return roundDiv(c * bp, 10_000);
}

/** One quote line: quantity may be fractional (0.5 m steps), price in cents. */
export function lineTotal(qty: number, priceCents: Cents): Cents {
  const q = Math.round(qty * 1000); // thousandths
  return roundDiv(q * priceCents, 1000);
}

/** Split a gross (VAT-inclusive) amount: net = gross / (1 + rate), vat = gross - net. */
export function splitVat(gross: Cents, ratePercent: number): { net: Cents; vat: Cents; gross: Cents } {
  const bp = Math.round(ratePercent * 100);
  const net = roundDiv(gross * 10_000, 10_000 + bp);
  return { net, vat: gross - net, gross };
}

/** Add VAT to a net amount. */
export function addVat(net: Cents, ratePercent: number): { net: Cents; vat: Cents; gross: Cents } {
  const vat = percentOf(net, ratePercent);
  return { net, vat, gross: net + vat };
}

export type VatSettings = { mode: "included" | "excluded" | "off"; rate: number };

export type TotalsInput = {
  lines: { qty: number; price: Cents }[];
  discountPercent?: number;
  prepayPercent?: number;
  vat?: VatSettings;
};
export type Totals = {
  subtotal: Cents; discount: Cents; total: Cents; prepay: Cents; balance: Cents;
  /** Net / VAT split of `total`; null when VAT is off. */
  vat: { net: Cents; vat: Cents } | null;
};

/**
 * Quote totals. The discount is rounded once from the subtotal (not per line).
 * VAT "included": prices already contain VAT, total = subtotal - discount, VAT is shown inside it.
 * VAT "excluded": VAT is added on top of the discounted subtotal.
 */
export function quoteTotals(input: TotalsInput): Totals {
  const subtotal = sumCents(input.lines.map((l) => lineTotal(l.qty, l.price)));
  const discount = input.discountPercent ? percentOf(subtotal, input.discountPercent) : 0;
  const afterDiscount = subtotal - discount;
  const vatCfg = input.vat ?? { mode: "off" as const, rate: 0 };
  let total = afterDiscount;
  let vat: Totals["vat"] = null;
  if (vatCfg.mode === "included") {
    const sp = splitVat(afterDiscount, vatCfg.rate);
    vat = { net: sp.net, vat: sp.vat };
  } else if (vatCfg.mode === "excluded") {
    const ad = addVat(afterDiscount, vatCfg.rate);
    total = ad.gross;
    vat = { net: ad.net, vat: ad.vat };
  }
  const prepay = input.prepayPercent ? percentOf(total, input.prepayPercent) : 0;
  return { subtotal, discount, total, prepay, balance: total - prepay, vat };
}
