/** Проверка формы тела POST /api/import/bitrix: {kind, items}. Сами объекты Bitrix не перечисляются поле за полем (там UF_*). */
import { z } from "zod";
import { BITRIX_KINDS, FILE_ID_RE, FILE_OWNER_KINDS, MAX_ITEMS, type BitrixKind } from "./protocol";

const Id = z.union([z.string().trim().min(1).max(64), z.number().int().nonnegative()]);
const Obj = z.record(z.string(), z.unknown());

const withId = Obj.and(z.object({ ID: Id }));
const OptId = Id.nullish();

/** Сообщение открытой линии (imopenlines.session.history.get / im.dialog.messages.get), уже разобранное сборщиком. */
const OlMessage = z.object({
  id: Id,
  authorType: z.enum(["client", "operator", "bot", "system"]),
  authorId: OptId,
  authorName: z.string().max(200).nullish(),
  text: z.string().max(20000).default(""),
  date: z.string().min(1).max(40),
  files: z.array(z.object({ id: OptId, name: z.string().max(255).nullish(), url: z.string().max(2000).nullish(), mime: z.string().max(120).nullish() })).max(50).nullish(),
});
const OlChat = z.object({
  chatId: Id,
  sessionId: OptId,
  contactExternalId: OptId,
  dealExternalId: OptId,
  leadExternalId: OptId,
  activityExternalId: OptId,
  /** Источник Bitrix: «whatsappbyedna», «telegrambot», «instagram», «livechat»… */
  channel: z.string().max(80).nullish(),
  title: z.string().max(300).nullish(),
  messages: z.array(OlMessage).max(5000),
});
const ITEM: Record<BitrixKind, z.ZodType> = {
  users: withId, categories: withId, productSections: withId, products: withId, companies: withId, requisites: withId, bankDetails: withId,
  contacts: withId, leads: withId, deals: withId, activities: withId, timelineComments: withId,
  statuses: Obj.and(z.object({ ENTITY_ID: z.string().min(1).max(80), STATUS_ID: z.string().min(1).max(80) })),
  fields: z.object({ entity: z.enum(["deal", "lead", "contact", "company"]), fields: z.record(z.string().max(120), Obj) }),
  productRows: z.object({ ownerType: z.enum(["D", "L"]).default("D"), ownerId: Id, rows: z.array(Obj).max(500) }),
  smartItems: z.object({ entityTypeId: z.number().int().positive(), item: Obj.and(z.object({ id: Id })), _typeTitle: z.string().max(200).optional(), _labels: z.record(z.string(), z.string().max(300)).optional() }),
  olChats: OlChat,
};

export const BitrixBody = z.object({ kind: z.enum(BITRIX_KINDS), items: z.array(z.unknown()).max(MAX_ITEMS) }).transform((b, ctx) => {
  const schema = ITEM[b.kind];
  const items: Record<string, unknown>[] = [];
  b.items.forEach((it, i) => {
    const r = schema.safeParse(it);
    if (!r.success) { for (const iss of r.error.issues) ctx.addIssue({ code: "custom", path: ["items", i, ...iss.path.map((p) => (typeof p === "symbol" ? String(p) : p))], message: iss.message }); return; }
    items.push(r.data as Record<string, unknown>);
  });
  return { kind: b.kind, items };
});
export type BitrixBodyT = z.infer<typeof BitrixBody>;
export type OlChatT = z.infer<typeof OlChat>;

/** Поля формы POST /api/import/bitrix/file (кроме самого файла). */
export const BitrixFileForm = z.object({
  ownerKind: z.enum(FILE_OWNER_KINDS),
  ownerExternalId: z.string().trim().regex(/^\d{1,20}$/),
  fileId: z.string().trim().regex(FILE_ID_RE),
  name: z.string().trim().max(255).optional(),
  mime: z.string().trim().max(120).optional(),
  label: z.string().trim().max(200).optional(),
});
