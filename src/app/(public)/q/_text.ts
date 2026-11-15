/** Тексты страницы КП: язык КП (ru / lv / en), запасной — русский. */
export type QLang = "ru" | "lv" | "en";
const RU = {
  offer: "Коммерческое предложение", for: "Для", valid: "Действует до", order: "Заказ", items: "Позиции", subtotal: "Подытог", discount: "Скидка",
  vatIn: "в т.ч. НДС (PVN)", vatOut: "НДС (PVN)", total: "Итого", prepay: "Предоплата", balance: "Остаток после предоплаты", pcs: "×",
  terms: "Условия", req: "Реквизиты", reg: "Рег. №", vat: "PVN №", iban: "IBAN", bank: "Банк",
  acceptTitle: "Принять предложение", acceptLead: "Укажите ваше имя и нажмите «Принять»: мы получим ответ сразу и свяжемся по следующим шагам.", name: "Ваше имя и фамилия",
  agree: "Согласен(на) с предложением и условиями", accept: "Принять предложение", acceptSticky: "Принять · {sum}", accepting: "Отправляем…",
  askTitle: "Задать вопрос", askLead: "Ответим сообщением или позвоним.", askText: "Ваш вопрос", askName: "Имя", askContact: "Телефон или почта для ответа", askSend: "Отправить вопрос", optional: "(необязательно)",
  accepted: "Предложение принято. Спасибо! Мы свяжемся с вами по следующим шагам.", acceptedAt: "Принято", declined: "Это предложение заменено новой версией. Свяжитесь с нами: пришлём актуальное.",
  expired: "Срок действия предложения истёк. Свяжитесь с нами, чтобы обновить цены.", nextTitle: "Что дальше",
  nextPay: "После принятия внесите предоплату {sum}{until}.", nextNoPay: "После принятия мы свяжемся с вами и согласуем сроки.", bankHint: "Реквизиты для оплаты — ниже. В назначении платежа укажите номер предложения.",
  sentAccept: "Спасибо, предложение принято", sentAcceptText: "Мы получили ваше согласие и скоро свяжемся.", sentQuestion: "Вопрос отправлен", sentQuestionText: "Мы ответим вам сообщением или звонком.",
  questions: "Вопросы? Мы на связи:", manager: "Ваш менеджер", call: "Позвонить", write: "WhatsApp", until: " до {date}",
} as const;
export type QKey = keyof typeof RU;
const LV: Partial<Record<QKey, string>> = {
  offer: "Komerciālais piedāvājums", for: "Klientam", valid: "Derīgs līdz", order: "Pasūtījums", items: "Pozīcijas", subtotal: "Starpsumma", discount: "Atlaide",
  vatIn: "t.sk. PVN", vatOut: "PVN", total: "Kopā", prepay: "Avanss", balance: "Atlikums pēc avansa",
  terms: "Noteikumi", req: "Rekvizīti", reg: "Reģ. Nr.", vat: "PVN Nr.", iban: "IBAN", bank: "Banka",
  acceptTitle: "Apstiprināt piedāvājumu", acceptLead: "Norādiet savu vārdu un nospiediet «Apstiprināt»: mēs saņemsim atbildi uzreiz un sazināsimies par nākamajiem soļiem.", name: "Jūsu vārds un uzvārds",
  agree: "Piekrītu piedāvājumam un noteikumiem", accept: "Apstiprināt piedāvājumu", acceptSticky: "Apstiprināt · {sum}", accepting: "Sūtām…",
  askTitle: "Uzdot jautājumu", askLead: "Atbildēsim ar ziņu vai piezvanīsim.", askText: "Jūsu jautājums", askName: "Vārds", askContact: "Tālrunis vai e-pasts atbildei", askSend: "Nosūtīt jautājumu", optional: "(nav obligāti)",
  accepted: "Piedāvājums apstiprināts. Paldies! Sazināsimies par nākamajiem soļiem.", acceptedAt: "Apstiprināts", declined: "Šis piedāvājums aizstāts ar jaunu versiju. Sazinieties ar mums: nosūtīsim aktuālo.",
  expired: "Piedāvājuma derīguma termiņš beidzies. Sazinieties ar mums, lai atjaunotu cenas.", nextTitle: "Kas notiek tālāk",
  nextPay: "Pēc apstiprināšanas lūdzu iemaksājiet avansu {sum}{until}.", nextNoPay: "Pēc apstiprināšanas sazināsimies un saskaņosim termiņus.", bankHint: "Maksājuma rekvizīti norādīti zemāk. Maksājuma mērķī norādiet piedāvājuma numuru.",
  sentAccept: "Paldies, piedāvājums apstiprināts", sentAcceptText: "Esam saņēmuši jūsu piekrišanu un drīz sazināsimies.", sentQuestion: "Jautājums nosūtīts", sentQuestionText: "Atbildēsim ar ziņu vai zvanu.",
  questions: "Jautājumi? Esam sasniedzami:", manager: "Jūsu menedžeris", call: "Zvanīt", write: "WhatsApp", until: " līdz {date}",
};
const EN: Partial<Record<QKey, string>> = {
  offer: "Quotation", for: "For", valid: "Valid until", order: "Order", items: "Items", subtotal: "Subtotal", discount: "Discount",
  vatIn: "incl. VAT", vatOut: "VAT", total: "Total", prepay: "Prepayment", balance: "Balance after prepayment",
  terms: "Terms", req: "Company details", reg: "Reg. No.", vat: "VAT No.", iban: "IBAN", bank: "Bank",
  acceptTitle: "Accept the quotation", acceptLead: "Enter your name and press “Accept”: we get your answer at once and will contact you about the next steps.", name: "Your full name",
  agree: "I agree to the quotation and its terms", accept: "Accept the quotation", acceptSticky: "Accept · {sum}", accepting: "Sending…",
  askTitle: "Ask a question", askLead: "We will reply by message or call you.", askText: "Your question", askName: "Name", askContact: "Phone or email for the reply", askSend: "Send question", optional: "(optional)",
  accepted: "Quotation accepted. Thank you! We will contact you about the next steps.", acceptedAt: "Accepted", declined: "This quotation was replaced by a newer version. Please contact us and we will send the current one.",
  expired: "This quotation has expired. Please contact us to refresh the prices.", nextTitle: "What happens next",
  nextPay: "After you accept, please pay the prepayment of {sum}{until}.", nextNoPay: "After you accept, we will contact you to agree on the schedule.", bankHint: "Payment details are below. Please quote the quotation number in the payment reference.",
  sentAccept: "Thank you, quotation accepted", sentAcceptText: "We have received your acceptance and will be in touch soon.", sentQuestion: "Question sent", sentQuestionText: "We will reply by message or call.",
  questions: "Questions? Get in touch:", manager: "Your manager", call: "Call", write: "WhatsApp", until: " by {date}",
};
const DICT: Record<QLang, Partial<Record<QKey, string>>> = { ru: RU, lv: LV, en: EN };
export const qLang = (v: unknown): QLang => (v === "lv" || v === "en" ? v : "ru");
export const qt = (lang: QLang, key: QKey): string => DICT[lang][key] ?? RU[key];
