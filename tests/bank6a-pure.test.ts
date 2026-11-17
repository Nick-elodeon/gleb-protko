/**
 * Wave 6A (pure): camt.053 golden fixtures, CSV profiles (Swedbank / SEB / Luminor / Revolut), encodings, broken and huge files,
 * idempotency keys, matching rules and category suggestions. No database.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseCamt, decimalToCents } from "@/lib/bank/camt";
import { analyzeCsv, parseCsv, parseAmount, parseBankDate, detectDelimiter, tokenizeCsv } from "@/lib/bank/csv";
import { decodeBytes, assertTextFile } from "@/lib/bank/decode";
import { dedupeKeys, parseStatement, sniffFormat } from "@/lib/bank/parse";
import { parseXml } from "@/lib/bank/xml";
import { invoiceNumberRegex, nameMatch, suggestCategory, suggestExpenseLinks, suggestForIncoming, type InvoiceCand, type MatchLine } from "@/lib/bank/match";

const fx = (n: string) => readFileSync(join(__dirname, "fixtures/bank", n));
const msg = (fn: () => unknown) => { try { fn(); } catch (e) { return (e as Error).message; } return ""; };

describe("camt.053 golden fixtures", () => {
  it("basic statement: account, period, balances, incoming / outgoing, remittance, structured reference, XML entities", () => {
    const p = parseCamt(fx("camt053-basic.xml"));
    expect(p.format).toBe("camt053");
    expect(p.accountIban).toBe("LV00TEST0000000000001");
    expect(p.periodFrom).toBe("2026-10-01"); expect(p.periodTo).toBe("2026-10-31");
    expect(p.openingCents).toBe(100000); expect(p.closingCents).toBe(122850);
    expect(p.lines).toHaveLength(3);
    const [a, b, c] = p.lines;
    expect(a).toMatchObject({ bookedOn: "2026-10-05", amountCents: 36300, currency: "EUR", counterparty: "Testa Klients", counterpartyIban: "LV00TEST0000000000002", purpose: "Apmaksa par rekinu PR-2026-0007", bankRef: "REF-A-0001" });
    expect(b).toMatchObject({ amountCents: -4500, counterparty: "SIA Testa Audumi & Furnitura", reference: "RF18000000000000000123", purpose: "Rekins 123 par audumiem" });
    expect(c).toMatchObject({ amountCents: -50, purpose: "Konta apkalposanas maksa", counterparty: "" });
  });

  it("batch entry is split by transaction amounts; a reversal flips the direction; pending is skipped; prefixed namespace and offsets", () => {
    const p = parseCamt(fx("camt053-batch.xml"));
    expect(p.periodFrom).toBe("2026-11-01"); expect(p.periodTo).toBe("2026-11-15");
    expect(p.lines.map((l) => [l.amountCents, l.counterparty, l.purpose, l.bankRef])).toEqual([
      [10000, "Alfa Klients", "HS-2026-0003", "BATCH-1/T1"], [20000, "Beta Klients", "HS-2026-0004", "BATCH-1/T2"],
      [2000, "Rimi Latvia", "Atgriezts maksajums", "REV-1"], [-1234, "Example Cloud Inc", "Subscription", "USD-1"],
    ]);
    expect(p.lines[3].currency).toBe("USD");
    expect(p.skipped).toBe(1);
    expect(p.lines[0].bookedOn).toBe("2026-11-03");
  });

  it("declared windows-1257 encoding is honoured (Latvian letters survive)", () => {
    const p = parseCamt(fx("camt053-cp1257.xml"));
    expect(p.lines[0].counterparty).toBe("Jānis Bērziņš");
    expect(p.lines[0].purpose).toBe("Par aizkariem, rēķins PR 2026 12 — paldies!".replace("—", "—"));
  });

  it("exact decimals, no floats", () => {
    expect(decimalToCents("0.10")).toBe(10); expect(decimalToCents("1234567.89")).toBe(123456789); expect(decimalToCents("1")).toBe(100); expect(decimalToCents("abc")).toBeNull();
  });

  it("refuses ENTITY declarations, broken XML, wrong documents and empty statements with a readable Russian message", () => {
    const xxe = Buffer.from('<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x "boom">]><Document><BkToCstmrStmt><Stmt/></BkToCstmrStmt></Document>');
    expect(msg(() => parseCamt(xxe))).toMatch(/ENTITY/);
    expect(msg(() => parseCamt(Buffer.from("<Document><BkToCstmrStmt><Stmt><Ntry>")))).toMatch(/XML|тег/);
    expect(msg(() => parseCamt(Buffer.from("<html><body>hi</body></html>")))).toMatch(/ISO 20022/);
    expect(msg(() => parseCamt(Buffer.from('<Document><BkToCstmrStmt></BkToCstmrStmt></Document>')))).toMatch(/нет ни одной выписки/);
    expect(msg(() => parseCamt(Buffer.from('<Document><BkToCstmrStmt><Stmt><Acct><Id><IBAN>LV00TEST1</IBAN></Id></Acct></Stmt></BkToCstmrStmt></Document>')))).toMatch(/нет ни одной проведённой/);
  });

  it("parseXml: depth bomb and tag mismatch", () => {
    expect(msg(() => parseXml("<a>".repeat(100) + "</a>".repeat(100)))).toMatch(/глубоко/);
    expect(msg(() => parseXml("<a><b></a></b>"))).toMatch(/не совпадает/);
  });
});

describe("files: size, type, encodings", () => {
  it("refuses empty, over 5 MB, Excel, PDF and binary files with Russian text", () => {
    expect(msg(() => assertTextFile(Buffer.alloc(0)))).toMatch(/пустой/);
    expect(msg(() => assertTextFile(Buffer.alloc(5 * 1024 * 1024 + 1, 65)))).toMatch(/5 МБ/);
    expect(msg(() => assertTextFile(Buffer.from([0x50, 0x4b, 3, 4, 0])))).toMatch(/Excel/);
    expect(msg(() => assertTextFile(Buffer.from("%PDF-1.7 xx")))).toMatch(/PDF/);
    expect(msg(() => assertTextFile(Buffer.from([1, 2, 0, 3, 4])))).toMatch(/двоичные/);
  });

  it("decodes UTF-8 (BOM too), UTF-16, windows-1257 and windows-1251", () => {
    expect(decodeBytes(Buffer.from("﻿Ābols", "utf8")).text).toBe("Ābols");
    expect(decodeBytes(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Ābols", "utf16le")])).text).toBe("Ābols");
    const d57 = decodeBytes(fx("swedbank-cp1257.csv"));
    expect(d57.encoding).toBe("windows-1257"); expect(d57.text).toContain("Jānis Bērziņš");
    const d51 = decodeBytes(fx("cyrillic-1251.csv"));
    expect(d51.encoding).toBe("windows-1251"); expect(d51.text).toContain("ООО Ромашка");
  });

  it("sniffs the format", () => {
    expect(sniffFormat(fx("camt053-basic.xml"))).toBe("camt053");
    expect(sniffFormat(fx("luminor.csv"))).toBe("csv");
  });
});

describe("CSV: tokenizer and cells", () => {
  it("quotes, doubled quotes, embedded newlines, CRLF, delimiter detection", () => {
    expect(detectDelimiter('a;b;c\n1;2;3\n')).toBe(";");
    expect(detectDelimiter('a,b,c\r\n"1,5",2,3\r\n')).toBe(",");
    expect(tokenizeCsv('a;"b ""q"" ;x";c\r\n1;"line1\nline2";3\r\n', ";")).toEqual([["a", 'b "q" ;x', "c"], ["1", "line1\nline2", "3"]]);
    expect(msg(() => tokenizeCsv('a;"oops\n', ";"))).toMatch(/кавычка/);
  });
  it("amounts: LV/EN formats, parentheses, trailing minus, explicit decimal", () => {
    expect(parseAmount("1 200,00")).toBe(120000); expect(parseAmount("1,234.56")).toBe(123456); expect(parseAmount("-12.50")).toBe(-1250);
    expect(parseAmount("(12,50)")).toBe(-1250); expect(parseAmount("12,50-")).toBe(-1250); expect(parseAmount("1.234", ".")).toBe(123); expect(parseAmount("abc")).toBeNull(); expect(parseAmount("")).toBeNull();
  });
  it("dates: dd.mm.yyyy, ISO, yyyymmdd, impossible dates, UTC timestamps move to the Riga day", () => {
    expect(parseBankDate("05.11.2026")).toBe("2026-11-05"); expect(parseBankDate("2026-11-05 10:22:11")).toBe("2026-11-05"); expect(parseBankDate("20261105")).toBe("2026-11-05");
    expect(parseBankDate("31.02.2026")).toBeNull(); expect(parseBankDate("garbage")).toBeNull();
    expect(parseBankDate("2026-11-03 22:30:00", "auto", true)).toBe("2026-11-04"); // 22:30 UTC = 00:30 in Riga
  });
});

describe("CSV profiles", () => {
  it("Swedbank (windows-1257, ';', D/K, service rows)", () => {
    const a = analyzeCsv(fx("swedbank-cp1257.csv"));
    expect(a.profile).toBe("swedbank"); expect(a.missing).toEqual([]);
    expect(a.mapping).toMatchObject({ date: "Datums", amount: "Summa", direction: "Debets/Kredīts", counterparty: "Saņēmējs/Maksātājs", purpose: ["Informācija saņēmējam"], bankRef: "Arhīva kods", accountIban: "Klienta konts" });
    const p = parseCsv(fx("swedbank-cp1257.csv"), a.mapping);
    expect(p.skipped).toBe(2); // opening and closing balance rows
    expect(p.lines.map((l) => [l.bookedOn, l.amountCents, l.counterparty, l.purpose])).toEqual([
      ["2026-11-03", 36300, "Jānis Bērziņš", "Rēķins PR-2026-0007"], ["2026-11-04", -1250, "SIA Rimi Latvija", "Pirkums 123"], ["2026-11-05", -120000, "Ābola, kafijas SIA", "Nomas maksa novembrim"],
    ]);
    expect(p.accountIban).toBe("LV00TEST0000000000001"); expect(p.periodFrom).toBe("2026-11-03"); expect(p.periodTo).toBe("2026-11-05");
  });

  it("SEB (UTF-8 BOM, dd.mm.yyyy)", () => {
    const a = analyzeCsv(fx("seb-utf8.csv"));
    expect(a.profile).toBe("seb");
    const p = parseCsv(fx("seb-utf8.csv"), a.mapping);
    expect(p.lines.map((l) => [l.bookedOn, l.amountCents, l.counterparty, l.purpose, l.reference])).toEqual([
      ["2026-11-05", 7500, "Alfa Klients", "PR-2026-0009 apmaksa", ""], ["2026-11-06", -4820, "Latvenergo AS", "Elektrība oktobris", "INV-55"],
    ]);
  });

  it("Luminor (signed amounts with a dot decimal)", () => {
    const a = analyzeCsv(fx("luminor.csv"));
    expect(a.profile).toBe("luminor");
    const p = parseCsv(fx("luminor.csv"), a.mapping);
    expect(p.lines.map((l) => [l.amountCents, l.counterparty, l.purpose, l.counterpartyIban === "" ? l.accountIban : "x"])).toEqual([[10000, "Beta Klients", "HS-2026-0003", "LV00TEST0000000000044"], [-420, "Omniva SIA", "Piegāde", "LV00TEST0000000000055"]]);
  });

  it("Revolut personal: completed date, pending and reverted rows are left out", () => {
    const a = analyzeCsv(fx("revolut-personal.csv"));
    expect(a.profile).toBe("revolut");
    const p = parseCsv(fx("revolut-personal.csv"), a.mapping);
    expect(p.lines.map((l) => [l.bookedOn, l.amountCents, l.purpose])).toEqual([["2026-11-03", -950, "Notion Labs"], ["2026-11-04", 25000, "Top-up by *1234"]]);
    expect(p.skipped).toBe(2);
  });

  it("Revolut business: UTC completed date to the Riga day, reference, id as bank reference", () => {
    const a = analyzeCsv(fx("revolut-business.csv"));
    expect(a.profile).toBe("revolut");
    expect(a.mapping).toMatchObject({ date: "Date completed (UTC)", bankRef: "ID", reference: "Reference" });
    const p = parseCsv(fx("revolut-business.csv"), a.mapping);
    expect(p.lines.map((l) => [l.bookedOn, l.amountCents, l.reference, l.bankRef])).toEqual([["2026-11-04", 12100, "PR-2026-0008", "tx-0001"], ["2026-11-05", -3000, "", "tx-0002"]]);
  });

  it("Cyrillic windows-1251 file through the generic profile", () => {
    const a = analyzeCsv(fx("cyrillic-1251.csv"));
    expect(a.profile).toBe("generic");
    const p = parseCsv(fx("cyrillic-1251.csv"), a.mapping);
    expect(p.lines.map((l) => [l.amountCents, l.counterparty, l.purpose])).toEqual([[15000, "ООО Ромашка", "Оплата по счёту PR-2026-0010"], [-3500, "ИП Иванов", "Услуги доставки"]]);
  });

  it("a saved profile is picked when all its columns exist; a manual mapping fixes a wrong guess", () => {
    const csv = Buffer.from("Zeit;Wer;Betrag;Zweck\n05.11.2026;Fritz;12,00;Test\n");
    const none = analyzeCsv(csv);
    expect(none.missing.length).toBeGreaterThan(0);
    const saved = analyzeCsv(csv, [{ name: "Моя немецкая", mapping: { date: "Zeit", amount: "Betrag", counterparty: "Wer", purpose: ["Zweck"] } }]);
    expect(saved.profile).toBe("Моя немецкая"); expect(saved.missing).toEqual([]);
    const p = parseCsv(csv, saved.mapping);
    expect(p.lines[0]).toMatchObject({ amountCents: 1200, counterparty: "Fritz", purpose: "Test", bookedOn: "2026-11-05" });
  });

  it("readable Russian errors: no date column, column not in file, unparsable rows, header only, unclosed quote", () => {
    expect(msg(() => parseCsv(Buffer.from("a;b\n1;2\n"), { date: "", amount: "b" }))).toMatch(/дата/);
    expect(msg(() => parseCsv(Buffer.from("Datums;Summa\n05.11.2026;1,00\n"), { date: "Nope", amount: "Summa" }))).toMatch(/«Nope».*не найдена/);
    expect(msg(() => parseCsv(Buffer.from("Datums;Summa\nx;y\nq;w\n"), { date: "Datums", amount: "Summa" }))).toMatch(/Не удалось разобрать/);
    expect(msg(() => analyzeCsv(Buffer.from("Datums;Summa\n")))).toMatch(/нет строк с операциями/);
    const mostlyGood = "Datums;Summa\n" + Array.from({ length: 10 }, (_, i) => `${String(i + 1).padStart(2, "0")}.11.2026;1,00`).join("\n") + "\nbad;1,00\n";
    const p = parseCsv(Buffer.from(mostlyGood), { date: "Datums", amount: "Summa" });
    expect(p.lines).toHaveLength(10); expect(p.warnings.join()).toMatch(/Пропущено строк/);
  });

  it("a huge file is refused before parsing; too many rows are refused", () => {
    expect(msg(() => parseStatement(Buffer.alloc(6 * 1024 * 1024, 65), { date: "a", amount: "b" }))).toMatch(/5 МБ/);
    const rows = "Datums;Summa\n" + "05.11.2026;1,00\n".repeat(70_000);
    expect(rows.length).toBeLessThan(5 * 1024 * 1024);
    expect(msg(() => parseCsv(Buffer.from(rows), { date: "Datums", amount: "Summa" }))).toMatch(/больше 60\s000 строк/);
  });

  it("non-euro lines are kept and flagged", () => {
    const p = parseCsv(Buffer.from("Datums;Summa;Valuta\n05.11.2026;10,00;USD\n"), { date: "Datums", amount: "Summa", currency: "Valuta" });
    expect(p.lines[0].currency).toBe("USD"); expect(p.warnings.join()).toMatch(/не в евро/);
  });
});

describe("idempotency keys", () => {
  const line = (over: Partial<import("@/lib/bank/types").ParsedLine> = {}): import("@/lib/bank/types").ParsedLine => ({ bookedOn: "2026-11-03", valueOn: null, counterpartyIban: "", amountCents: 1000, currency: "EUR", counterparty: "A", purpose: "x", reference: "", bankRef: "", accountIban: "LV1", ...over });
  it("same file → same keys; two identical lines of one day stay two; overlapping files agree", () => {
    const k1 = dedupeKeys([line(), line(), line({ amountCents: 5 })], "LV1");
    const k2 = dedupeKeys([line(), line(), line({ amountCents: 5 })], "LV1");
    expect(k1).toEqual(k2); expect(new Set(k1).size).toBe(3);
    expect(dedupeKeys([line({ amountCents: 5 })], "LV1")[0]).toBe(k1[2].replace(/#\d+$/, "#1"));
  });
  it("a bank reference makes the key independent of the text", () => {
    expect(dedupeKeys([line({ bankRef: "R1", purpose: "one" })], "LV1")).toEqual(dedupeKeys([line({ bankRef: "R1", purpose: "ONE  changed" })], "LV1"));
  });
  it("the same fixture parsed twice gives identical keys", () => {
    const a = parseStatement(fx("camt053-basic.xml")), b = parseStatement(fx("camt053-basic.xml"));
    expect(dedupeKeys(a.lines, a.accountIban)).toEqual(dedupeKeys(b.lines, b.accountIban));
  });
});

describe("matching rules", () => {
  const line = (over: Partial<MatchLine> = {}): MatchLine => ({ id: "L1", bookedOn: "2026-11-03", amountCents: 36300, currency: "EUR", counterparty: "Jānis Bērziņš", purpose: "Rēķins PR-2026-0007", reference: "", ...over });
  const inv = (over: Partial<InvoiceCand> = {}): InvoiceCand => ({ id: "I7", number: "PR-2026-0007", business: "polar", orderId: null, totalCents: 36300, paidCents: 0, buyerName: "Janis Berzins", contactName: "Jānis Bērziņš", ...over });

  it("number + exact balance = high and exact", () => {
    const [s] = suggestForIncoming(line(), [inv()], []);
    expect(s).toMatchObject({ confidence: "high", exact: true, applicable: true, type: "invoice" });
    expect(s.reasons.join(" ")).toMatch(/номер счёта PR-2026-0007/); expect(s.reasons.join(" ")).toMatch(/равна остатку/);
  });
  it("number with another amount is medium and never exact (partial payment, overpayment)", () => {
    const part = suggestForIncoming(line({ amountCents: 10000 }), [inv()], [])[0];
    expect(part).toMatchObject({ confidence: "medium", exact: false, applicable: true }); expect(part.reasons.join()).toMatch(/частичная оплата/);
    const over = suggestForIncoming(line({ amountCents: 40000 }), [inv()], [])[0];
    expect(over).toMatchObject({ confidence: "medium", exact: false, applicable: false });
  });
  it("amount + client name without a number is medium; amount alone is low; nothing in common gives nothing", () => {
    expect(suggestForIncoming(line({ purpose: "avanss" }), [inv()], [])[0]).toMatchObject({ confidence: "medium", exact: false });
    expect(suggestForIncoming(line({ purpose: "avanss", counterparty: "Unknown Ltd" }), [inv()], [])[0]).toMatchObject({ confidence: "low", exact: false });
    expect(suggestForIncoming(line({ purpose: "avanss", counterparty: "Unknown Ltd", amountCents: 777 }), [inv()], [])).toEqual([]);
  });
  it("number formats and no false hit inside a longer number", () => {
    const re = invoiceNumberRegex("PR-2026-0007")!;
    for (const t of ["PR-2026-0007", "pr 2026 7", "PR/2026/0007", "rekins pr20260007 paldies", "PR_2026_07"]) expect(re.test(t), t).toBe(true);
    for (const t of ["PR-2026-00071", "XPR-2026-0007", "PR-2026-0008", "PR-2025-0007"]) expect(re.test(t), t).toBe(false);
  });
  it("foreign currency is never applicable; a paid invoice is not offered", () => {
    expect(suggestForIncoming(line({ currency: "USD" }), [inv()], [])[0]).toMatchObject({ applicable: false, exact: false });
    expect(suggestForIncoming(line(), [inv({ paidCents: 36300 })], [])).toEqual([]);
  });
  it("orders: offered by number or name, never exact; hidden when the order's invoice is offered", () => {
    const o = { id: "O1", number: 123, totalCents: 50000, paidCents: 0, contactName: "Jānis Bērziņš" };
    const s = suggestForIncoming(line({ amountCents: 25000, purpose: "Par pasūtījumu Nr. 123" }), [], [o]);
    expect(s[0]).toMatchObject({ type: "order", exact: false, applicable: true });
    expect(suggestForIncoming(line({ amountCents: 36300 }), [inv({ orderId: "O1" })], [o]).map((x) => x.type)).toEqual(["invoice"]);
  });
  it("name matching tolerates Latvian endings and ignores company forms", () => {
    expect(nameMatch("Jānis Bērziņš", "Janis Berzina")).toBe(2); expect(nameMatch("SIA Testa Audumi", "Testa audumi")).toBe(2);
    expect(nameMatch("Anna", "Anna Berziņa")).toBe(1); // a first name alone is only weak evidence
    expect(nameMatch("Zeta SIA", "Alfa SIA")).toBe(0);
  });

  it("outgoing: expense links by amount / date / supplier and categories from history, then keywords", () => {
    const out = line({ amountCents: -4500, counterparty: "SIA Testa Audumi", purpose: "Rekins 123", bookedOn: "2026-10-12" });
    const exp = [
      { id: "E1", supplier: "Testa Audumi", amountCents: 4500, spentOn: "2026-10-11", category: "materials", status: "confirmed", linkedLineId: null },
      { id: "E2", supplier: "Cits", amountCents: 4500, spentOn: "2026-08-01", category: "other", status: "confirmed", linkedLineId: null },
      { id: "E3", supplier: "Testa Audumi", amountCents: 4400, spentOn: "2026-10-12", category: "materials", status: "confirmed", linkedLineId: null },
      { id: "E4", supplier: "Testa Audumi", amountCents: 4500, spentOn: "2026-10-12", category: "materials", status: "confirmed", linkedLineId: "OTHER-LINE" },
    ];
    const s = suggestExpenseLinks(out, exp);
    expect(s.map((x) => [x.id, x.confidence])).toEqual([["E1", "high"]]);
    const cats = ["materials", "rent", "utilities", "other", "software"];
    expect(suggestCategory(out, [{ supplier: "Testa Audumi", category: "materials" }], cats)).toMatchObject({ key: "materials" });
    expect(suggestCategory({ counterparty: "Latvenergo AS", purpose: "Elektrība" }, [], cats)).toMatchObject({ key: "utilities" });
    expect(suggestCategory({ counterparty: "Notion Labs", purpose: "subscription" }, [], cats)).toMatchObject({ key: "software" });
    expect(suggestCategory({ counterparty: "Xyz", purpose: "abc" }, [], cats)).toBeNull();
    expect(suggestCategory({ counterparty: "Latvenergo", purpose: "" }, [], ["other"])).toBeNull(); // category absent from the dictionary
  });
});
