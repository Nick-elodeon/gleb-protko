/**
 * Pure part of «сметы учатся на правках» (src/lib/estimates/learn.ts): what of an estimate the learning compares (`shapeOf`), the
 * readable diff of two shapes (`diffShapes`), the worked example of a final estimate and the simple similarity used to pick the
 * examples for a new description (shared word stems + item kinds; no vectors). No DB, no model.
 */
import { LINE_KEYS, type EstimateDoc, type PositionInput } from "./types";

/** One position as the learning sees it: readable key → value («Ширина окна» → «2.4», «товар cornice 1» → «profile=KS, …»). */
export type PosShape = { id: string; label: string; flat: Record<string, string> };
export type LearnShape = { positions: PosShape[]; doc: Record<string, string> };

const LINE_LABEL: Record<(typeof LINE_KEYS)[number], string> = { fabric: "Audums", work: "Darbs", tape: "Lenta", hooks: "Furnitūra" };
/** Item fields that are lookups / links, not what the person said or chose. */
const SKIP_ITEM_KEYS = new Set(["type", "supplier", "match", "openings"]);
const num = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(Math.round(v * 1000) / 1000));
const eur = (c: number) => `${(c / 100).toFixed(2)} €`;

function flatValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "";
  if (typeof v === "number") return num(v);
  if (typeof v === "object") {
    if (Array.isArray(v)) return v.map(flatValue).filter(Boolean).join("/");
    return Object.entries(v as Record<string, unknown>).filter(([, x]) => flatValue(x) !== "").map(([k, x]) => `${k}:${flatValue(x)}`).sort().join(" ");
  }
  return String(v);
}

/** A smart item as «key=value, …» (sorted), without lookups. */
export function itemText(it: Record<string, unknown>): string {
  return Object.entries(it).filter(([k, v]) => !SKIP_ITEM_KEYS.has(k) && flatValue(v) !== "").map(([k, v]) => `${k}=${flatValue(v)}`).sort().join(", ");
}

function positionShape(p: PositionInput, i: number): PosShape {
  const f: Record<string, string> = {};
  const set = (k: string, v: string) => { if (v !== "") f[k] = v; };
  set("Комната", p.room.trim());
  set("Изделие", p.productType.trim());
  set("Окон", p.windows > 1 ? String(p.windows) : "");
  set("Ширина окна", num(p.width));
  set("Высота окна", num(p.height));
  set("Карниз", num(p.cornice));
  set("Монтаж", p.montage.kind + (p.montage.price !== null && p.montage.price !== p.montage.sv ? ` ${eur(p.montage.price)} (вручную)` : ""));
  const items = ((p.smart?.input as { items?: Record<string, unknown>[] } | undefined)?.items ?? []);
  const seen: Record<string, number> = {};
  for (const it of items) {
    const type = String(it.type ?? "item");
    seen[type] = (seen[type] ?? 0) + 1;
    set(`товар ${type} ${seen[type]}`, itemText(it) || type);
  }
  p.blocks.forEach((b, bi) => {
    set(`полотно ${bi + 1}`, `${b.kind}${b.fold !== null ? ` 1:${num(b.fold)}` : ""}`);
    for (const k of LINE_KEYS) {
      const l = b.lines[k];
      if (!l.name.trim() && l.qty === null && l.price === null) continue;
      // what the smart fill wrote stays one word; a value typed by hand is spelled out (the learning needs it)
      const hand = l.sv && (l.name !== l.sv.name || (l.qty !== null && Math.abs(l.qty - l.sv.qty) > 0.001) || (l.price !== null && l.price !== l.sv.price) || (l.discount !== null && l.discount !== l.sv.discount));
      const byHand = !l.sv || hand || !!l.qf;
      set(`строка ${bi + 1} ${LINE_LABEL[k]}`, byHand ? `${l.name}${l.qty !== null ? ` · ${num(l.qty)}` : ""}${l.qf ? ` (=${l.qf})` : ""}${l.price !== null ? ` · ${eur(l.price)}` : ""} (вручную)` : l.name);
    }
  });
  const extraSeen: Record<string, number> = {};
  for (const e of p.extras) {
    const name = (e.sv?.name ?? e.name).trim() || "—";
    extraSeen[name] = (extraSeen[name] ?? 0) + 1;
    const key = `доп ${name}${extraSeen[name] > 1 ? ` ${extraSeen[name]}` : ""}`;
    const hand = !e.sv || e.name !== e.sv.name || e.variant !== e.sv.variant || (e.qty !== null && Math.abs(e.qty - e.sv.qty) > 0.001) || e.price !== e.sv.price || e.discount !== e.sv.discount || !!e.qf;
    set(key, hand
      ? `${e.name}${e.variant ? ` (${e.variant})` : ""}${e.qty !== null ? ` · ${num(e.qty)} ${e.unit}` : ""}${e.qf ? ` (=${e.qf})` : ""} · ${eur(e.price)}${e.discount ? ` −${e.discount}%` : ""} (${e.sv ? "вручную" : "добавлено вручную"})`
      : `${e.name}${e.variant ? ` (${e.variant})` : ""}`);
  }
  return { id: p.id, label: p.room.trim() || p.productType.trim() || `#${i + 1}`, flat: f };
}

/** What the learning compares: positions (sizes, what was understood, rows typed by hand) and the order's choices. */
export function shapeOf(doc: EstimateDoc): LearnShape {
  const d: Record<string, string> = {};
  d["Монтаж"] = doc.montageMode === "with" ? "с монтажом" : "без монтажа";
  d["Доставка"] = doc.delivery.mode === "client" ? "клиент сам" : [doc.delivery.zone, doc.delivery.place, doc.delivery.price !== null ? eur(doc.delivery.price) : ""].filter(Boolean).join(" · ");
  if (doc.discount) d["Скидка"] = `${doc.discount}%`;
  if (doc.notes.trim()) d["Примечания"] = doc.notes.trim().slice(0, 300);
  return { positions: doc.positions.map(positionShape), doc: d };
}

const isShape = (x: unknown): x is LearnShape => !!x && typeof x === "object" && Array.isArray((x as LearnShape).positions);
export const asShape = (x: unknown): LearnShape => (isShape(x) ? x : { positions: [], doc: {} });

/**
 * Readable diff «было → стало» (RU, one change per line, ≤ `max` lines). Positions are matched by id, then by order; a position only in
 * one shape is «добавлена» / «удалена» with its contents.
 */
export function diffShapes(a: LearnShape, b: LearnShape, max = 40): string[] {
  const out: string[] = [];
  const kv = (rec: Record<string, string>, prefix: string, other: Record<string, string>) => {
    for (const k of new Set([...Object.keys(rec), ...Object.keys(other)])) {
      const x = rec[k], y = other[k];
      if (x === y) continue;
      if (x === undefined) out.push(`${prefix}${k}: добавлено «${y}»`);
      else if (y === undefined) out.push(`${prefix}${k}: убрано «${x}»`);
      else out.push(`${prefix}${k}: «${x}» → «${y}»`);
    }
  };
  kv(a.doc, "", b.doc);
  const used = new Set<number>();
  const pairs: [PosShape | null, PosShape | null][] = [];
  a.positions.forEach((p, i) => {
    let j = b.positions.findIndex((q, k) => !used.has(k) && q.id === p.id);
    if (j < 0 && i < b.positions.length && !used.has(i) && !a.positions.some((x) => x.id === b.positions[i].id)) j = i;
    if (j >= 0) { used.add(j); pairs.push([p, b.positions[j]]); } else pairs.push([p, null]);
  });
  b.positions.forEach((q, k) => { if (!used.has(k)) pairs.push([null, q]); });
  for (const [p, q] of pairs) {
    if (p && q) kv(p.flat, `${q.label} · `, q.flat);
    else if (p) out.push(`Удалена позиция «${p.label}»: ${Object.entries(p.flat).map(([k, v]) => `${k}=${v}`).join("; ").slice(0, 300)}`);
    else if (q) out.push(`Добавлена позиция «${q.label}»: ${Object.entries(q.flat).map(([k, v]) => `${k}=${v}`).join("; ").slice(0, 300)}`);
  }
  return out.slice(0, max).map((s) => s.slice(0, 400));
}

/** Shape as short lines for the model (one line per position). */
export function shapeLines(s: LearnShape): string[] {
  return [
    ...s.positions.map((p) => `${p.label}: ${Object.entries(p.flat).map(([k, v]) => `${k}=${v}`).join("; ")}`.slice(0, 700)),
    ...(Object.keys(s.doc).length ? [`Заказ: ${Object.entries(s.doc).map(([k, v]) => `${k}=${v}`).join("; ")}`.slice(0, 400)] : []),
  ];
}

// ------------------------------------------------------------------ worked examples and similarity

const STOP = new Set(["окно", "окна", "окон", "метр", "евро", "цена", "ширин", "высот", "котор", "будет", "нужно", "также", "чтобы", "этого", "через", "после", "всего"]);
/** Word stems (first 5 letters of words of 3+ letters), lower case. */
export function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/\p{L}{3,}/gu) ?? []) { const s = w.slice(0, 5); if (!STOP.has(s)) out.add(s); }
  return out;
}

const KIND_WORDS: [RegExp, string][] = [
  [/тюль|вуал|yildiz|goksu|peri|tills|tull/iu, "tulle"], [/плотн|блэкаут|blackout|затемн|blek|портьер|бархат|штор|aizkar/iu, "curtain"],
  [/римск|romieš/iu, "roman"], [/жалюзи|плиссе|рулон|рольштор|день-ночь|зебр|кассет|žalūzij|plisē|rullo/iu, "blind"],
  [/карниз|шин|sliede|karnīz|профил/iu, "cornice"], [/лент/iu, "tape"],
];
/** Item kinds a description names (by words). */
export const kindsOfText = (text: string): string[] => KIND_WORDS.filter(([re]) => re.test(text)).map(([, k]) => k);

const jaccard = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return n / (a.size + b.size - n);
};
/** Similarity of two descriptions: shared word stems + shared item kinds (half weight). */
export function similarity(a: string, b: string, kindsB?: string[]): number {
  return jaccard(stems(a), stems(b)) + 0.5 * jaccard(new Set(kindsOfText(a)), new Set(kindsB ?? kindsOfText(b)));
}

/** Two rules say the same (word stems overlap ≥ 0.6, or one contains the other). */
export function sameRule(a: string, b: string): boolean {
  const x = a.trim().toLowerCase(), y = b.trim().toLowerCase();
  if (x === y || (x.length > 20 && y.includes(x)) || (y.length > 20 && x.includes(y))) return true;
  return jaccard(stems(x), stems(y)) >= 0.6;
}

/**
 * The description as a worked example for the model: the client's phone, e-mail, name and address (as written on the estimate) are
 * taken out — only what was ordered stays.
 */
export function scrubText(text: string, client: { name?: string; phone?: string; address?: string } = {}): string {
  let s = text;
  for (const v of [client.name, client.phone, client.address]) if (v && v.trim().length >= 3) s = s.split(v.trim()).join("…");
  return s
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "…")
    .replace(/(?:\+?\d[\d\s-]{6,}\d)/g, (m) => (m.replace(/\D/g, "").length >= 7 ? "…" : m))
    .slice(0, 1200);
}

/** The final estimate as the example's «result»: per position what it was made of (and what was typed by hand), no client. */
export function exampleResult(s: LearnShape): string {
  return shapeLines(s).join("\n").slice(0, 1500);
}
