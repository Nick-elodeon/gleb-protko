/** Builders of an empty estimate (the sheet «Tāme» as it is before filling) and of its parts. Pure: browser and server. */
import { DEFAULT_RULES } from "./rules";
import { EstimateDoc, type BlockInput, type BlockKind, type EstimateRules, type ExtraInput, type LineInput, type PositionInput } from "./types";

/** How a deleted suggested «Papildus» row is remembered (`smart.removed`): by its kind (brackets, runners, rails…), a free row by its suggested name. */
export const extraKey = (sv: { name: string; variant: string; k?: string }) => (sv.k && sv.k !== "extra" ? `k:${sv.k}` : `n:${sv.name}|${sv.variant}`);

export const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const line = (o: Partial<LineInput> = {}): LineInput => ({ name: "", qty: null, price: null, discount: null, cost: null, snap: null, why: null, needs: null, sv: null, fx: null, qf: null, ...o });

/** A curtain block (Audums / Darbs / Lenta / Furnitūra). Tape name follows the fold («1:2», «1:1.5»). */
export function newBlock(kind: BlockKind = "curtain", o: { fabric?: string; fold?: number | null; tape?: string } = {}, rules: EstimateRules = DEFAULT_RULES): BlockInput {
  const k = rules.kinds[kind];
  const fold = o.fold ?? null;
  const tapeName = !k.tape ? "" : o.tape ?? `1:${String(fold ?? k.fold).replace(/\.0+$/, "")}`;
  return {
    id: rid(), kind, fold,
    lines: {
      fabric: line({ name: o.fabric ?? "" }),
      work: line(),
      tape: line({ name: tapeName }),
      hooks: line(),
    },
  };
}

export function newExtra(o: Partial<ExtraInput> = {}): ExtraInput {
  return { id: rid(), name: "", variant: "", qty: null, unit: "gab.", price: 0, discount: 0, auto: null, rail: false, cost: null, why: null, needs: null, sv: null, fx: null, qf: null, ...o };
}

export function newPosition(o: Partial<PositionInput> = {}): PositionInput {
  return {
    id: rid(), room: "", productType: "Aizkari", windows: 1, width: null, height: null, cornice: null,
    blocks: [newBlock("tulle"), newBlock("blackout")], extras: [], montage: { kind: "curtain", price: null }, note: "", smart: null, ...o,
  };
}

/** The empty sheet: one position with two curtain blocks (as rows 25–51 of «Tāme»), prepayment rows, LV. */
export function newDoc(o: { number?: string; date?: string; client?: EstimateDoc["client"]; language?: EstimateDoc["language"] } = {}, rules: EstimateRules = DEFAULT_RULES): EstimateDoc {
  return EstimateDoc.parse({
    number: o.number ?? "", date: o.date ?? "", client: o.client ?? { name: "", address: "", phone: "" },
    positions: [newPosition()],
    payments: rules.paymentLabels.map((label) => ({ label, date: "", amount: null })),
    language: o.language ?? "lv",
  });
}

/** Deep copy with fresh ids (duplicate estimate / position). */
export function cloneDoc(doc: EstimateDoc): EstimateDoc {
  const d = structuredClone(doc);
  for (const p of d.positions) { p.id = rid(); for (const b of p.blocks) b.id = rid(); for (const e of p.extras) e.id = rid(); }
  return d;
}
export function clonePosition(p: PositionInput): PositionInput {
  const c = structuredClone(p);
  c.id = rid();
  for (const b of c.blocks) b.id = rid();
  for (const e of c.extras) e.id = rid();
  return c;
}
