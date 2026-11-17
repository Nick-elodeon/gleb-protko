/**
 * ISO 20022 camt.053 (bank-to-customer statement) → `ParsedStatement`. Also reads the same entry structure of camt.052 / camt.054.
 * Amounts are exact decimals (no floats). Counterparty is the debtor for incoming and the creditor for outgoing entries.
 * A reversal entry (`RvslInd = true`) flips the direction. Entries that are not booked (`PDNG`, `INFO`) are skipped.
 */
import { UserError } from "../crm/errors";
import { decodeBytes, assertTextFile } from "./decode";
import { all, at, deep, parseXml, txt, type XNode } from "./xml";
import { MAX_LINES, type ParsedLine, type ParsedStatement } from "./types";

export function decimalToCents(s: string): number | null {
  const m = /^\s*(-?)(\d{1,12})(?:\.(\d{1,6}))?\s*$/.exec(s);
  if (!m) return null;
  const frac = (m[3] ?? "").padEnd(2, "0");
  const extra = frac.slice(2);
  let c = Number(m[2]) * 100 + Number(frac.slice(0, 2));
  if (extra && Number(extra[0]) >= 5) c += 1;
  return m[1] ? -c : c;
}

/** ISO date or date-time → Riga calendar day. A bare date is kept as is. */
export function isoToRigaDay(s: string): string | null {
  const v = s.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?)(Z|[+-]\d{2}:?\d{2})?$/.exec(v);
  if (!m) return null;
  if (!m[3]) return m[1]; // local time without offset: the bank's own day
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? m[1] : new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Riga" }).format(d);
}

const dateOf = (n: XNode | undefined): string | null => (n ? isoToRigaDay(txt(n, "Dt") || txt(n, "DtTm")) : null);
const clean = (s: string) => s.replace(/\s+/g, " ").trim();

function balance(stmt: XNode, codes: string[]): number | null {
  for (const b of all(stmt, "Bal")) {
    const code = txt(b, "Tp", "CdOrPrtry", "Cd");
    if (!codes.includes(code)) continue;
    const c = decimalToCents(txt(b, "Amt"));
    if (c === null) continue;
    return txt(b, "CdtDbtInd") === "DBIT" ? -c : c;
  }
  return null;
}

function party(tx: XNode, incoming: boolean): { name: string; iban: string } {
  const rp = at(tx, "RltdPties");
  const side = incoming ? "Dbtr" : "Cdtr";
  const acct = incoming ? "DbtrAcct" : "CdtrAcct";
  const name = txt(rp, side, "Nm") || txt(rp, side, "Pty", "Nm") || txt(rp, incoming ? "UltmtDbtr" : "UltmtCdtr", "Nm");
  const iban = txt(rp, acct, "Id", "IBAN") || txt(rp, acct, "Id", "Othr", "Id");
  return { name: clean(name), iban: iban.replace(/\s/g, "").toUpperCase() };
}

function remittance(tx: XNode): { purpose: string; reference: string } {
  const rmt = at(tx, "RmtInf");
  const ustrd = all(rmt, "Ustrd").map((u) => clean(u.text)).filter(Boolean);
  const strd = all(rmt, "Strd");
  const refs = strd.map((s) => clean(txt(s, "CdtrRefInf", "Ref"))).filter(Boolean);
  const strdInfo = strd.flatMap((s) => all(s, "AddtlRmtInf").map((a) => clean(a.text))).filter(Boolean);
  const e2e = txt(at(tx, "Refs"), "EndToEndId");
  const reference = refs[0] || (e2e && e2e !== "NOTPROVIDED" ? e2e : "");
  const purpose = [...ustrd, ...strdInfo].join(" ") || clean(txt(tx, "AddtlTxInf"));
  return { purpose, reference };
}

export function parseCamt(buf: Buffer): ParsedStatement {
  assertTextFile(buf);
  const head = buf.subarray(0, 300).toString("latin1");
  const declared = /<\?xml[^>]*encoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1];
  const { text } = decodeBytes(buf, declared);
  if (!/<\s*([A-Za-z0-9_.-]+:)?Document[\s>]/.test(text.slice(0, 3000))) {
    throw new UserError("Это не выписка ISO 20022: в файле нет элемента Document. Нужен файл camt.053 (XML).", 422);
  }
  const root = parseXml(text);
  if (root.name !== "Document") throw new UserError("Это не выписка ISO 20022: корневой элемент не Document.", 422);
  const stmts = [...deep(root, "Stmt"), ...deep(root, "Rpt"), ...deep(root, "Ntfctn")];
  if (!stmts.length) throw new UserError("В файле нет ни одной выписки (Stmt). Проверьте, что это camt.053, а не другой формат ISO 20022.", 422);

  const out: ParsedStatement = { format: "camt053", accountIban: "", currency: "EUR", periodFrom: null, periodTo: null, openingCents: null, closingCents: null, lines: [], skipped: 0, warnings: [] };
  const ibans = new Set<string>();
  let from: string | null = null, to: string | null = null;
  for (const st of stmts) {
    const iban = (txt(st, "Acct", "Id", "IBAN") || txt(st, "Acct", "Id", "Othr", "Id")).replace(/\s/g, "").toUpperCase();
    if (iban) ibans.add(iban);
    const ccy = txt(st, "Acct", "Ccy");
    if (ccy) out.currency = ccy;
    const f = isoToRigaDay(txt(st, "FrToDt", "FrDtTm")), t = isoToRigaDay(txt(st, "FrToDt", "ToDtTm"));
    if (f && (!from || f < from)) from = f;
    if (t && (!to || t > to)) to = t;
    const op = balance(st, ["OPBD", "PRCD"]), cl = balance(st, ["CLBD"]);
    if (op !== null && out.openingCents === null) out.openingCents = op;
    if (cl !== null) out.closingCents = cl;

    for (const e of all(st, "Ntry")) {
      const sts = txt(e, "Sts", "Cd") || txt(e, "Sts");
      if (sts && sts !== "BOOK") { out.skipped++; continue; }
      const eAmt = decimalToCents(txt(e, "Amt"));
      if (eAmt === null || eAmt === 0) { out.warnings.push(`Запись ${txt(e, "NtryRef") || txt(e, "AcctSvcrRef") || "без номера"}: сумма не разобрана, запись пропущена.`); out.skipped++; continue; }
      let credit = txt(e, "CdtDbtInd") !== "DBIT";
      if (txt(e, "RvslInd").toLowerCase() === "true") credit = !credit;
      const eCcy = at(e, "Amt")?.attrs.Ccy || out.currency;
      const booked = dateOf(at(e, "BookgDt")) ?? dateOf(at(e, "ValDt"));
      if (!booked) { out.warnings.push(`Запись ${txt(e, "NtryRef") || "без номера"}: нет даты проводки, запись пропущена.`); out.skipped++; continue; }
      const valueOn = dateOf(at(e, "ValDt"));
      const entryRef = txt(e, "AcctSvcrRef") || txt(e, "NtryRef");
      const details = all(at(e, "NtryDtls"), "TxDtls");
      const base = { bookedOn: booked, valueOn, currency: eCcy, accountIban: iban };
      const sign = credit ? 1 : -1;
      const entryInfo = clean(txt(e, "AddtlNtryInf"));
      const perTx = details.length > 1 ? details.map((d) => decimalToCents(txt(d, "AmtDtls", "TxAmt", "Amt") || txt(d, "Amt"))) : [];
      if (details.length > 1 && perTx.every((c) => c !== null && c > 0) && perTx.reduce<number>((a, c) => a + (c ?? 0), 0) === eAmt) {
        details.forEach((d, k) => {
          const p = party(d, credit), r = remittance(d);
          out.lines.push({ ...base, amountCents: sign * (perTx[k] as number), counterparty: p.name, counterpartyIban: p.iban, purpose: r.purpose || entryInfo, reference: r.reference,
            bankRef: [entryRef, txt(at(d, "Refs"), "TxId") || txt(at(d, "Refs"), "AcctSvcrRef") || String(k + 1)].filter(Boolean).join("/") });
        });
      } else {
        const ps = details.map((d) => party(d, credit)), rs = details.map(remittance);
        const names = [...new Set(ps.map((p) => p.name).filter(Boolean))];
        const purpose = [...new Set(rs.map((r) => r.purpose).filter(Boolean))].join(" | ") || entryInfo;
        const d0 = details[0];
        out.lines.push({ ...base, amountCents: sign * eAmt, counterparty: names.join("; "), counterpartyIban: ps.find((p) => p.iban)?.iban ?? "",
          purpose, reference: rs.find((r) => r.reference)?.reference ?? "", bankRef: entryRef || (d0 ? txt(at(d0, "Refs"), "TxId") : "") });
      }
      if (out.lines.length > MAX_LINES) throw new UserError(`В выписке больше ${MAX_LINES.toLocaleString("ru-RU")} операций. Скачайте её по частям (по месяцам).`, 422);
    }
  }
  if (ibans.size > 1) out.warnings.push(`В файле несколько счетов (${[...ibans].join(", ")}): операции загружены вместе, счёт выписки — первый.`);
  out.accountIban = [...ibans][0] ?? "";
  out.periodFrom = from; out.periodTo = to;
  if (!out.lines.length) throw new UserError("В выписке нет ни одной проведённой операции за период.", 422);
  const days = out.lines.map((l) => l.bookedOn).sort();
  out.periodFrom ??= days[0]; out.periodTo ??= days[days.length - 1];
  return out;
}
