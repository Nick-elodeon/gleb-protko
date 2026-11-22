/**
 * Фикстура портала Bitrix24 HomeStory в формате ответов REST (как их отдаёт BX.rest.callMethod): user.get, crm.status.list,
 * crm.dealcategory.list (+ категория 0), crm.*.fields, crm.company/contact/lead/deal.list (select *, UF_*), crm.requisite(.bankdetail).list,
 * crm.deal.productrows.get, crm.product(.section).list, crm.activity.list (select *, COMMUNICATIONS), crm.timeline.comment.list, crm.item.list.
 *
 * Две воронки (0 «Шторы на заказ», 2 «Химчистка штор»), заявка → сделка (L55 → D101), контакт с двумя телефонами и его дубль
 * в Bitrix (C13 с тем же мобильным в формате 0037…), компания с реквизитами, свои поля: файл, персональный код, деньги, список, мусорное.
 */
export const PCODE = "040390-12345";
export const IBAN = "LV80HABA0551000000001";

export const users = [
  { ID: "1", ACTIVE: true, NAME: "Глеб", LAST_NAME: "Протко", EMAIL: "owner@homestory.test", WORK_POSITION: "Владелец", UF_DEPARTMENT: [1] },
  { ID: "7", ACTIVE: true, NAME: "Анна", LAST_NAME: "Берзиня", EMAIL: "anna@homestory.test", WORK_POSITION: "Менеджер", PERSONAL_MOBILE: "+37120000777", UF_DEPARTMENT: [1] },
];

const st = (ENTITY_ID: string, STATUS_ID: string, NAME: string, SORT: number, SEMANTICS: "process" | "success" | "failure" = "process", CATEGORY_ID?: string) =>
  ({ ID: String(SORT + ENTITY_ID.length), ENTITY_ID, STATUS_ID, NAME, NAME_INIT: NAME, SORT: String(SORT), SYSTEM: "N", CATEGORY_ID: CATEGORY_ID ?? null, COLOR: "#39A8EF", SEMANTICS: SEMANTICS === "success" ? "S" : SEMANTICS === "failure" ? "F" : null, EXTRA: { SEMANTICS, COLOR: "#39A8EF" } });
export const statuses = [
  st("STATUS", "NEW", "Не обработан", 10), st("STATUS", "IN_PROCESS", "В процессе (не отвечают)", 20), st("STATUS", "PROCESSED", "Обработан", 30),
  st("STATUS", "CONVERTED", "Качественный", 40, "success"), st("STATUS", "JUNK", "Некачественный", 50, "failure"),
  st("DEAL_STAGE", "NEW", "Новая", 10, "process", "0"), st("DEAL_STAGE", "PREPARATION", "Данные от клиента", 20, "process", "0"), st("DEAL_STAGE", "EXECUTING", "Замеры", 30, "process", "0"),
  st("DEAL_STAGE", "WON", "Завершенные", 60, "success", "0"), st("DEAL_STAGE", "LOSE", "Провалена", 70, "failure", "0"),
  st("DEAL_STAGE_2", "C2:NEW", "Новая", 10, "process", "2"), st("DEAL_STAGE_2", "C2:PREPARATION", "Сбор данных", 20, "process", "2"), st("DEAL_STAGE_2", "C2:EXECUTING", "Химчистка", 30, "process", "2"),
  st("DEAL_STAGE_2", "C2:WON", "Завершён", 60, "success", "2"), st("DEAL_STAGE_2", "C2:LOSE", "Провалена", 70, "failure", "2"),
  st("SOURCE", "WEB", "Сайт", 10), st("SOURCE", "UC_DESIGN", "Рекомендация дизайнера Ильзе", 20), st("SOURCE", "UC_IG", "Instagram", 30),
  st("DYNAMIC_162_STAGE_10", "DT162_10:NEW", "Монтаж назначен", 10),
];

export const categories = [{ ID: 0, NAME: "Шторы на заказ", SORT: 100, IS_LOCKED: "N" }, { ID: "2", NAME: "Химчистка штор", SORT: 200, IS_LOCKED: "N", CREATED_DATE: "2023-08-17" }];

const f = (type: string, formLabel: string, extra: Record<string, unknown> = {}) => ({ type, isRequired: false, isReadOnly: false, isImmutable: false, isMultiple: false, isDynamic: true, title: formLabel, listLabel: formLabel, formLabel, filterLabel: formLabel, ...extra });
const std = (type: string, title: string) => ({ type, isRequired: false, isReadOnly: false, isImmutable: false, isMultiple: false, isDynamic: false, title });
export const fields = [
  { entity: "deal", fields: {
    ID: std("integer", "ID"), TITLE: std("string", "Название"), TYPE_ID: std("crm_status", "Тип"), UTM_SOURCE: std("string", "Рекламная система"), BEGINDATE: std("date", "Дата начала"),
    UF_CRM_1690000001: f("string", "Персональный код *паспортные данные"),
    UF_CRM_1690000002: f("double", "Количество окон"),
    UF_CRM_1690000003: f("enumeration", "Ткань", { items: [{ ID: "11", VALUE: "Блэкаут" }, { ID: "12", VALUE: "Лён" }] }),
    UF_CRM_1690000004: f("file", "Фото замеров", { isMultiple: true }),
    UF_CRM_1690000005: f("string", "Тест123"),
    UF_CRM_1690000006: f("money", "Аванс"),
    UF_CRM_1690000007: f("date", "Дата монтажа"),
    UF_CRM_1690000008: f("string", "Комментарий монтажнику"),
    UF_CRM_1690000009: f("string", "Номер счёта"),
    UF_CRM_1690000010: f("string", "Ширина, см"),
  } },
  { entity: "lead", fields: { ID: std("integer", "ID"), TITLE: std("string", "Название лида"), UF_CRM_1700000001: f("string", "Форма"), UF_CRM_1700000002: f("string", "Персональный код") } },
  { entity: "contact", fields: { ID: std("integer", "ID"), NAME: std("string", "Имя"), UF_CRM_1710000001: f("string", "Язык"), UF_CRM_1710000002: f("string", "Персональный код") } },
  { entity: "company", fields: { ID: std("integer", "ID"), TITLE: std("string", "Название компании"), UF_CRM_1720000001: f("string", "PVN номер"), UF_CRM_1720000002: f("string", "Банк"), UF_CRM_1720000003: f("string", "Номер счёта") } },
];

export const productSections = [{ ID: "3", CATALOG_ID: "25", SECTION_ID: null, NAME: "Ткани", XML_ID: "s3" }];
export const products = [{ ID: "9", NAME: "Ткань блэкаут", ACTIVE: "Y", PRICE: "25.00", CURRENCY_ID: "EUR", SECTION_ID: "3", MEASURE: 5, SORT: "100", DESCRIPTION: "" }];

export const companies = [{
  ID: "3", TITLE: "SIA Dizains", COMPANY_TYPE: "PARTNER", ADDRESS_LEGAL: "Brīvības iela 1, Rīga", BANKING_DETAILS: `Swedbank ${IBAN}`,
  PHONE: [{ ID: "31", VALUE_TYPE: "WORK", VALUE: "+371 6700 0000", TYPE_ID: "PHONE" }], EMAIL: [{ ID: "32", VALUE_TYPE: "WORK", VALUE: "info@dizains.test", TYPE_ID: "EMAIL" }],
  ASSIGNED_BY_ID: "7", DATE_CREATE: "2024-02-01T10:00:00+02:00",
  UF_CRM_1720000001: "LV40003000001", UF_CRM_1720000002: "Swedbank", UF_CRM_1720000003: IBAN,
}];
export const requisites = [{ ID: "40", ENTITY_TYPE_ID: "4", ENTITY_ID: "3", PRESET_ID: "1", NAME: "Реквизиты", RQ_COMPANY_NAME: "SIA Dizains", RQ_VAT_ID: "LV40003000001" }];
export const bankDetails = [{ ID: "41", ENTITY_ID: "40", NAME: "Swedbank", RQ_BANK_NAME: "Swedbank AS", RQ_ACC_NUM: IBAN, RQ_SWIFT: "HABALV22" }];

export const contacts = [
  {
    ID: "12", NAME: "Ilze", LAST_NAME: "Kalniņa", TYPE_ID: "CLIENT", SOURCE_ID: "UC_DESIGN", BIRTHDATE: "1990-03-04T03:00:00+03:00", ADDRESS: "Rīga, Elizabetes iela 10",
    HAS_PHONE: "Y", HAS_EMAIL: "Y", ASSIGNED_BY_ID: "7", DATE_CREATE: "2024-03-01T12:00:00+02:00", DATE_MODIFY: "2024-03-02T12:00:00+02:00", COMPANY_ID: "3",
    PHONE: [{ ID: "101", VALUE_TYPE: "WORK", VALUE: "+371 2000 0001", TYPE_ID: "PHONE" }, { ID: "102", VALUE_TYPE: "MOBILE", VALUE: "26 111 222", TYPE_ID: "PHONE" }],
    EMAIL: [{ ID: "103", VALUE_TYPE: "WORK", VALUE: "Ilze@Example.lv", TYPE_ID: "EMAIL" }],
    UF_CRM_1710000001: "LV", UF_CRM_1710000002: PCODE,
  },
  {
    ID: "13", NAME: "Ilze", LAST_NAME: "K.", TYPE_ID: "CLIENT", ASSIGNED_BY_ID: "7", DATE_CREATE: "2025-01-10T09:00:00+02:00",
    PHONE: [{ ID: "111", VALUE_TYPE: "MOBILE", VALUE: "0037126111222", TYPE_ID: "PHONE" }], EMAIL: [],
  },
  { ID: "14", NAME: "Мария", LAST_NAME: "", ASSIGNED_BY_ID: "1", DATE_CREATE: "2025-02-01T09:00:00+02:00", PHONE: [], EMAIL: [{ ID: "121", VALUE_TYPE: "HOME", VALUE: "maria@example.test", TYPE_ID: "EMAIL" }] },
];

export const leads = [
  { ID: "55", TITLE: "Шторы в гостиную", NAME: "Ilze", STATUS_ID: "CONVERTED", STATUS_SEMANTIC_ID: "S", SOURCE_ID: "UC_DESIGN", CONTACT_ID: "12", ASSIGNED_BY_ID: "7", OPPORTUNITY: "0.00", CURRENCY_ID: "EUR", DATE_CREATE: "2024-03-01T11:00:00+02:00", PHONE: [{ VALUE: "+37120000001", VALUE_TYPE: "WORK" }], UF_CRM_1700000001: "Форма на сайте" },
  { ID: "56", TITLE: "Химчистка, 4 шторы", NAME: "Pēteris", LAST_NAME: "Ozols", STATUS_ID: "JUNK", STATUS_SEMANTIC_ID: "F", SOURCE_ID: "WEB", ASSIGNED_BY_ID: "7", DATE_CREATE: "2025-05-01T11:00:00+03:00", PHONE: [{ VALUE: "29 999 999", VALUE_TYPE: "MOBILE" }], UF_CRM_1700000002: "120587-10001" },
  { ID: "57", TITLE: "Консультация по тканям", NAME: "Мария", STATUS_ID: "NEW", STATUS_SEMANTIC_ID: "P", ASSIGNED_BY_ID: "1", DATE_CREATE: "2025-06-01T11:00:00+03:00", EMAIL: [{ VALUE: "MARIA@example.test", VALUE_TYPE: "HOME" }] },
];

export const deals = [
  {
    ID: "101", TITLE: "Шторы в гостиную, Elizabetes 10", TYPE_ID: "SALE", CATEGORY_ID: "0", STAGE_ID: "EXECUTING", STAGE_SEMANTIC_ID: "P", PROBABILITY: null, CURRENCY_ID: "EUR",
    OPPORTUNITY: "1250.50", IS_MANUAL_OPPORTUNITY: "Y", TAX_VALUE: "0.00", LEAD_ID: "55", COMPANY_ID: "3", CONTACT_ID: "12", BEGINDATE: "2024-03-01T03:00:00+02:00", CLOSEDATE: "2024-04-01T03:00:00+03:00",
    OPENED: "Y", CLOSED: "N", COMMENTS: "Клиент просит звонить после 18:00", ASSIGNED_BY_ID: "7", CREATED_BY_ID: "7", MODIFY_BY_ID: "1",
    DATE_CREATE: "2024-03-01T12:30:00+02:00", DATE_MODIFY: "2024-03-10T09:00:00+02:00", MOVED_TIME: "2024-03-05T15:00:00+02:00", SOURCE_ID: "UC_DESIGN",
    UTM_SOURCE: "instagram", UTM_MEDIUM: "cpc", UTM_CAMPAIGN: "shtory_riga", UTM_CONTENT: null, UTM_TERM: null,
    UF_CRM_1690000001: PCODE, UF_CRM_1690000002: "3", UF_CRM_1690000003: "11",
    UF_CRM_1690000004: [{ id: 501, showUrl: "/bitrix/components/bitrix/crm.deal.show/show_file.php?ownerId=101&fieldName=UF_CRM_1690000004&fileId=501", downloadUrl: "/bitrix/components/bitrix/crm.deal.show/show_file.php?ownerId=101&fieldName=UF_CRM_1690000004&fileId=501&download=Y" }],
    UF_CRM_1690000005: "A", UF_CRM_1690000006: "500|EUR", UF_CRM_1690000007: "2026-12-01T00:00:00+02:00", UF_CRM_1690000008: "", UF_CRM_1690000009: IBAN, UF_CRM_1690000010: null,
  },
  {
    ID: "102", TITLE: "Химчистка, 6 полотен", TYPE_ID: "SERVICE", CATEGORY_ID: "2", STAGE_ID: "C2:WON", STAGE_SEMANTIC_ID: "S", CURRENCY_ID: "EUR", OPPORTUNITY: "180", LEAD_ID: null,
    COMPANY_ID: "0", CONTACT_ID: "13", CLOSEDATE: "2025-02-10T03:00:00+02:00", CLOSED: "Y", ASSIGNED_BY_ID: "7", DATE_CREATE: "2025-01-10T10:00:00+02:00", DATE_MODIFY: "2025-02-10T18:00:00+02:00",
    MOVED_TIME: "2025-02-10T18:00:00+02:00", SOURCE_ID: "WEB",
  },
];

export const productRows = [{ ownerType: "D", ownerId: "101", rows: [
  { ID: "1", OWNER_ID: "101", OWNER_TYPE: "D", PRODUCT_ID: "9", PRODUCT_NAME: "Ткань блэкаут", PRICE: "25.00", PRICE_EXCLUSIVE: "20.66", QUANTITY: "12.5", DISCOUNT_TYPE_ID: 2, DISCOUNT_RATE: "0", DISCOUNT_SUM: "0", TAX_RATE: "21", TAX_INCLUDED: "Y", MEASURE_CODE: 6, MEASURE_NAME: "м", SORT: 10 },
  { ID: "2", OWNER_ID: "101", OWNER_TYPE: "D", PRODUCT_ID: 0, PRODUCT_NAME: "Пошив и монтаж", PRICE: "150.00", QUANTITY: "1", DISCOUNT_SUM: "0", TAX_RATE: null, TAX_INCLUDED: "Y", MEASURE_NAME: "усл", SORT: 20 },
] }];

export const activities = [
  {
    ID: "7001", OWNER_ID: "101", OWNER_TYPE_ID: "2", TYPE_ID: "2", PROVIDER_ID: "VOXIMPLANT_CALL", PROVIDER_TYPE_ID: "CALL", SUBJECT: "Входящий звонок", DIRECTION: "1", COMPLETED: "Y",
    START_TIME: "2024-03-02T10:00:00+02:00", END_TIME: "2024-03-02T10:03:00+02:00", CREATED: "2024-03-02T10:00:00+02:00", RESPONSIBLE_ID: "7", DESCRIPTION: "", DESCRIPTION_TYPE: "1",
    COMMUNICATIONS: [{ ID: "1", TYPE: "PHONE", VALUE: "+37120000001", ENTITY_ID: "12", ENTITY_TYPE_ID: "3" }],
  },
  {
    ID: "7002", OWNER_ID: "101", OWNER_TYPE_ID: "2", TYPE_ID: "4", PROVIDER_ID: "CRM_EMAIL", PROVIDER_TYPE_ID: "EMAIL", SUBJECT: "Расчёт штор", DIRECTION: "2", COMPLETED: "Y",
    START_TIME: "2024-03-03T12:00:00+02:00", CREATED: "2024-03-03T12:00:00+02:00", RESPONSIBLE_ID: "7", DESCRIPTION_TYPE: "3",
    DESCRIPTION: "<html><head><style>p{color:red}</style></head><body><p>Добрый день, Ильзе!</p><p>Расчёт&nbsp;во&nbsp;вложении.</p><br><div>--<br>HomeStory</div></body></html>",
    COMMUNICATIONS: [{ ID: "2", TYPE: "EMAIL", VALUE: "ilze@example.lv", ENTITY_ID: "12", ENTITY_TYPE_ID: "3" }],
  },
  {
    ID: "7003", OWNER_ID: "55", OWNER_TYPE_ID: "1", TYPE_ID: "6", PROVIDER_ID: "CRM_TODO", SUBJECT: "Перезвонить по замеру", COMPLETED: "N", DEADLINE: "2024-03-04T18:00:00+02:00",
    CREATED: "2024-03-01T11:30:00+02:00", RESPONSIBLE_ID: "7", DESCRIPTION: "[b]Важно:[/b] уточнить ширину", DESCRIPTION_TYPE: "2", COMMUNICATIONS: [],
  },
  {
    ID: "7004", OWNER_ID: "102", OWNER_TYPE_ID: "2", TYPE_ID: "6", PROVIDER_ID: "IMOPENLINES_SESSION", SUBJECT: "Instagram: Ilze K.", COMPLETED: "Y",
    START_TIME: "2025-01-10T09:30:00+02:00", CREATED: "2025-01-10T09:30:00+02:00", RESPONSIBLE_ID: "7", COMMUNICATIONS: [{ TYPE: "IM", VALUE: "imol|instagram|1|abc", ENTITY_ID: "13", ENTITY_TYPE_ID: "3" }],
  },
];

export const timelineComments = [{ ID: "900", ENTITY_TYPE: "deal", ENTITY_ID: "101", AUTHOR_ID: "7", COMMENT: "[b]Замер[/b] согласован на пятницу", CREATED: "2024-03-04T09:00:00+02:00", FILES: [] }];
export const smartItems = [{ entityTypeId: 162, item: { id: 5, title: "Монтаж в гостиной", stageId: "DT162_10:NEW", categoryId: 10, parentId2: 101, assignedById: 7, createdTime: "2024-03-06T10:00:00+02:00" } }];

/** Порядок сборщика (протокол): справочники и поля раньше записей. */
export const ORDER = [
  ["users", users], ["statuses", statuses], ["categories", categories], ["fields", fields], ["productSections", productSections], ["products", products],
  ["companies", companies], ["requisites", requisites], ["bankDetails", bankDetails], ["contacts", contacts], ["leads", leads], ["deals", deals],
  ["productRows", productRows], ["activities", activities], ["timelineComments", timelineComments], ["smartItems", smartItems],
] as const;
