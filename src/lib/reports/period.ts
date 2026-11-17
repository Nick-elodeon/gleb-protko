/**
 * Report periods (pure, no DB): a month «2026-10», a quarter «2026-Q4» or a year «2026». Dates are Riga calendar days «YYYY-MM-DD»;
 * `[from, to)` is half-open. The previous period has the same length (month → month, quarter → quarter, year → year).
 */
export type PeriodKind = "month" | "quarter" | "year";
export type Period = { key: string; kind: PeriodKind; from: string; to: string; label: string; prev: string; months: string[] };

const MONTHS = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];
const p2 = (n: number) => String(n).padStart(2, "0");
export const monthLabel = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

export const isMonthKey = (v: unknown): v is string => typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);

function addMonths(ym: string, delta: number): string {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}`;
}
export const shiftMonthKey = addMonths;

/** The months a period consists of, oldest first. */
function monthsOf(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from.slice(0, 7); `${m}-01` < to; m = addMonths(m, 1)) out.push(m);
  return out;
}

export function parsePeriod(raw: string | null | undefined): Period | null {
  const v = (raw ?? "").trim();
  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(v))) {
    const key = v, to = `${addMonths(key, 1)}-01`;
    return { key, kind: "month", from: `${key}-01`, to, label: monthLabel(key), prev: addMonths(key, -1), months: [key] };
  }
  if ((m = /^(\d{4})-Q([1-4])$/i.exec(v))) {
    const y = Number(m[1]), q = Number(m[2]);
    const from = `${y}-${p2((q - 1) * 3 + 1)}-01`;
    const to = q === 4 ? `${y + 1}-01-01` : `${y}-${p2(q * 3 + 1)}-01`;
    return { key: `${y}-Q${q}`, kind: "quarter", from, to, label: `${q} квартал ${y}`, prev: q === 1 ? `${y - 1}-Q4` : `${y}-Q${q - 1}`, months: monthsOf(from, to) };
  }
  if ((m = /^(\d{4})$/.exec(v))) {
    const y = Number(m[1]);
    return { key: String(y), kind: "year", from: `${y}-01-01`, to: `${y + 1}-01-01`, label: `${y} год`, prev: String(y - 1), months: monthsOf(`${y}-01-01`, `${y + 1}-01-01`) };
  }
  return null;
}

/** Same as `parsePeriod`, falls back to `fallbackMonth` for anything unreadable. */
export function periodOrDefault(raw: string | null | undefined, fallbackMonth: string): Period {
  return parsePeriod(raw) ?? (parsePeriod(fallbackMonth) as Period);
}

/** Previous / next period of the same kind (for the arrows on the page). */
export function neighbour(p: Period, delta: -1 | 1): string {
  if (p.kind === "month") return addMonths(p.key, delta);
  if (p.kind === "year") return String(Number(p.key) + delta);
  const [y, q] = p.key.split("-Q").map(Number);
  const n = (y * 4 + (q - 1)) + delta;
  return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`;
}

export const periodOfDate = (ymd: string) => ymd.slice(0, 7);
/** Day before `to`: the «end of period» date used for receivables. */
export function lastDay(p: Pick<Period, "to">): string {
  const d = new Date(`${p.to}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
