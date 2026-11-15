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
    vatIn: "в т.ч. НДС (PVN)", vatOut: "НДС (PVN)", total: "Итого к оплате", prepay: "Предоплата", balance: "Остаток", terms: "Условия", req: "Реквизиты", print: "Печать / сохранить в PDF",
    expired: "Срок действия предложения истёк. Свяжитесь с нами, чтобы обновить цены.", draft: "Черновик: клиенту ещё не отправлено", accepted: "Предложение принято", declined: "Предложение заменено новой версией. Свяжитесь с нами.",
    goneT: "Ссылка недействительна", goneP: "Эта ссылка устарела или была отозвана. Свяжитесь с нами, и мы пришлём актуальное предложение.", contact: "Контакты", reg: "Рег. №", vat: "PVN №", iban: "IBAN", bank: "Банк",
    forWho: "Предложение для", order: "Заказ", next: "Что дальше", call: "Позвонить", write: "Написать в WhatsApp", mail: "Написать на почту", savePdf: "Сохранить PDF / распечатать",
    stepPay: "Для запуска в работу внесите предоплату {sum}{until}.", stepNoPay: "Чтобы начать работу, подтвердите предложение{until}: позвоните или напишите нам.", until: " до {date}", stepBank: "Реквизиты для оплаты указаны ниже. В назначении платежа укажите номер предложения.", stepNoBank: "Реквизиты для оплаты мы пришлём по запросу.", questions: "Вопросы? Мы на связи:", unitFor: "ru" },
  lv: { offer: "Komerciālais piedāvājums", no: "Nr.", date: "Datums", valid: "Derīgs līdz", pos: "Pozīcija", qty: "Daudz.", price: "Cena", sum: "Summa", subtotal: "Starpsumma", discount: "Atlaide",
    vatIn: "t.sk. PVN", vatOut: "PVN", total: "Kopā apmaksai", prepay: "Avanss", balance: "Atlikums", terms: "Noteikumi", req: "Rekvizīti", print: "Drukāt / saglabāt PDF",
    expired: "Piedāvājuma derīguma termiņš beidzies. Sazinieties ar mums, lai atjaunotu cenas.", draft: "Melnraksts: klientam vēl nav nosūtīts", accepted: "Piedāvājums apstiprināts", declined: "Piedāvājums aizstāts ar jaunu versiju. Sazinieties ar mums.",
    goneT: "Saite nav derīga", goneP: "Šī saite ir novecojusi vai atsaukta. Sazinieties ar mums, un mēs nosūtīsim aktuālo piedāvājumu.", contact: "Kontakti", reg: "Reģ. Nr.", vat: "PVN Nr.", iban: "IBAN", bank: "Banka",
    forWho: "Piedāvājums klientam", order: "Pasūtījums", next: "Kas notiek tālāk", call: "Zvanīt", write: "Rakstīt WhatsApp", mail: "Rakstīt uz e-pastu", savePdf: "Saglabāt PDF / drukāt",
    stepPay: "Lai uzsāktu darbu, lūdzu, iemaksājiet avansu {sum}{until}.", stepNoPay: "Lai uzsāktu darbu, apstipriniet piedāvājumu{until}: zvaniet vai rakstiet mums.", until: " līdz {date}", stepBank: "Maksājuma rekvizīti norādīti zemāk. Maksājuma mērķī norādiet piedāvājuma numuru.", stepNoBank: "Maksājuma rekvizītus nosūtīsim pēc pieprasījuma.", questions: "Jautājumi? Esam sasniedzami:", unitFor: "lv" },
  en: { offer: "Quotation", no: "No.", date: "Date", valid: "Valid until", pos: "Item", qty: "Qty", price: "Price", sum: "Amount", subtotal: "Subtotal", discount: "Discount",
    vatIn: "incl. VAT", vatOut: "VAT", total: "Total due", prepay: "Prepayment", balance: "Balance", terms: "Terms", req: "Company details", print: "Print / save as PDF",
    expired: "This quotation has expired. Please contact us to refresh the prices.", draft: "Draft: not sent to the client yet", accepted: "Quotation accepted", declined: "This quotation was replaced by a newer version. Please contact us.",
    goneT: "Link is not valid", goneP: "This link has expired or was withdrawn. Please contact us and we will send you an up-to-date quotation.", contact: "Contact", reg: "Reg. No.", vat: "VAT No.", iban: "IBAN", bank: "Bank",
    forWho: "Quotation for", order: "Order", next: "What happens next", call: "Call us", write: "Message on WhatsApp", mail: "Email us", savePdf: "Save PDF / print",
    stepPay: "To start work, please pay the prepayment of {sum}{until}.", stepNoPay: "To start work, please confirm the quotation{until}: call or message us.", until: " by {date}", stepBank: "Payment details are shown below. Please quote the quotation number in the payment reference.", stepNoBank: "We will send the payment details on request.", questions: "Questions? Get in touch:", unitFor: "en" },
};

export const esc = (s: unknown) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const nl2br = (s: string) => esc(s).replace(/\r?\n/g, "<br>");
const money = (c: number) => fmtMoney(c, { decimals: "always" });
export const dateFmt = (ymdStr: string | null | undefined, lang: Lang) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymdStr ?? "");
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
};
const UNITS: Record<string, Partial<Record<Lang, string>>> = {
  "шт": { lv: "gab.", en: "pcs" }, "м": { lv: "m", en: "m" }, "м²": { lv: "m²", en: "m²" }, "полотно": { lv: "audums", en: "panel" },
  "комплект": { lv: "kompl.", en: "set" }, "услуга": { lv: "pakalp.", en: "service" },
};
/** Единица измерения на языке КП: известные русские единицы переводятся, введённые вручную остаются как есть. */
export const unitFor = (u: string, lang: Lang) => (lang === "ru" ? u : UNITS[u.trim().toLowerCase()]?.[lang] ?? u);
/** Цифры для tel:/wa.me (латвийский номер из 8 цифр получает 371); null — номер непригоден. */
const digits = (raw: string) => { let d = raw.replace(/\D/g, ""); if (d.startsWith("00")) d = d.slice(2); if (d.length === 8) d = "371" + d; return d.length >= 9 && d.length <= 15 ? d : null; };
export const qty = (n: number) => String(Math.round(n * 1000) / 1000).replace(".", ",");

const CSS = `
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:#f4f2ee;color:#1d2420;font:15px/1.5 Inter,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif}
.sheet{max-width:794px;margin:16px auto;background:#fff;padding:36px 40px;border-radius:12px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
h1{font-size:24px;line-height:1.2;margin:0 0 4px;letter-spacing:-.01em}h2{font-size:13px;margin:26px 0 8px;text-transform:uppercase;letter-spacing:.05em;color:#5b6660}
.muted{color:#5b6660}.head{display:flex;justify-content:space-between;gap:20px;flex-wrap:wrap;border-bottom:3px solid #3d6b52;padding-bottom:16px}
.brand{font-weight:700;font-size:20px;color:#3d6b52;letter-spacing:-.01em}.co{font-size:13px;color:#3a423e;text-align:right;line-height:1.55}.co div{margin:0}
.docmeta{display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-top:18px}.docmeta .for{font-size:15px}.docmeta .for b{display:block;font-size:17px}
.meta{text-align:right;font-size:14px}
table{width:100%;border-collapse:collapse;margin-top:16px;font-size:14px}th{text-align:left;font-size:12px;color:#5b6660;border-bottom:1px solid #d9d6cf;padding:6px 6px}
td{padding:9px 6px;border-bottom:1px solid #eceae4;vertical-align:top}.r{text-align:right;white-space:nowrap}.mob{display:none}
.tot{margin-left:auto;margin-top:14px;width:100%;max-width:340px;font-size:14px}.tot div{display:flex;justify-content:space-between;padding:3px 0}
.tot .grand{font-size:20px;font-weight:700;border-top:2px solid #1d2420;margin-top:6px;padding-top:8px;color:#3d6b52}
.banner{margin:12px 0;padding:10px 14px;border-radius:8px;background:#fff4e0;border:1px solid #f0c987;font-size:14px}
.ok{background:#e6f3ea;border-color:#a9d4b8}.terms{white-space:normal;font-size:14px}
.next{margin-top:26px;border:1px solid #cfe0d5;background:#f1f7f3;border-radius:12px;padding:16px 18px}.next h2{margin:0 0 8px;color:#3d6b52}.next ol{margin:0 0 12px;padding-left:20px}.next li{margin:3px 0}
.cta{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.cta .q{font-size:14px;color:#3a423e;margin-right:4px}
a.btn,button{display:inline-flex;align-items:center;justify-content:center;font:inherit;font-weight:600;border:0;border-radius:10px;background:#3d6b52;color:#fff;padding:0 18px;min-height:46px;cursor:pointer;text-decoration:none}
a.btn.alt,button.alt{background:#fff;color:#3d6b52;border:1.5px solid #3d6b52}
.pdf{margin-top:18px;text-align:right}
.req{font-size:13px;color:#3a423e}.req div{margin:1px 0}
@media (max-width:600px){.sheet{margin:0;border-radius:0;padding:20px 16px}.meta,.co{text-align:left}.head{gap:10px}
 th.q,td.q,th.p,td.p{display:none}.mob{display:block;font-size:13px;color:#5b6660;margin-top:2px}
 .cta a.btn{flex:1 1 100%}.pdf{text-align:left}.pdf button{width:100%}}
@page{size:A4;margin:14mm}
@media print{body{background:#fff}.sheet{margin:0;max-width:none;padding:0;box-shadow:none;border-radius:0}.pdf{display:none}.cta{display:none}.banner.draft{display:none}tr{break-inside:avoid}.next{break-inside:avoid;background:#fff}}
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

export function renderQuote(q: Quote, o: { firstName: string; totals: Totals; company: Company; vat: Vat; greeting: string; orderNumber?: number | null; now?: Date }): string {
  const lang = (["ru", "lv", "en"].includes(q.language) ? q.language : "ru") as Lang;
  const t = L[lang];
  const now = o.now ?? new Date();
  const T = o.totals;
  const c = o.company;
  const expired = isExpired(q, now);
  const banners = [
    q.status === "draft" ? `<div class="banner draft">${t.draft}</div>` : "",
    expired && q.status !== "accepted" ? `<div class="banner">${t.expired}</div>` : "",
    q.status === "accepted" ? `<div class="banner ok">${t.accepted}</div>` : "",
    q.status === "declined" ? `<div class="banner">${t.declined}</div>` : "",
  ].join("");
  const rows = q.lines.map((l) => {
    const unit = esc(unitFor(l.unit, lang));
    const price = money(toCents(l.price));
    return `<tr><td>${esc(l.title)}<div class="mob">${qty(l.qty)} ${unit} × ${price}</div></td><td class="r q">${qty(l.qty)} ${unit}</td><td class="r p">${price}</td><td class="r">${money(lineTotal(l.qty, toCents(l.price)))}</td></tr>`;
  }).join("");
  const vatLine = o.vat.showLine && T.vat
    ? `<div class="muted"><span>${o.vat.mode === "included" ? t.vatIn : t.vatOut} ${o.vat.rate}%</span><span>${money(T.vat.vat)}</span></div>` : "";
  const dateStr = dateFmt(ymd(q.sentAt ?? q.createdAt), lang);
  // Шапка компании: только заполненные поля (без пустых строк)
  const coRows = [c.address, [c.regNo && `${t.reg} ${c.regNo}`, c.vatNo && `${t.vat} ${c.vatNo}`].filter(Boolean).join(", "), c.phone, c.email].filter(Boolean) as string[];
  const tel = c.phone ? digits(c.phone) : null;
  const mail = c.email && c.email.includes("@") ? c.email.trim() : null;
  const live = q.status === "sent" || q.status === "draft";
  const until = q.validUntil ? t.until.replace("{date}", dateFmt(q.validUntil, lang)) : "";
  const steps = [
    T.prepay > 0 ? t.stepPay.replace("{sum}", `<b>${money(T.prepay)}</b>`).replace("{until}", until) : t.stepNoPay.replace("{until}", until),
    T.prepay > 0 ? (c.showBank && c.iban ? t.stepBank : t.stepNoBank) : "",
  ].filter(Boolean);
  const cta = [
    tel ? `<a class="btn" href="tel:+${tel}">${t.call}</a>` : "",
    tel ? `<a class="btn alt" href="https://wa.me/${tel}" rel="noopener noreferrer">${t.write}</a>` : "",
    mail ? `<a class="btn alt" href="mailto:${esc(mail)}">${t.mail}</a>` : "",
  ].filter(Boolean).join("");
  const next = live || q.status === "accepted" ? `<div class="next"><h2>${t.next}</h2><ol>${steps.map((x) => `<li>${x}</li>`).join("")}</ol>${cta ? `<div class="cta"><span class="q">${t.questions}</span>${cta}</div>` : ""}</div>` : "";
  const body = `
<div class="sheet">
  <div class="head"><div class="brand">${esc(c.name || "HomeStory")}</div>${coRows.length ? `<div class="co">${coRows.map((r) => `<div>${esc(r)}</div>`).join("")}</div>` : ""}</div>
  <div class="docmeta"><div><h1>${t.offer} ${t.no}${esc(q.number)}</h1>${o.firstName ? `<div class="for muted">${t.forWho}: <b>${esc(o.firstName)}</b></div>` : ""}</div>
    <div class="meta"><div>${t.date}: ${esc(dateStr)}</div>${q.validUntil ? `<div>${t.valid}: <b>${esc(dateFmt(q.validUntil, lang))}</b></div>` : ""}${o.orderNumber ? `<div class="muted">${t.order} ${esc(o.orderNumber)}</div>` : ""}</div></div>
  ${banners}
  <p>${esc(o.greeting.replace(/\{имя\}/g, o.firstName))}</p>
  <table><thead><tr><th>${t.pos}</th><th class="r q">${t.qty}</th><th class="r p">${t.price}</th><th class="r">${t.sum}</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="tot">
    ${T.discount > 0 ? `<div><span>${t.subtotal}</span><span>${money(T.subtotal)}</span></div><div><span>${t.discount} ${esc(q.discountLabel)} ${Number(q.discountPercent)}%</span><span>−${money(T.discount)}</span></div>` : ""}
    ${vatLine}
    <div class="grand"><span>${t.total}</span><span>${money(T.total)}</span></div>
    ${T.prepay > 0 ? `<div><span>${t.prepay} ${Number(q.prepayPercent)}%</span><span>${money(T.prepay)}</span></div><div><span>${t.balance}</span><span>${money(T.balance)}</span></div>` : ""}
  </div>
  ${next}
  ${q.terms.trim() ? `<h2>${t.terms}</h2><div class="terms">${nl2br(q.terms)}</div>` : ""}
  ${companyBlock(c, lang)}
  <div class="pdf"><button type="button" class="alt" onclick="window.print()">${t.savePdf}</button></div>
</div>`;
  return page(`${t.offer} ${q.number}`, lang, body);
}
