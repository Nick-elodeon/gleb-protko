/**
 * Публичная страница КП (/q/[token]): чистый HTML-документ без React и без панели.
 * Показывает ТОЛЬКО безопасные поля: имя клиента (первое), позиции, итоги, условия, реквизиты компании.
 * Никогда: телефон, адрес, e-mail клиента, заметки заказа, внутренние комментарии.
 */
import type { Quote } from "./db/schema";
import { fmtMoney, lineTotal, toCents, type Totals } from "./money";
import { isExpired } from "./quote";
import { ymd } from "./time";

type Lang = "ru" | "lv" | "en";
type Company = { name: string; regNo: string; vatNo: string; address: string; phone: string; email: string; iban: string; bank: string; showBank: boolean };
type Vat = { mode: "included" | "excluded" | "off"; rate: number; showLine: boolean };

const L: Record<Lang, Record<string, string>> = {
  ru: { offer: "Коммерческое предложение", no: "№", date: "Дата", valid: "Действует до", pos: "Позиция", qty: "Кол-во", price: "Цена", sum: "Сумма", subtotal: "Подытог", discount: "Скидка",
    vatIn: "в т.ч. PVN", vatOut: "PVN", total: "Итого к оплате", prepay: "Предоплата", balance: "Остаток", terms: "Условия", req: "Реквизиты", print: "Печать / сохранить в PDF",
    expired: "Срок действия предложения истёк. Свяжитесь с нами, чтобы обновить цены.", draft: "Черновик: клиенту ещё не отправлено", accepted: "Предложение принято", declined: "Предложение заменено новой версией. Свяжитесь с нами.",
    goneT: "Ссылка недействительна", goneP: "Эта ссылка устарела или была отозвана. Свяжитесь с нами, и мы пришлём актуальное предложение.", contact: "Контакты", reg: "Рег. №", vat: "PVN №", iban: "IBAN", bank: "Банк" },
  lv: { offer: "Komerciālais piedāvājums", no: "Nr.", date: "Datums", valid: "Derīgs līdz", pos: "Pozīcija", qty: "Daudz.", price: "Cena", sum: "Summa", subtotal: "Starpsumma", discount: "Atlaide",
    vatIn: "t.sk. PVN", vatOut: "PVN", total: "Kopā apmaksai", prepay: "Avanss", balance: "Atlikums", terms: "Noteikumi", req: "Rekvizīti", print: "Drukāt / saglabāt PDF",
    expired: "Piedāvājuma derīguma termiņš beidzies. Sazinieties ar mums, lai atjaunotu cenas.", draft: "Melnraksts: klientam vēl nav nosūtīts", accepted: "Piedāvājums apstiprināts", declined: "Piedāvājums aizstāts ar jaunu versiju. Sazinieties ar mums.",
    goneT: "Saite nav derīga", goneP: "Šī saite ir novecojusi vai atsaukta. Sazinieties ar mums, un mēs nosūtīsim aktuālo piedāvājumu.", contact: "Kontakti", reg: "Reģ. Nr.", vat: "PVN Nr.", iban: "IBAN", bank: "Banka" },
  en: { offer: "Quotation", no: "No.", date: "Date", valid: "Valid until", pos: "Item", qty: "Qty", price: "Price", sum: "Amount", subtotal: "Subtotal", discount: "Discount",
    vatIn: "incl. VAT", vatOut: "VAT", total: "Total due", prepay: "Prepayment", balance: "Balance", terms: "Terms", req: "Company details", print: "Print / save as PDF",
    expired: "This quotation has expired. Please contact us to refresh the prices.", draft: "Draft: not sent to the client yet", accepted: "Quotation accepted", declined: "This quotation was replaced by a newer version. Please contact us.",
    goneT: "Link is not valid", goneP: "This link has expired or was withdrawn. Please contact us and we will send you an up-to-date quotation.", contact: "Contact", reg: "Reg. No.", vat: "VAT No.", iban: "IBAN", bank: "Bank" },
};

export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const nl2br = (s: string) => esc(s).replace(/\r?\n/g, "<br>");
const money = (c: number) => fmtMoney(c, { decimals: "always" });
const dateFmt = (ymdStr: string | null | undefined, lang: Lang) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymdStr ?? "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
};
const qty = (n: number) => String(Math.round(n * 1000) / 1000).replace(".", ",");

const CSS = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:#f4f2ee;color:#1d2420;font:15px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
.sheet{max-width:794px;margin:16px auto;background:#fff;padding:36px 40px;border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:22px;margin:0 0 4px}h2{font-size:14px;margin:24px 0 6px;text-transform:uppercase;letter-spacing:.04em;color:#5b6660}
.muted{color:#5b6660}.head{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;border-bottom:2px solid #3d6b52;padding-bottom:14px}
.brand{font-weight:700;font-size:18px;color:#3d6b52}.meta{text-align:right;font-size:14px}
table{width:100%;border-collapse:collapse;margin-top:14px;font-size:14px}th{text-align:left;font-size:12px;color:#5b6660;border-bottom:1px solid #d9d6cf;padding:6px 6px}
td{padding:8px 6px;border-bottom:1px solid #eceae4;vertical-align:top}.r{text-align:right;white-space:nowrap}
.tot{margin-left:auto;margin-top:12px;width:100%;max-width:340px;font-size:14px}.tot div{display:flex;justify-content:space-between;padding:3px 0}
.tot .grand{font-size:18px;font-weight:700;border-top:2px solid #1d2420;margin-top:6px;padding-top:8px}
.banner{margin:12px 0;padding:10px 14px;border-radius:8px;background:#fff4e0;border:1px solid #f0c987;font-size:14px}
.ok{background:#e6f3ea;border-color:#a9d4b8}.terms{white-space:normal;font-size:14px}
.actions{max-width:794px;margin:12px auto 0;text-align:right;padding:0 8px}
button{font:inherit;font-weight:600;border:0;border-radius:10px;background:#3d6b52;color:#fff;padding:10px 16px;cursor:pointer}
.req{font-size:13px;color:#3a423e}.req div{margin:1px 0}
@media (max-width:600px){.sheet{margin:0;border-radius:0;padding:20px 16px}.meta{text-align:left}th:nth-child(3),td:nth-child(3){display:none}}
@page{size:A4;margin:14mm}
@media print{body{background:#fff}.sheet{margin:0;max-width:none;padding:0;box-shadow:none;border-radius:0}.actions{display:none}.banner.draft{display:none}tr{break-inside:avoid}}
`;

function page(title: string, lang: Lang, body: string) {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive"><meta name="referrer" content="no-referrer"><title>${esc(title)}</title><style>${CSS}</style></head><body>${body}</body></html>`;
}

function companyBlock(c: Company, lang: Lang) {
  const t = L[lang];
  const rows = [c.address, c.regNo && `${t.reg} ${c.regNo}`, c.vatNo && `${t.vat} ${c.vatNo}`, c.phone, c.email, c.showBank && c.iban && `${t.iban} ${c.iban}`, c.showBank && c.bank && `${t.bank} ${c.bank}`].filter(Boolean) as string[];
  return rows.length ? `<h2>${t.req}</h2><div class="req">${rows.map((r) => `<div>${esc(r)}</div>`).join("")}</div>` : "";
}

/** Страница «ссылка недействительна»: одинакова для несуществующего, отозванного и давно просроченного токена. */
export function renderGone(company: Company, lang: Lang = "ru"): string {
  const t = L[lang];
  const contacts = [company.name, company.phone, company.email].filter(Boolean).map((x) => `<div>${esc(x)}</div>`).join("");
  return page(t.goneT, lang, `<div class="sheet"><h1>${t.goneT}</h1><p>${t.goneP}</p>${contacts ? `<h2>${t.contact}</h2><div class="req">${contacts}</div>` : ""}</div>`);
}

export function renderQuote(q: Quote, o: { firstName: string; totals: Totals; company: Company; vat: Vat; greeting: string; now?: Date }): string {
  const lang = (["ru", "lv", "en"].includes(q.language) ? q.language : "ru") as Lang;
  const t = L[lang];
  const now = o.now ?? new Date();
  const T = o.totals;
  const expired = isExpired(q, now);
  const banners = [
    q.status === "draft" ? `<div class="banner draft">${t.draft}</div>` : "",
    expired && q.status !== "accepted" ? `<div class="banner">${t.expired}</div>` : "",
    q.status === "accepted" ? `<div class="banner ok">${t.accepted}</div>` : "",
    q.status === "declined" ? `<div class="banner">${t.declined}</div>` : "",
  ].join("");
  const rows = q.lines.map((l) => `<tr><td>${esc(l.title)}</td><td class="r">${qty(l.qty)} ${esc(l.unit)}</td><td class="r">${money(toCents(l.price))}</td><td class="r">${money(lineTotal(l.qty, toCents(l.price)))}</td></tr>`).join("");
  const vatLine = o.vat.showLine && T.vat
    ? `<div class="muted"><span>${o.vat.mode === "included" ? t.vatIn : t.vatOut} ${o.vat.rate}%</span><span>${money(T.vat.vat)}</span></div>` : "";
  const dateStr = dateFmt(ymd(q.sentAt ?? q.createdAt), lang);
  const body = `
<div class="actions"><button type="button" onclick="window.print()">${t.print}</button></div>
<div class="sheet">
  <div class="head"><div><div class="brand">${esc(o.company.name || "HomeStory")}</div><h1>${t.offer} ${t.no}${esc(q.number)}</h1></div>
    <div class="meta"><div>${t.date}: ${esc(dateStr)}</div>${q.validUntil ? `<div>${t.valid}: <b>${esc(dateFmt(q.validUntil, lang))}</b></div>` : ""}</div></div>
  ${banners}
  <p>${esc(o.greeting.replace(/\{имя\}/g, o.firstName))}</p>
  <table><thead><tr><th>${t.pos}</th><th class="r">${t.qty}</th><th class="r">${t.price}</th><th class="r">${t.sum}</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="tot">
    ${T.discount > 0 ? `<div><span>${t.subtotal}</span><span>${money(T.subtotal)}</span></div><div><span>${t.discount} ${esc(q.discountLabel)} ${Number(q.discountPercent)}%</span><span>−${money(T.discount)}</span></div>` : ""}
    ${vatLine}
    <div class="grand"><span>${t.total}</span><span>${money(T.total)}</span></div>
    ${T.prepay > 0 ? `<div><span>${t.prepay} ${Number(q.prepayPercent)}%</span><span>${money(T.prepay)}</span></div><div><span>${t.balance}</span><span>${money(T.balance)}</span></div>` : ""}
  </div>
  ${q.terms.trim() ? `<h2>${t.terms}</h2><div class="terms">${nl2br(q.terms)}</div>` : ""}
  ${companyBlock(o.company, lang)}
</div>`;
  return page(`${t.offer} ${q.number}`, lang, body);
}
