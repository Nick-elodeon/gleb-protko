/**
 * «Помощник сметы»: the small typed edit language the assistant answers with, its application to a COPY of the estimate and the
 * «было → стало» of the result. Pure apart from the optional supplier-blind lookup (`ApplyEnv.blinds`, injected by the server).
 *
 * Ops address positions by their number as the model saw them (`pos`, 1-based); before anything is stored they are pinned to the
 * position ids (`pid`), so a stored proposal re-applies to a document that changed meanwhile, or fails loudly (OpError → 409).
 * Every change of what a position IS (size, items: fabrics, ratio, panels, cornice, blinds…) goes through the smart input and the
 * same refill as «Подобрать строки» (`refillPosition`: formulas and lines recompute exactly the same way, hand edits stay); a line
 * op is the editor's own hand edit of a cell (a number, a price, a coefficient of the formula). `fromDescription` / `copyPosition`
 * are resolved by the server into `addPositions` (the parsed / copied positions themselves), so a re-apply never calls the model.
 */
import { z } from "zod";
import { t } from "@/i18n";
import { refillPosition, smartPositionWithSize } from "./fill";
import { evalFormula, renderFx, withValues } from "./formula";
import { newExtra } from "./blank";
import { zoneForPlace } from "./rules";
import type { EstimateResult } from "./calc";
import { EstimateDoc, PositionInput, type BlockKind, type CatalogItem, type EstimateRules, type LineKey } from "./types";
import type { BlindItem, BlindType, CurtainRole, Opening, SmartItem, SmartPosition } from "./smart/types";
import type { AssistantChange } from "./assistant-types";
import { denseTarget, DENSE_KINDS, namedDense, rowKind, type AttachKind } from "./attach";

// ------------------------------------------------------------------ the language

const BLIND_KINDS = ["plise", "rullo", "zebra", "kasete", "koka", "alu", "vert", "other"] as const satisfies readonly BlindType[];
const ROLES = ["tulle", "curtain", "blackout", "velvet"] as const satisfies readonly CurtainRole[];
const ITEM_TYPES = ["curtain", "roman", "blind", "cornice", "extra"] as const;
const eurN = z.number().min(0).max(100_000);
const pos = z.number().int().min(1).max(60).meta({ description: "Номер позиции (окна) в смете, как в facts.estimate.positions[].pos" });
const item = z.number().int().min(1).max(40).meta({ description: "Номер изделия в позиции, как в items[].item" });
const LINE_REF = /^(?:b([1-9]\d?)\.(fabric|work|tape|hooks)|e([1-9]\d?)|b([1-9]\d?))$/;
const lineRef = z.string().regex(LINE_REF).meta({ description: "Строка позиции, как lines[].line: «b1.fabric», «b2.work», «e3»; «b2» — весь блок (только для removeLine)" });

export const ItemSet = z.object({
  fabric: z.string().max(120).meta({ description: "Ткань (код / название как в каталоге) — штора, тюль, римская; ткань / цвет жалюзи" }),
  role: z.enum(ROLES).meta({ description: "Вид шторы: tulle — тюль; curtain — портьера; blackout — блэкаут; velvet — бархат (MV)" }),
  ratio: z.number().min(1).max(4).meta({ description: "Сборка ленты: 1:2 → 2, 1:1.5 → 1.5" }),
  panels: z.union([z.literal(1), z.literal(2)]).meta({ description: "Полотен: 2 — пара, 1 — одно полотно" }),
  cut: z.enum(["width", "height"]).meta({ description: "Крой: height — полотнами по высоте (не переворачиваем), width — по ширине рулона" }),
  rollWidth: z.number().positive().max(5).meta({ description: "Ширина ткани (рулона), м" }),
  passes: z.number().int().min(1).max(12).meta({ description: "Горизонтальных швов" }),
  hem: z.number().positive().max(0.5).meta({ description: "Двойной подгиб низа, м" }),
  patterned: z.boolean().meta({ description: "Ткань с рисунком / с раппортом («ткань с рисунком», «у неё раппорт», «ar rakstu»): true → к метрам этой ткани один раз + 0.50 раппорт; false — однотонная (без раппорта)" }),
  priceEur: eurN.nullable().meta({ description: "Цена за единицу, € (ткань — за метр, жалюзи — за штуку, карниз — за метр); null — вернуть цену из прайса" }),
  discount: z.number().min(0).max(100).meta({ description: "Скидка на строку, %" }),
  workPriceEur: eurN.meta({ description: "Цена пошива за метр строчки, €" }),
  tape: z.string().max(40).nullable().meta({ description: "Особая лента шторы («Wave»); null — обычная" }),
  tapePriceEur: eurN.meta({ description: "Цена ленты за метр, €" }),
  lining: z.union([z.string().max(120), z.boolean()]).meta({ description: "Подкладка: название ткани или true / false" }),
  blinds: z.number().int().min(1).max(6).meta({ description: "Римская: сколько римских штор в одном окне рядом" }),
  mechanismPriceEur: eurN.meta({ description: "Римская: цена подъёмной системы, €" }),
  romanTape: z.object({
    placement: z.enum(["sides3", "perimeter", "vertical", "bottom"]),
    priceEur: eurN.optional(), name: z.string().max(160).optional(), workPriceEur: eurN.optional(),
  }).nullable().meta({ description: "Римская: декоративная лента (null — без ленты)" }),
  blind: z.enum(BLIND_KINDS).meta({ description: "Вид жалюзи" }),
  system: z.string().max(80).meta({ description: "Система жалюзи, если названа («Vegas PV2»)" }),
  veids: z.string().max(160).meta({ description: "«Veids»: серия / цвет / вариант строки" }),
  qty: z.number().min(0).max(1000).meta({ description: "Количество (жалюзи, доп. строка)" }),
  profile: z.string().max(60).meta({ description: "Карниз: профиль и цвет как в каталоге («KS melns», «KS balts», «DS», «Cabin»)" }),
  length: z.number().positive().max(30).nullable().meta({ description: "Карниз: длина, м; null — по ширине окна" }),
  rows: z.union([z.literal(1), z.literal(2)]).meta({ description: "Карниз: рядов шин (2 — тюль + штора)" }),
  runners: z.boolean().meta({ description: "Карниз: шнур с бегунками" }),
  name: z.string().max(160).meta({ description: "Доп. строка: что это" }),
  unit: z.string().max(16).meta({ description: "Доп. строка: единица (gab., m)" }),
}).partial();
export type ItemSet = z.infer<typeof ItemSet>;

const opFromDescription = z.object({ op: z.literal("fromDescription"), text: z.string().trim().min(3).max(30000).meta({ description: "Описание НОВЫХ окон словами человека (или расшифровка эскиза с фото: все размеры и подписи текстом)" }) });
const opSetPosition = z.object({
  op: z.literal("setPosition"), pos,
  room: z.string().max(120).optional(), windows: z.number().int().min(1).max(50).optional(),
  width: z.number().positive().max(30).optional(), height: z.number().positive().max(30).optional(),
  cornice: z.number().positive().max(30).nullable().optional().meta({ description: "Карниз, м; null — по ширине окна" }),
  note: z.string().max(500).optional(),
});
const opRemovePosition = z.object({ op: z.literal("removePosition"), pos });
const opCopyPosition = z.object({ op: z.literal("copyPosition"), estimate: z.number().int().min(1).meta({ description: "Номер другой сметы из facts.other_estimates" }), pos, replace: pos.optional().meta({ description: "Заменить эту позицию текущей сметы; не задано — добавить новой" }) });
const opAddItem = z.object({ op: z.literal("addItem"), pos, type: z.enum(ITEM_TYPES), set: ItemSet.default({}) });
const opSetItem = z.object({ op: z.literal("setItem"), pos, item, set: ItemSet });
const opRemoveItem = z.object({ op: z.literal("removeItem"), pos, item });
const opSetLine = z.object({
  op: z.literal("setLine"), pos, line: lineRef,
  name: z.string().max(160).optional(), variant: z.string().max(160).optional(), qty: z.number().min(0).max(100_000).optional(),
  priceEur: eurN.optional(), discount: z.number().min(0).max(100).optional(),
  coef: z.record(z.string().max(12), z.number().min(0).max(100_000)).optional().meta({ description: "Новые коэффициенты формулы количества (имена из lines[].coef): «без запаса» → {a: 0} / {d: 0}" }),
});
const opRemoveLine = z.object({ op: z.literal("removeLine"), pos, line: lineRef });
const opAddLine = z.object({
  op: z.literal("addLine"), pos, name: z.string().min(1).max(160), variant: z.string().max(160).default(""), qty: z.number().min(0).max(100_000).default(1), unit: z.string().max(16).default("gab."), priceEur: eurN.default(0),
  as: z.enum(["lining", "trim", "bottom"]).optional().meta({ description: "lining — подкладка (Odere, лайнинг, блэкаут); trim — пришивная декоративная лента, бахрома, кисти, тесьма, шторная лента; bottom — низ из другой ткани (Audums apakša): такая строка встаёт ВНУТРИ блока шторы, не в «Карниз и монтаж». Карниз, шины, кронштейны, монтаж — без as" }),
  block: z.number().int().min(1).max(12).optional().meta({ description: "Номер блока шторы в позиции (b1 → 1), в который встаёт подкладка / лента; не указан — определю сам по названию ткани или единственной плотной шторе" }),
});
const opSetMontage = z.object({
  op: z.literal("setMontage"), mode: z.enum(["with", "without"]).optional().meta({ description: "Монтаж во всей смете: with — с монтажом, without — без" }),
  pos: pos.optional(), priceEur: eurN.nullable().optional().meta({ description: "Цена монтажа позиции, €; null — по правилам" }),
  existingCornice: z.boolean().optional().meta({ description: "Позиция: вешаем на существующий карниз" }), addEur: eurN.optional().meta({ description: "Позиция: доплата к монтажу, €" }),
});
const opSetBlindChoice = z.object({
  op: z.literal("setBlindChoice"), pos, item,
  field: z.string().min(1).max(80).meta({ description: "Поле выбора жалюзи, как в facts.blind_cards[].fields[].field («монтаж», «управление», «цвет системы») или «цвет» для ткани; короткие слова и опечатки ок" }),
  value: z.string().min(1).max(120).meta({ description: "Вариант этого поля, как сказал человек или как в списке options («B», «в проем», «SONA SNB 004 ivory»). Короткое слово/буква рядом с названием поля — это вариант (Б → B). Сервер сам найдёт его в каталоге; если вариантов несколько — спросит кнопками" }),
});
const opSetDelivery = z.object({
  op: z.literal("setDelivery"), mode: z.enum(["company", "client"]).optional().meta({ description: "company — доставляем мы, client — клиент заберёт сам" }),
  place: z.string().max(120).optional(), zone: z.string().max(40).optional(), priceEur: eurN.nullable().optional(),
});
const opSetDiscount = z.object({ op: z.literal("setDiscount"), percent: z.number().min(0).max(100) });
const opSetClient = z.object({ op: z.literal("setClient"), name: z.string().max(160).optional(), phone: z.string().max(60).optional(), address: z.string().max(240).optional() });
const opSetNotes = z.object({ op: z.literal("setNotes"), text: z.string().max(4000), append: z.boolean().default(false) });

/**
 * Marks every op may carry: `extra` — the request did not ask for it (the assistant does it on the way: «заодно»), `check` — the request
 * was ambiguous and this is the most likely reading; the text says what to check (shown as «Проверьте: …», never blocking).
 */
const marks = { extra: z.boolean().optional().meta({ description: "true — этого в просьбе не было, делаю заодно (покажется под «Заодно»)" }),
  check: z.string().max(200).optional().meta({ description: "Просьба неоднозначна и взят самый вероятный вариант: что проверить, одной фразой («взял окно 1 — гостиная»)" }) };

/** What the model may answer with. */
export const ModelOp = z.discriminatedUnion("op", [
  opFromDescription.extend(marks), opSetPosition.extend(marks), opRemovePosition.extend(marks), opCopyPosition.extend(marks), opAddItem.extend(marks),
  opSetItem.extend(marks), opSetBlindChoice.extend(marks), opRemoveItem.extend(marks), opSetLine.extend(marks), opRemoveLine.extend(marks), opAddLine.extend(marks),
  opSetMontage.extend(marks), opSetDelivery.extend(marks), opSetDiscount.extend(marks), opSetNotes.extend(marks),
]);
export type ModelOp = z.infer<typeof ModelOp>;

/** `fromDescription` / `copyPosition` resolved: the positions themselves and the document fields the description set. */
export type AddPositionsOp = {
  op: "addPositions"; positions: PositionInput[]; replacePid?: string; dropUnused?: boolean;
  set?: { client?: Partial<EstimateDoc["client"]>; montageMode?: EstimateDoc["montageMode"]; delivery?: EstimateDoc["delivery"]; discount?: number; notes?: string };
  /** The description it came from (learning: the estimate's draft). */
  source?: string; lessonIds?: string[];
  /** The model was not available: the description was read by the simple parser (why, shown with the proposal). */
  note?: string | null;
};
type Pinned = { pid?: string; itemType?: string; blockKind?: string; /** addLine: the id of the block the line goes into (lining / trim). */ attachBlock?: string;
  /** setBlindChoice: the catalog field / option the words were resolved to (server, `pinChoices`) and the value before. */ fieldId?: string; optionId?: string; before?: string | null };
/** The client fields (the model gives them as top-level answer fields: those are the only ones its masked words are restored in). */
export type SetClientOp = z.infer<typeof opSetClient>;
/** What is stored and applied. */
export type StoredOp = (Exclude<ModelOp, { op: "fromDescription" } | { op: "copyPosition" }> & Pinned) | AddPositionsOp | SetClientOp;

export class OpError extends Error {}

// ------------------------------------------------------------------ helpers

const cents = (eur: number) => Math.round(eur * 100);
/** An untouched position of the empty sheet (no sizes, no fabric, no extras): replaced by a description, never kept above it. */
export const usedPosition = (p: PositionInput) => !!(p.width || p.height || p.cornice || p.room.trim() || p.extras.length || p.blocks.some((x) => x.lines.fabric.name.trim()));
const isBlockItem = (it: SmartItem) => it.type === "curtain" || it.type === "roman";

/** The smart input of a position as the assistant sees it (the stored one with the editor's size, or one read from the rows). */
export const itemsOf = (p: PositionInput): SmartItem[] => smartPositionWithSize(p).input.items;

function parseLine(ref: string): { block: number; key: LineKey | null } | { extra: number } {
  const m = LINE_REF.exec(ref);
  if (!m) throw new OpError(`line ${ref}`);
  if (m[3]) return { extra: Number(m[3]) - 1 };
  if (m[4]) return { block: Number(m[4]) - 1, key: null };
  return { block: Number(m[1]) - 1, key: m[2] as LineKey };
}

/**
 * Pin the model's ops to the document they were written for: position numbers → ids, item numbers → their type, block lines →
 * the block kind. A number that points nowhere is an OpError (the model is asked again).
 */
export function pinOps(doc: EstimateDoc, ops: Exclude<ModelOp, { op: "fromDescription" } | { op: "copyPosition" }>[]): StoredOp[] {
  return ops.map((op) => {
    if (!("pos" in op) || op.pos === undefined) return { ...op };
    const p = doc.positions[op.pos - 1];
    if (!p) throw new OpError(t("estimates.assistant.err.pos", { n: op.pos }));
    const out: StoredOp = { ...op, pid: p.id } as StoredOp;
    if (op.op === "setItem" || op.op === "removeItem" || op.op === "setBlindChoice") {
      const it = itemsOf(p)[op.item - 1];
      if (!it) throw new OpError(t("estimates.assistant.err.item", { n: op.item, pos: op.pos }));
      (out as Pinned).itemType = it.type;
    }
    if (op.op === "addLine") {
      const as = op.as ?? attachKind(op.name, op.variant);
      if (as) {
        const to = blockForAttach(p, `${op.name} ${op.variant}`, op.block);
        if (to) {
          (out as Pinned).attachBlock = to.id;
          Object.assign(out, { as });
          if (to.ask && !("check" in op && op.check)) Object.assign(out, { check: to.ask });
        }
      }
    }
    if (op.op === "setLine" || op.op === "removeLine") {
      const l = parseLine(op.line);
      if ("extra" in l) { if (!p.extras[l.extra]) throw new OpError(t("estimates.assistant.err.line", { line: op.line, pos: op.pos })); }
      else {
        const b = p.blocks[l.block];
        if (!b) throw new OpError(t("estimates.assistant.err.line", { line: op.line, pos: op.pos }));
        (out as Pinned).blockKind = b.kind;
      }
    }
    return out;
  });
}

export type ApplyEnv = {
  rules: EstimateRules;
  catalog: readonly CatalogItem[];
  /** Supplier blinds of a refilled input: re-priced for a new size (`before`) and looked up when said in words (server only). */
  blinds?: (input: SmartPosition, before: Opening[] | null) => Promise<void>;
  /** One choice of a supplier-linked blind changed (монтаж, управление, цвет…): the supplier's price asked again (server only). */
  blindChoice?: (it: BlindItem, fieldId: string, optionId: string) => Promise<void>;
};

// ------------------------------------------------------------------ lining / trim go INSIDE the curtain's block

/** What a hand-added row is: the curtain's lining, a sewn-on trim, the bottom fabric, or neither (cornice, rails, brackets, montage…). */
export function attachKind(name: string, variant = ""): AttachKind | null {
  return rowKind(name, variant);
}

/**
 * The block a lining / trim row belongs to: the one asked (`block`), else the dense curtain whose fabric the text names, else the only
 * dense curtain of the window. Several and none named → the first one, with a question («Проверьте»); none → null (an ordinary row).
 */
export function blockForAttach(p: PositionInput, text: string, block?: number): { id: string; ask?: string } | null {
  if (block) { const b = p.blocks[block - 1]; if (!b) throw new OpError("line"); return { id: b.id }; }
  const dense = p.blocks.filter((b) => DENSE_KINDS.includes(b.kind));
  if (!dense.length) return null;
  const at = denseTarget(p.blocks, text);
  if (at !== null) return { id: p.blocks[at].id };
  const first = namedDense(p.blocks, text)[0] ?? dense[0];
  return { id: first.id, ask: t("estimates.assistant.ask.attach", { fabric: first.lines.fabric.name.trim() || "—" }) };
}

function indexOf(doc: EstimateDoc, pid: string | undefined): number {
  const i = doc.positions.findIndex((p) => p.id === pid);
  if (i < 0) throw new OpError("position");
  return i;
}

async function refill(doc: EstimateDoc, i: number, input: SmartPosition, before: Opening[] | null, env: ApplyEnv): Promise<void> {
  if (env.blinds && input.items.some((it) => it.type === "blind")) await env.blinds(input, before);
  doc.positions[i] = refillPosition(doc.positions[i], input, env.rules, env.catalog, doc.montageMode === "with").position;
}

/** The fields of one item as the request says them (euros → cents; null → back to automatic). */
export function setItemFields(it: SmartItem, s: ItemSet): void {
  const price = (cur: { price?: number }) => { if (s.priceEur === null) delete cur.price; else if (s.priceEur !== undefined) cur.price = cents(s.priceEur); };
  const disc = (cur: { discountPct?: number }) => { if (s.discount !== undefined) cur.discountPct = s.discount; };
  if (it.type === "curtain") {
    if (s.fabric !== undefined) it.fabric = s.fabric.trim();
    if (s.role) it.role = s.role;
    if (s.ratio !== undefined) it.ratio = s.ratio;
    if (s.panels !== undefined) it.panels = s.panels;
    if (s.cut) it.cut = s.cut;
    if (s.rollWidth !== undefined) it.rollWidth = s.rollWidth;
    if (s.passes !== undefined) it.passes = s.passes;
    if (s.hem !== undefined) it.hem = s.hem;
    if (s.patterned !== undefined) it.patterned = s.patterned;
    if (s.workPriceEur !== undefined) it.workPrice = cents(s.workPriceEur);
    if (s.tape === null) delete it.tape; else if (s.tape !== undefined) it.tape = s.tape;
    if (s.tapePriceEur !== undefined) it.tapePrice = cents(s.tapePriceEur);
    if (s.lining !== undefined) { if (s.lining === false) delete it.lining; else it.lining = s.lining; }
    price(it); disc(it);
  } else if (it.type === "roman") {
    if (s.fabric !== undefined) it.fabric = s.fabric.trim();
    if (s.rollWidth !== undefined) it.rollWidth = s.rollWidth;
    if (s.blinds !== undefined) it.blinds = s.blinds;
    if (s.lining !== undefined) { if (s.lining === false) delete it.lining; else it.lining = s.lining; }
    if (s.mechanismPriceEur !== undefined) it.mechanismPrice = cents(s.mechanismPriceEur);
    if (s.romanTape === null) { delete it.tape; it.noTape = true; }
    else if (s.romanTape) {
      const rt = s.romanTape;
      it.tape = { placement: rt.placement, ...(rt.priceEur !== undefined ? { price: cents(rt.priceEur) } : {}), ...(rt.name ? { name: rt.name } : {}), ...(rt.workPriceEur !== undefined ? { workPrice: cents(rt.workPriceEur) } : {}) };
      delete it.noTape;
    }
    price(it); disc(it);
  } else if (it.type === "blind") {
    if (s.blind) it.blind = s.blind;
    if (s.veids !== undefined) it.veids = s.veids;
    if (s.qty !== undefined) it.qty = s.qty;
    if (s.system !== undefined) it.systemSaid = s.system;
    // another fabric / colour / system said: looked up in the supplier catalogs and priced again
    if (s.fabric !== undefined || s.system !== undefined || s.blind) {
      if (s.fabric !== undefined) it.fabric = s.fabric.trim();
      else it.fabric ??= "";
      delete it.supplier; delete it.match; delete it.system;
      if (s.priceEur === undefined) delete it.price;
    }
    price(it); disc(it);
  } else if (it.type === "cornice") {
    if (s.profile !== undefined) it.profile = s.profile;
    if (s.length === null) delete it.length; else if (s.length !== undefined) it.length = s.length;
    if (s.rows !== undefined) it.rows = s.rows;
    if (s.runners !== undefined) it.runners = s.runners;
    price(it); disc(it);
  } else {
    if (s.name !== undefined) it.name = s.name;
    if (s.veids !== undefined) it.veids = s.veids;
    if (s.qty !== undefined) it.qty = s.qty;
    if (s.unit !== undefined) it.unit = s.unit;
    if (s.priceEur !== undefined) it.price = s.priceEur === null ? 0 : cents(s.priceEur);
    disc(it);
  }
}

function newItem(type: (typeof ITEM_TYPES)[number], s: ItemSet): SmartItem {
  const it: SmartItem = type === "curtain" ? { type, fabric: "" }
    : type === "roman" ? { type, fabric: "" }
    : type === "blind" ? { type, blind: s.blind ?? "other", ...(s.fabric !== undefined ? { fabric: "" } : {}) }
    : type === "cornice" ? { type, profile: "KS balts" }
    : { type, name: "", qty: 1, price: 0 };
  setItemFields(it, s);
  return it;
}

/** The smart block of a block-producing item (the k-th curtain / roman item ↔ the k-th suggested block). */
function smartBlockOf(p: PositionInput, items: SmartItem[], idx: number) {
  const k = items.slice(0, idx).filter(isBlockItem).length;
  return p.blocks.filter((b) => b.lines.fabric.sv)[k] ?? null;
}

// ------------------------------------------------------------------ apply

async function applyOne(doc: EstimateDoc, op: StoredOp, env: ApplyEnv): Promise<void> {
  switch (op.op) {
    case "addPositions": {
      const fresh = op.positions.map((p) => PositionInput.parse(structuredClone(p)));
      if (op.replacePid) {
        const i = indexOf(doc, op.replacePid);
        doc.positions.splice(i, 1, ...fresh);
      } else {
        if (op.dropUnused) doc.positions = doc.positions.filter(usedPosition);
        doc.positions.push(...fresh);
      }
      const s = op.set;
      if (s?.client) for (const k of ["name", "phone", "address"] as const) { const v = s.client[k]; if (v && !doc.client[k]) doc.client[k] = v; }
      if (s?.montageMode) doc.montageMode = s.montageMode;
      if (s?.delivery) doc.delivery = structuredClone(s.delivery);
      if (s?.discount !== undefined) doc.discount = s.discount;
      if (s?.notes) doc.notes = [doc.notes, s.notes].filter(Boolean).join("\n").slice(0, 4000);
      return;
    }
    case "removePosition": doc.positions.splice(indexOf(doc, op.pid), 1); return;
    case "setPosition": {
      const i = indexOf(doc, op.pid);
      const p = doc.positions[i];
      if (op.room !== undefined) p.room = op.room;
      if (op.windows !== undefined) p.windows = op.windows;
      if (op.width !== undefined) p.width = op.width;
      if (op.height !== undefined) p.height = op.height;
      if (op.cornice !== undefined) p.cornice = op.cornice;
      if (op.note !== undefined) p.note = op.note;
      // the window size typed is the truth: the stored input follows it and the lines are computed again (as the editor's resize)
      if (p.smart?.input) { const sized = smartPositionWithSize(p); await refill(doc, i, sized.input, sized.before, env); }
      return;
    }
    case "addItem": case "setItem": case "removeItem": {
      const i = indexOf(doc, op.pid);
      const p = doc.positions[i];
      const sized = smartPositionWithSize(p);
      const items = sized.input.items;
      if (op.op === "addItem") items.push(newItem(op.type, op.set ?? {}));
      else {
        const it = items[op.item - 1];
        if (!it || (op.itemType && it.type !== op.itemType)) throw new OpError("item");
        if (op.op === "removeItem") {
          // the block of a removed curtain leaves with it, so the hand edits of the next block stay on that block
          if (isBlockItem(it) && p.smart) { const b = smartBlockOf(p, items, op.item - 1); if (b) p.blocks.splice(p.blocks.indexOf(b), 1); }
          items.splice(op.item - 1, 1);
        } else {
          if (isBlockItem(it) && op.set.fabric !== undefined && p.smart) {
            // another fabric: the old fabric's hand name / price do not carry over
            const b = smartBlockOf(p, items, op.item - 1);
            if (b?.lines.fabric.sv) { b.lines.fabric.name = b.lines.fabric.sv.name; b.lines.fabric.price = b.lines.fabric.sv.price; }
          }
          setItemFields(it, op.set);
          // a price said for a supplier-linked blind: the refill keeps the OLD price of the same link (the editor's hand price), so the line takes it first
          if (it.type === "blind" && it.supplier && typeof op.set.priceEur === "number") {
            const l = it.supplier;
            const row = p.extras.find((e) => e.supplier && e.supplier.supplier === l.supplier && e.supplier.product === l.product && JSON.stringify(e.supplier.choices) === JSON.stringify(l.choices) && e.supplier.w === l.w && e.supplier.h === l.h);
            if (row) { row.price = cents(op.set.priceEur); row.needs = null; }
          }
        }
      }
      await refill(doc, i, sized.input, p.smart?.input ? sized.before : null, env);
      return;
    }
    case "setBlindChoice": {
      const i = indexOf(doc, op.pid);
      const p = doc.positions[i];
      const sized = smartPositionWithSize(p);
      const it = sized.input.items[op.item - 1];
      if (!it || it.type !== "blind" || !it.supplier || !op.fieldId || !op.optionId || !env.blindChoice) throw new OpError("item");
      await env.blindChoice(it, op.fieldId, op.optionId);
      await refill(doc, i, sized.input, p.smart?.input ? sized.before : null, env);
      return;
    }
    case "setLine": case "removeLine": {
      const p = doc.positions[indexOf(doc, op.pid)];
      const ref = parseLine(op.line);
      if ("extra" in ref) {
        const e = p.extras[ref.extra];
        if (!e) throw new OpError("line");
        if (op.op === "removeLine") { p.extras.splice(ref.extra, 1); return; }
        if (op.name !== undefined) e.name = op.name;
        if (op.variant !== undefined) e.variant = op.variant;
        if (op.qty !== undefined) { e.qty = op.qty; e.qf = null; }
        if (op.coef && e.fx) { e.fx = withValues(e.fx, op.coef); e.qty = evalFormula(renderFx(e.fx)); e.qf = null; }
        if (op.priceEur !== undefined) { e.price = cents(op.priceEur); e.needs = null; }
        if (op.discount !== undefined) e.discount = op.discount;
        return;
      }
      const b = p.blocks[ref.block];
      if (!b || (op.blockKind && b.kind !== op.blockKind)) throw new OpError("line");
      if (op.op === "removeLine") { p.extras = p.extras.filter((e) => e.attach?.block !== b.id); p.blocks.splice(ref.block, 1); return; }
      if (!ref.key) throw new OpError("line");
      const l = b.lines[ref.key];
      if (op.name !== undefined) l.name = op.name;
      if (op.qty !== undefined) { l.qty = op.qty; l.qf = null; }
      if (op.coef && l.fx) { l.fx = withValues(l.fx, op.coef); l.qty = evalFormula(renderFx(l.fx)); l.qf = null; }
      if (op.priceEur !== undefined) { l.price = cents(op.priceEur); l.needs = null; }
      if (op.discount !== undefined) l.discount = op.discount;
      return;
    }
    case "addLine": {
      const p = doc.positions[indexOf(doc, op.pid)];
      const to = op.attachBlock && op.as && p.blocks.some((b) => b.id === op.attachBlock) ? { block: op.attachBlock, as: op.as } : null;
      p.extras.push(newExtra({ name: op.name, variant: op.variant, qty: op.qty, unit: op.unit, price: cents(op.priceEur), ...(to ? { attach: to } : {}) }));
      return;
    }
    case "setMontage": {
      if (op.mode) doc.montageMode = op.mode;
      if (!op.pid) return;
      const i = indexOf(doc, op.pid);
      const p = doc.positions[i];
      if ((op.existingCornice !== undefined || op.addEur !== undefined) && p.smart?.input) {
        const sized = smartPositionWithSize(p);
        sized.input.montage = { ...(sized.input.montage ?? {}), ...(op.existingCornice !== undefined ? { existingCornice: op.existingCornice } : {}), ...(op.addEur !== undefined ? { addEur: op.addEur } : {}) };
        await refill(doc, i, sized.input, sized.before, env);
      }
      const q = doc.positions[i];
      if (op.priceEur === null) { q.montage.price = q.montage.sv ?? null; delete q.montage.qf; }
      else if (op.priceEur !== undefined) { q.montage.price = cents(op.priceEur); delete q.montage.qf; delete q.montage.fx; }
      return;
    }
    case "setDelivery": {
      const d = doc.delivery;
      if (op.mode) d.mode = op.mode;
      if (op.place !== undefined) {
        const zone = zoneForPlace(op.place, env.rules);
        Object.assign(d, { mode: "company", zone: zone ?? "manual", price: null, place: op.place });
        delete d.why; delete d.fx; delete d.qf;
      }
      if (op.zone !== undefined && env.rules.delivery.some((z) => z.key === op.zone)) { d.zone = op.zone; d.mode = "company"; d.price = null; delete d.fx; delete d.qf; }
      if (op.priceEur !== undefined) { d.price = op.priceEur === null ? null : cents(op.priceEur); delete d.qf; delete d.fx; if (op.priceEur !== null) d.mode = "company"; }
      return;
    }
    case "setDiscount": doc.discount = op.percent; return;
    case "setClient": for (const k of ["name", "phone", "address"] as const) if (op[k] !== undefined) doc.client[k] = op[k]!; return;
    case "setNotes": doc.notes = (op.append ? [doc.notes, op.text].filter(Boolean).join("\n") : op.text).slice(0, 4000); return;
  }
}

/** The ops on a copy of the document (the stored one is never touched). OpError when an op no longer fits. */
export async function applyOps(doc: EstimateDoc, ops: StoredOp[], env: ApplyEnv): Promise<EstimateDoc> {
  const d = structuredClone(doc);
  for (const op of ops) await applyOne(d, op, env);
  const ok = EstimateDoc.safeParse(d);
  if (!ok.success) throw new OpError(ok.error.issues[0]?.path.join(".") ?? "doc");
  return ok.data;
}

// ------------------------------------------------------------------ what the model sees

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const e2 = (c: number | null | undefined) => (c === null || c === undefined ? null : Math.round(c) / 100);

/** One smart item without the supplier internals, money in euros. */
function itemView(it: SmartItem, i: number): Record<string, unknown> {
  const o: Record<string, unknown> = { item: i + 1 };
  for (const [k, v] of Object.entries(it)) {
    if (k === "supplier") { const s = it.type === "blind" ? it.supplier : undefined; if (s) o.supplier = `${s.title || s.product} ${s.choiceText}`.trim(); continue; }
    if (k === "match" || k === "openings" || k === "guessed") continue;
    if (/^(price|workPrice|tapePrice|mechanismPrice)$/.test(k) && typeof v === "number") { o[`${k}Eur`] = e2(v); continue; }
    if (k === "tape" && v && typeof v === "object") { const tp = v as Record<string, unknown>; o.romanTape = { ...tp, ...(typeof tp.price === "number" ? { price: undefined, priceEur: e2(tp.price) } : {}), ...(typeof tp.workPrice === "number" ? { workPrice: undefined, workPriceEur: e2(tp.workPrice) } : {}) }; continue; }
    o[k] = v;
  }
  return o;
}

/**
 * The estimate as the assistant model reads it: every position with its number, size, items (what the person said, editable by
 * setItem) and lines (what the calculator made of it: quantity with its formula and coefficients, price, sum), the montage, delivery,
 * discount, client and totals. Never purchase prices.
 */
export function compactDoc(doc: EstimateDoc, r: EstimateResult): Record<string, unknown> {
  return {
    client: doc.client,
    montage: doc.montageMode,
    delivery: { mode: doc.delivery.mode, zone: doc.delivery.zone, place: doc.delivery.place, priceEur: e2(r.delivery), typed: doc.delivery.price !== null },
    discountPercent: doc.discount,
    notes: doc.notes,
    totalEur: e2(r.totalWithDiscount),
    positions: doc.positions.map((p, i) => {
      const pr = r.positions[i];
      const lines: Record<string, unknown>[] = [];
      p.blocks.forEach((b, bi) => {
        const br = pr?.blocks[bi];
        for (const lr of br?.lines ?? []) {
          const l = b.lines[lr.key];
          lines.push({
            line: `b${bi + 1}.${lr.key}`, block: b.kind, name: l.name || undefined, qty: r3(lr.qty), priceEur: e2(lr.price), ...(lr.discount ? { discount: lr.discount } : {}),
            sumEur: e2(lr.total), ...(l.fx ? { formula: l.fx.t, coef: l.fx.v } : {}), ...(lr.qtyManual || lr.priceManual ? { hand: true } : {}), ...(l.needs ? { needs: l.needs } : {}),
          });
        }
      });
      p.extras.forEach((e, ei) => {
        const er = pr?.extras[ei];
        lines.push({
          line: `e${ei + 1}`, name: e.name, variant: e.variant || undefined, qty: r3(er?.qty ?? e.qty ?? 0), unit: e.unit, priceEur: e2(e.price), ...(e.discount ? { discount: e.discount } : {}),
          sumEur: e2(er?.total ?? 0), ...(e.fx ? { formula: e.fx.t, coef: e.fx.v } : {}), ...(e.rail ? { rail: true } : {}), ...(e.sv ? {} : { hand: true }), ...(e.needs ? { needs: e.needs } : {}),
        });
      });
      let items: Record<string, unknown>[] = [];
      try { items = itemsOf(p).map(itemView); } catch { items = []; }
      return {
        pos: i + 1, room: p.room, product: p.productType, windows: p.windows, width: p.width, height: p.height, cornice: p.cornice,
        smart: !!p.smart, items, lines,
        montageEur: e2(pr?.montage ?? 0), ...(p.montage.price !== null && p.montage.sv !== p.montage.price ? { montageTyped: true } : {}),
        sumEur: e2(pr?.total ?? 0), ...(p.note ? { note: p.note } : {}),
        ...(p.smart?.assumptions.length ? { questions: p.smart.assumptions.map((a) => a.text) } : {}),
      };
    }),
  };
}

// ------------------------------------------------------------------ «было → стало»

const fmtN = (n: number | null | undefined) => (n === null || n === undefined ? "—" : String(r3(n)).replace(".", ","));
const eur = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} €`;
const KIND: Record<BlockKind, () => string> = {
  tulle: () => t("estimates.assistant.k.tulle"), curtain: () => t("estimates.assistant.k.curtain"), blackout: () => t("estimates.assistant.k.blackout"),
  roman: () => t("estimates.assistant.k.roman"), other: () => t("estimates.assistant.k.other"),
};
const KEY: Record<LineKey, () => string> = {
  fabric: () => t("estimates.assistant.l.fabric"), work: () => t("estimates.assistant.l.work"), tape: () => t("estimates.assistant.l.tape"), hooks: () => t("estimates.assistant.l.hooks"),
};
const F = {
  room: () => t("estimates.assistant.f.room"), windows: () => t("estimates.assistant.f.windows"), width: () => t("estimates.assistant.f.width"),
  height: () => t("estimates.assistant.f.height"), cornice: () => t("estimates.assistant.f.cornice"), position: () => t("estimates.assistant.f.position"),
  montage: () => t("estimates.assistant.f.montage"), sum: () => t("estimates.assistant.f.sum"), delivery: () => t("estimates.assistant.f.delivery"),
  discount: () => t("estimates.assistant.f.discount"), notes: () => t("estimates.assistant.f.notes"), name: () => t("estimates.assistant.f.clientName"),
  phone: () => t("estimates.assistant.f.clientPhone"), address: () => t("estimates.assistant.f.clientAddress"), product: () => t("estimates.assistant.f.product"),
  note: () => t("estimates.assistant.f.note"),
};

export function posLabel(p: PositionInput, n: number): string {
  const w = t("estimates.assistant.w.pos", { n });
  return p.room.trim() ? `${w} · ${p.room.trim()}` : w;
}
const posText = (p: PositionInput) => [p.room.trim(), p.productType.trim(), p.width && p.height ? `${fmtN(p.width)} × ${fmtN(p.height)}` : ""].filter(Boolean).join(" · ") || "—";

type LineView = { field: string; value: string };

function lineViews(p: PositionInput, pr: EstimateResult["positions"][number] | undefined): Map<string, LineView> {
  const out = new Map<string, LineView>();
  const seen: Record<string, number> = {};
  p.blocks.forEach((b, bi) => {
    seen[b.kind] = (seen[b.kind] ?? 0) + 1;
    const nth = seen[b.kind];
    const kind = KIND[b.kind]() + (nth > 1 ? ` ${nth}` : "");
    for (const lr of pr?.blocks[bi]?.lines ?? []) {
      const l = b.lines[lr.key];
      if (!lr.total && !lr.qty && !l.name.trim()) continue;
      const name = lr.key === "fabric" || lr.key === "tape" ? l.name.trim() : "";
      const value = `${name ? `${name} · ` : ""}${fmtN(lr.qty)} × ${eur(lr.price)}${lr.discount ? ` −${fmtN(lr.discount)} %` : ""} = ${eur(lr.total)}`;
      out.set(`b:${b.kind}:${nth}:${lr.key}`, { field: `${kind} · ${KEY[lr.key]()}`, value });
    }
  });
  return out;
}

function extraViews(p: PositionInput, pr: EstimateResult["positions"][number] | undefined): { id: string; key: string; field: string; value: string }[] {
  const seen: Record<string, number> = {};
  return p.extras.map((e, ei) => {
    const er = pr?.extras[ei];
    const base = `${e.sv?.name ?? e.name}|${e.sv?.variant ?? e.variant}`;
    seen[base] = (seen[base] ?? 0) + 1;
    const field = [e.name.trim(), e.variant.trim()].filter(Boolean).join(" ") || "—";
    const value = `${fmtN(er?.qty ?? e.qty ?? 0)} ${e.unit} × ${eur(e.price)}${e.discount ? ` −${fmtN(e.discount)} %` : ""} = ${eur(er?.total ?? 0)}`;
    return { id: e.id, key: `${base}#${seen[base]}`, field, value };
  });
}

function deliveryText(doc: EstimateDoc, r: EstimateResult): string {
  if (doc.delivery.mode === "client") return t("estimates.assistant.v.pickup");
  const where = doc.delivery.place.trim() || doc.delivery.zone;
  return `${where} · ${eur(r.delivery)}`;
}

/**
 * What changes, as the person reads it: document fields, then per window the size, the lines (blocks matched by kind and order,
 * extras by id, then by the suggested name), the montage and the window's sum. Untouched empty positions are not shown.
 */
export function diffDocs(a: EstimateDoc, b: EstimateDoc, ra: EstimateResult, rb: EstimateResult, max = 80): AssistantChange[] {
  const out: AssistantChange[] = [];
  const push = (where: string, field: string, before: string | null, after: string | null) => { if (before !== after) out.push({ where, field, before, after }); };
  const doc = t("estimates.assistant.w.doc"), client = t("estimates.assistant.w.client");
  for (const k of ["name", "phone", "address"] as const) if (a.client[k] !== b.client[k]) push(client, F[k](), a.client[k] || null, b.client[k] || null);
  const mm = (m: EstimateDoc["montageMode"]) => (m === "with" ? t("estimates.assistant.v.montageWith") : t("estimates.assistant.v.montageWithout"));
  if (a.montageMode !== b.montageMode) push(doc, F.montage(), mm(a.montageMode), mm(b.montageMode));
  push(doc, F.delivery(), deliveryText(a, ra), deliveryText(b, rb));
  if (a.discount !== b.discount) push(doc, F.discount(), `${fmtN(a.discount)} %`, `${fmtN(b.discount)} %`);
  if (a.notes !== b.notes) push(doc, F.notes(), a.notes || null, b.notes || null);

  const beforeById = new Map(a.positions.map((p, i) => [p.id, i]));
  const afterIds = new Set(b.positions.map((p) => p.id));
  a.positions.forEach((p, i) => { if (!afterIds.has(p.id) && usedPosition(p)) push(posLabel(p, i + 1), F.position(), posText(p), null); });
  b.positions.forEach((p, j) => {
    const where = posLabel(p, j + 1);
    const i = beforeById.get(p.id);
    const pr = rb.positions[j];
    if (i === undefined) {
      push(where, F.position(), null, posText(p));
      for (const v of lineViews(p, pr).values()) push(where, v.field, null, v.value);
      for (const v of extraViews(p, pr)) push(where, v.field, null, v.value);
      if (b.montageMode === "with" && pr?.montage) push(where, F.montage(), null, eur(pr.montage));
      push(where, F.sum(), null, eur(pr?.total ?? 0));
      return;
    }
    const o = a.positions[i], or = ra.positions[i];
    if (o.room !== p.room) push(where, F.room(), o.room || null, p.room || null);
    if (o.windows !== p.windows) push(where, F.windows(), fmtN(o.windows), fmtN(p.windows));
    if (o.width !== p.width) push(where, F.width(), o.width === null ? null : fmtN(o.width), p.width === null ? null : fmtN(p.width));
    if (o.height !== p.height) push(where, F.height(), o.height === null ? null : fmtN(o.height), p.height === null ? null : fmtN(p.height));
    if (o.cornice !== p.cornice) push(where, F.cornice(), o.cornice === null ? null : fmtN(o.cornice), p.cornice === null ? null : fmtN(p.cornice));
    if (o.productType !== p.productType) push(where, F.product(), o.productType || null, p.productType || null);
    if (o.note !== p.note) push(where, F.note(), o.note || null, p.note || null);
    const la = lineViews(o, or), lb = lineViews(p, pr);
    for (const [k, v] of la) { const w = lb.get(k); push(where, v.field, v.value, w ? w.value : null); }
    for (const [k, v] of lb) if (!la.has(k)) push(where, v.field, null, v.value);
    const xa = extraViews(o, or), xb = extraViews(p, pr);
    const used = new Set<number>();
    for (const x of xa) {
      let j2 = xb.findIndex((y, n) => !used.has(n) && y.id === x.id);
      if (j2 < 0) j2 = xb.findIndex((y, n) => !used.has(n) && y.key === x.key);
      if (j2 < 0) { push(where, x.field, x.value, null); continue; }
      used.add(j2);
      const y = xb[j2];
      if (y.field !== x.field) push(where, `${x.field} → ${y.field}`, x.value, y.value);
      else push(where, x.field, x.value, y.value);
    }
    xb.forEach((y, n) => { if (!used.has(n)) push(where, y.field, null, y.value); });
    const ma = a.montageMode === "with" ? or?.montage ?? 0 : 0, mb = b.montageMode === "with" ? pr?.montage ?? 0 : 0;
    if (ma !== mb) push(where, F.montage(), eur(ma), eur(mb));
    if ((or?.total ?? 0) !== (pr?.total ?? 0)) push(where, F.sum(), eur(or?.total ?? 0), eur(pr?.total ?? 0));
  });
  return out.slice(0, max);
}

// ------------------------------------------------------------------ numbers the request never said

const NUMERIC_KEYS = new Set(["width", "height", "cornice", "length", "rollWidth", "hem", "ratio", "priceEur", "workPriceEur", "tapePriceEur", "mechanismPriceEur", "percent", "addEur"]);

/** Every size / price / percent / coefficient an op sets (counts — windows, panels, rows, items — are not checked). */
export function opNumbers(ops: ModelOp[]): { what: string; v: number }[] {
  const out: { what: string; v: number }[] = [];
  const walk = (o: unknown, path: string) => {
    if (!o || typeof o !== "object") return;
    for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
      if (typeof v === "number" && NUMERIC_KEYS.has(k)) out.push({ what: `${path}.${k}`, v });
      else if (k === "coef" && v && typeof v === "object") for (const [c, n] of Object.entries(v as Record<string, number>)) out.push({ what: `${path}.coef.${c}`, v: n });
      else if (k === "qty" && typeof v === "number" && (!Number.isInteger(v) || v > 10)) out.push({ what: `${path}.qty`, v });
      else if (v && typeof v === "object") walk(v, `${path}.${k}`);
    }
  };
  ops.forEach((op, i) => walk(op, `ops[${i}]`));
  return out;
}
