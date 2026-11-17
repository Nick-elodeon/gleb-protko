/** Words of the invoice page and the PDF for the client: ru / lv / en. */
export type Lang = "ru" | "lv" | "en";
export const LANGS: Lang[] = ["ru", "lv", "en"];
export const isLang = (v: unknown): v is Lang => v === "ru" || v === "lv" || v === "en";

const T = {
  ru: {
    invoice: "Счёт", credit: "Кредитовый счёт (сторно)", number: "№", issued: "Дата", due: "Оплатить до", seller: "Поставщик", buyer: "Плательщик",
    reg: "Рег. №", vatNo: "Номер PVN", address: "Адрес", phone: "Тел.", email: "E-mail", bank: "Банк", iban: "IBAN",
    item: "Наименование", qty: "Кол-во", unit: "Ед.", price: "Цена", sum: "Сумма", subtotal: "Итого по позициям", discount: "Скидка",
    net: "Без PVN", vat: "PVN", total: "К оплате", paid: "Оплачено", left: "Остаток", reference: "Назначение платежа: счёт",
    status_issued: "Ожидает оплаты", status_partial: "Оплачен частично", status_paid: "Оплачен", status_void: "Аннулирован",
    pdf: "Скачать PDF", noSeller: "Реквизиты продавца не заполнены", vatIncl: "цены включают PVN", vatExcl: "PVN добавляется к цене", vatOff: "PVN не применяется",
    payNow: "Оплатить онлайн", thanks: "Спасибо!", page: "Счёт", reverses: "Сторнирует счёт",
  },
  lv: {
    invoice: "Rēķins", credit: "Kreditrēķins (storno)", number: "Nr.", issued: "Datums", due: "Apmaksāt līdz", seller: "Piegādātājs", buyer: "Maksātājs",
    reg: "Reģ. Nr.", vatNo: "PVN nr.", address: "Adrese", phone: "Tālr.", email: "E-pasts", bank: "Banka", iban: "IBAN",
    item: "Nosaukums", qty: "Daudz.", unit: "Mērv.", price: "Cena", sum: "Summa", subtotal: "Kopā par pozīcijām", discount: "Atlaide",
    net: "Bez PVN", vat: "PVN", total: "Apmaksai", paid: "Apmaksāts", left: "Atlikums", reference: "Maksājuma mērķis: rēķins",
    status_issued: "Gaida apmaksu", status_partial: "Daļēji apmaksāts", status_paid: "Apmaksāts", status_void: "Anulēts",
    pdf: "Lejupielādēt PDF", noSeller: "Piegādātāja rekvizīti nav aizpildīti", vatIncl: "cenās iekļauts PVN", vatExcl: "PVN tiek pieskaitīts cenai", vatOff: "PVN netiek piemērots",
    payNow: "Maksāt tiešsaistē", thanks: "Paldies!", page: "Rēķins", reverses: "Storno rēķinu",
  },
  en: {
    invoice: "Invoice", credit: "Credit note (storno)", number: "No.", issued: "Date", due: "Due date", seller: "Supplier", buyer: "Customer",
    reg: "Reg. no.", vatNo: "VAT no.", address: "Address", phone: "Tel.", email: "E-mail", bank: "Bank", iban: "IBAN",
    item: "Description", qty: "Qty", unit: "Unit", price: "Price", sum: "Amount", subtotal: "Subtotal", discount: "Discount",
    net: "Excl. VAT", vat: "VAT", total: "Total due", paid: "Paid", left: "Balance", reference: "Payment reference: invoice",
    status_issued: "Awaiting payment", status_partial: "Partially paid", status_paid: "Paid", status_void: "Void",
    pdf: "Download PDF", noSeller: "Supplier details are not filled in", vatIncl: "prices include VAT", vatExcl: "VAT is added to the price", vatOff: "VAT is not applied",
    payNow: "Pay online", thanks: "Thank you!", page: "Invoice", reverses: "Reverses invoice",
  },
} as const;
export type InvoiceTextKey = keyof (typeof T)["ru"];
export const it = (lang: Lang, k: InvoiceTextKey): string => (T[lang] ?? T.ru)[k];
