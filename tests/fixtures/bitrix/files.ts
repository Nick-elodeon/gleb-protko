/**
 * Фикстуры второй части переноса Bitrix24: файлы (поле-файл UF_CRM_1690000004 сделки 101, вложение дела 7003, файл клиента 12)
 * и переписка открытых линий — как их собирает audit/bitrix-collector-files.js из imopenlines.session.history.get.
 * Дело 7004 (IMOPENLINES_SESSION, сделка 102, клиент 13 → склеен с 12) из portal.ts — та же сессия.
 */
import { PCODE } from "./portal";

/** Настоящий PNG 2×2 (sharp делает из него превью). */
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWM4Y2x8xtiYAUIBACPqBMlwUmUNAAAAAElFTkSuQmCC",
  "base64",
);
export const PDF = Buffer.from("%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n", "latin1");

/** Файл сделки 101 из поля «Фото замеров» (fileId 501 из фикстуры сделки). */
export const dealFile = { ownerKind: "deal", ownerExternalId: "101", fileId: "501", name: "zamer-gostinaya.png", mime: "image/png", label: "Фото замеров" } as const;
/** Вложение дела 7003 (дело заявки 55 → сделка 101). */
export const activityFile = { ownerKind: "activity", ownerExternalId: "7003", fileId: "disk:9001", name: "raschet.pdf", mime: "application/pdf" } as const;
/** Файл клиента 12. */
export const contactFile = { ownerKind: "contact", ownerExternalId: "12", fileId: "601", name: "plan.pdf", mime: "application/pdf" } as const;

const msg = (id: number, authorType: "client" | "operator" | "bot" | "system", text: string, date: string, extra: Record<string, unknown> = {}) =>
  ({ id, authorType, authorId: authorType === "operator" ? "7" : authorType === "client" ? "501" : "0", authorName: authorType === "operator" ? "Анна Берзиня" : authorType === "client" ? "Ilze K." : "", text, date, ...extra });

/** Сессия Instagram из дела 7004: клиент, бот, оператор, системное, файл, персональный код в тексте клиента. */
export const igChat = {
  chatId: 3301, sessionId: 4401, contactExternalId: "13", dealExternalId: "102", activityExternalId: "7004", channel: "instagram", title: "Instagram: Ilze K.",
  messages: [
    msg(80001, "system", "Диалог начат", "2025-01-10T09:29:00+02:00"),
    msg(80002, "client", "Здравствуйте! Сколько стоит химчистка [b]6 полотен[/b]?", "2025-01-10T09:30:00+02:00"),
    msg(80003, "bot", "Спасибо! Менеджер ответит в течение 15 минут.", "2025-01-10T09:30:05+02:00"),
    msg(80004, "operator", "Добрый день, Ильзе! 180 евро со снятием и монтажом.", "2025-01-10T09:41:00+02:00"),
    msg(80005, "client", "", "2025-01-10T09:45:00+02:00", { files: [{ id: 77, name: "shtory.jpg", url: "/disk/downloadFile/77/?ncc=1", mime: "image/jpeg" }] }),
    msg(80006, "client", `Договор на меня, код ${PCODE}`, "2025-01-10T09:47:00+02:00"),
  ],
};

/** Продолжение той же сессии следующей пачкой: одно сообщение повторяется, одно новое. */
export const igChatMore = { ...igChat, messages: [igChat.messages[5], msg(80007, "operator", "Записала на пятницу, 10:00.", "2025-01-10T10:02:00+02:00")] };

/** WhatsApp клиента 12 без сделки. */
export const waChat = {
  chatId: 3302, sessionId: 4402, contactExternalId: "12", channel: "whatsappbyedna",
  messages: [msg(81001, "client", "Labdien! Vai var pasūtīt aizkarus?", "2024-02-20T12:00:00+02:00"), msg(81002, "operator", "Labdien! Jā, protams.", "2024-02-20T12:05:00+02:00")],
};

/** Чат без клиента в панели: не найден. */
export const orphanChat = { chatId: 3303, contactExternalId: "999", channel: "telegrambot", messages: [msg(82001, "client", "?", "2024-01-01T10:00:00+02:00")] };
