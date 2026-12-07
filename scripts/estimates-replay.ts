/**
 * Replay of the smart estimate model against the real sheets of Tame.xlsx.
 *
 *   python3 -I scripts/estimates-replay-extract.py [dump_dir] /tmp/estimates-replay-fixture.json
 *   npx tsx scripts/estimates-replay.ts [/tmp/estimates-replay-fixture.json] [--json out.json] [--list rule]
 *
 * For every group of windows («Detalizēti parametri») the sheet is turned into what a person would SAY: window sizes, fabric name,
 * tape ratio, one panel or a pair, lining, cornice profile and rows, bracket count, blinds with their prices, extras as typed.
 * Everything else (metres of fabric, sewing, tape, hooks, rails, roman fabric / sewing area / mechanism price, montage, delivery)
 * is computed by `suggestLines` and compared with the sheet:
 *   run Q — unit prices taken from the sheet (measures the quantity rules and the sums);
 *   run P — no prices given (measures the default prices / catalog).
 * Match levels: quantities exact (±0.005) and ±0.1 m; money exact cent and ±1 €. Mismatches are tagged by cause.
 */
import fs from "node:fs";
import { suggestLines, romanMechanism, zoneOf, fold, rq, familyOf, type SmartItem, type SmartPosition, type SmartLine, type CurtainItem, type CorniceItem } from "../src/lib/estimates/smart";
import seed from "../src/lib/estimates/seed-catalog.json";
import type { CatalogItem } from "../src/lib/estimates/types";

type Row = { row: number; label: string; veids: string; qty: number | null; qtyRaw: string; qf: string; price: number | null; pf: string; disc: number | null; sum: number | null };
type Table = { row: number; kind: "fabric" | "extra"; rows: Row[]; sum: number | null };
type Group = { row: number; total: number | null; totalf: string; windows: number | null; mult: boolean; room: string; dims: Record<string, { k: "W" | "H"; v: number | null }>; tables: Table[]; montage: { v: number | null; f: string } | null };
type Sheet = { si: number; name: string; date: string | null; K12: number | null; K12f: string; D17: string; D7: string; groups: Group[] };

const args = process.argv.slice(2);
const fixture = args.find((a) => !a.startsWith("--") && a.endsWith(".json") && !args[args.indexOf(a) - 1]?.startsWith("--json")) ?? "/tmp/estimates-replay-fixture.json";
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;
const listRule = args.includes("--list") ? args[args.indexOf("--list") + 1] : null;
const sheets: Sheet[] = JSON.parse(fs.readFileSync(fixture, "utf8"));
const catalog: CatalogItem[] = (seed as { items: Omit<CatalogItem, "id">[] }).items.map((x, i) => ({ id: String(i), ...x }) as CatalogItem);

/** Sheets with money errors in the sheet itself (A-formulas §4.2): excluded from the whole-sheet total stats. */
const BAD_SHEETS = new Set([2, 162, 177, 282, 284, 111, 29, 53, 81, 82, 227, 234, 238, 267, 23, 24, 299]);

// ------------------------------------------------------------------ stats

type Stat = { n: number; exact: number; near: number; causes: Record<string, number>; list: string[] };
const stats: Record<string, Stat> = {};
const st = (k: string) => (stats[k] ??= { n: 0, exact: 0, near: 0, causes: {}, list: [] });
function check(rule: string, mine: number, sheet: number, nearTol: number, ref: string, cause?: () => string) {
  const s = st(rule);
  s.n++;
  const d = Math.abs(mine - sheet);
  const exactTol = nearTol >= 1 ? 0.005 : 0.0051;
  if (d <= exactTol) { s.exact++; s.near++; return true; }
  if (d <= nearTol + 1e-9) s.near++;
  const c = cause ? cause() : "other";
  s.causes[c] = (s.causes[c] ?? 0) + 1;
  if (s.list.length < 4000) s.list.push(`${ref}: mine ${rq(mine)} sheet ${rq(sheet)} [${c}]`);
  return false;
}

// ------------------------------------------------------------------ sheet → input

const refs = (f: string) => [...(f ?? "").matchAll(/\$?([A-Z]{1,2})\$?(\d+)/g)].map((m) => `${m[1]}${m[2]}`);
const ratioOf = (s: string) => { const m = /1\s*[:;]\s*(\d+(?:[.,]\d+)?)/.exec(s); return m ? Number(m[1].replace(",", ".")) : undefined; };

function openingsOf(g: Group): { list: { width: number; height: number }[]; index: Record<string, number> } {
  // W cells paired with the next H cell (Loga platums / Loga augstums), in row order.
  const cells = Object.entries(g.dims).map(([ref, d]) => ({ ref, row: Number(ref.slice(1)), ...d })).sort((a, b) => a.row - b.row);
  const list: { width: number; height: number }[] = [];
  const index: Record<string, number> = {};
  for (let i = 0; i < cells.length; i++) {
    const c = cells[i];
    if (c.k !== "W" || !c.v) continue;
    const h = cells[i + 1]?.k === "H" ? cells[i + 1] : null;
    index[c.ref] = list.length;
    if (h) index[h.ref] = list.length;
    list.push({ width: c.v, height: h?.v ?? 0 });
  }
  return { list, index };
}

type Unit = { a: Row; rows: Row[] };
function unitsOf(t: Table): Unit[] {
  const out: Unit[] = [];
  for (const r of t.rows) {
    if (r.label === "Audums" || (r.label === "Odere" && !out.length)) out.push({ a: r, rows: [] });
    else if (out.length) out[out.length - 1].rows.push(r);
  }
  return out.filter((u) => u.a.qty && u.a.qty > 0);
}
const isRomanUnit = (u: Unit) => u.rows.some((r) => r.label === "Darbs" && (/rom/i.test(r.veids) || /D\d+\*\$?D\d+/.test(r.qf) || (r.price ?? 0) >= 20));
const RAIL = /^(sliede|sliedes|šina|sina|stanga|el\.?stanga)/i;
const BRACKET = /^kron|^krošt|^sienas kron|^balst/i;
const BLIND = /žal|zal|plis|rullo|kase|d\/n|zebra|vertik/i;
const MECH = /paceļ|pacelm|paceļm|rom\.ž\.meh/i;
const blindType = (s: string): import("../src/lib/estimates/smart").BlindType => {
  const f = fold(s);
  return /koka|bamb/.test(f) ? "koka" : /plis/.test(f) ? "plise" : /kase/.test(f) ? "kasete" : /rullo/.test(f) ? "rullo" : /al/.test(f) && /al[.\s]|alum/.test(f) ? "alu" : /d\/n|zebra/.test(f) ? "zebra" : /vertik/.test(f) ? "vert" : "other";
};

type Built = { pos: SmartPosition; map: { item: number; unit?: Unit; rows?: Row[]; kind: string }[]; mechRows: Row[]; passthrough: number };

function build(g: Group, withPrices: boolean, givenFabric = false): Built {
  const { list, index } = openingsOf(g);
  const items: SmartItem[] = [];
  const map: Built["map"] = [];
  const mechRows: Row[] = [];
  let passthrough = 0;
  // openings a line covers: W refs of its first formula that has any, in order and WITH repeats («(D38+D44+D44)*2» = 3 windows);
  // otherwise any size ref (a height-cut formula only names the height).
  const opsFrom = (rows: Row[]) => {
    for (const r of rows) { const ws = refs(r.qf).filter((x) => x in index && g.dims[x]?.k === "W").map((x) => index[x]); if (ws.length) return ws; }
    const s2 = new Set<number>(); for (const r of rows) for (const x of refs(r.qf)) if (x in index) s2.add(index[x]); return [...s2];
  };
  for (const t of g.tables.filter((x) => x.kind === "fabric")) {
    for (const u of unitsOf(t)) {
      const darbs = u.rows.find((r) => r.label === "Darbs");
      const lenta = u.rows.find((r) => r.label === "Lenta");
      const odere = u.rows.find((r) => r.label === "Odere");
      if (isRomanUnit(u)) {
        let ops = opsFrom([u.a, ...(darbs ? [darbs] : [])]);
        if (!ops.length && list.length) ops = [0];
        items.push({ type: "roman", fabric: u.a.veids, openings: ops, lining: odere ? odere.veids || true : undefined, mechanism: false, sewingRate: darbs?.price ? Math.round(darbs.price * 100) : 3000,
          ...(withPrices ? { price: Math.round((u.a.price ?? 0) * 100), discountPct: (u.a.disc ?? 0) * 100 } : {}) });
        map.push({ item: items.length - 1, unit: u, kind: "roman" });
        continue;
      }
      let ops = opsFrom([u.a, ...u.rows]);
      const noRef = !ops.length;
      if (noRef && list.length) ops = [0];
      const kForm = /\*\s*([\d.]+)\s*\+/.exec(u.a.qf.replace(/\$/g, ""))?.[1];
      const ratio = ratioOf(lenta?.veids ?? "") ?? (kForm ? Number(kForm) : undefined);
      const dm = /\(\s*\$?D\$?\d+\s*\*\s*([\d.]+)\s*\)/.exec(darbs?.qf ?? "");
      const m = dm ? Number(dm[1]) : NaN;
      const nw = Math.max(1, ops.length);
      const heightCut = /^=\(\s*\$?D\$?\d+\s*\+\s*[\d.]+\s*\)\s*\*/.test(u.a.qf.replace(/\s/g, ""));
      const panels: 1 | 2 = Number.isFinite(m) ? (heightCut ? 2 : m / (2 * nw) <= 1 ? 1 : 2) : 2;
      const workFromFabric = !!darbs && new RegExp(`H${u.a.row}\\s*\\*`).test(darbs.qf.replace(/\$/g, ""));
      // what the person says: «тюль» or «плотные/портьеры» — read from the sheet's sewing passes (2 = tulle, 3+ = dense)
      const passes = Number(/\(\s*\$?H\$?\d+\s*\*\s*([\d.]+)\s*\)/.exec(darbs?.qf ?? "")?.[1] ?? NaN);
      const famRole = familyOf(u.a.veids)?.role;
      const role = passes === 2 ? "tulle" : passes >= 3 ? (famRole && famRole !== "tulle" ? famRole : "curtain") : undefined;
      const it: CurtainItem = { type: "curtain", role, fabric: u.a.veids, openings: ops, ratio, panels, lining: odere ? odere.veids || true : undefined, workFrom: workFromFabric ? "fabric" : "tape" };
      if (givenFabric) it.fabricQty = u.a.qty!;
      if (withPrices) Object.assign(it, { price: Math.round((u.a.price ?? 0) * 100), discountPct: (u.a.disc ?? 0) * 100, workPrice: Math.round((darbs?.price ?? 0) * 100), tapePrice: Math.round((lenta?.price ?? 0) * 100), tape: lenta?.veids || undefined });
      items.push(it);
      map.push({ item: items.length - 1, unit: u, kind: noRef ? "curtain_noref" : "curtain" });
    }
  }
  const extraRows = g.tables.filter((x) => x.kind === "extra").flatMap((t) => t.rows).filter((r) => r.qty && r.qty > 0);
  let lastCornice: CorniceItem | null = null;
  for (const r of extraRows) {
    const lab = r.label;
    if (RAIL.test(lab) && /D\d+/.test(r.qf)) {
      const ops = opsFrom([r]);
      const two = /\*\s*2(?!\d)/.test(r.qf) || /\)\s*\*\s*2/.test(r.qf);
      const add = /[+-]\s*[\d.]+\s*$/.test(r.qf);
      const c: CorniceItem = { type: "cornice", profile: r.veids || "KS balts", openings: ops.length ? ops : [0], rows: two ? 2 : 1, brackets: false, ...(withPrices ? { price: Math.round((r.price ?? 0) * 100), discountPct: (r.disc ?? 0) * 100 } : {}) };
      if (add) c.length = rq((r.qty ?? 0) / (two ? 2 : 1));
      items.push(c); lastCornice = c;
      map.push({ item: items.length - 1, rows: [r], kind: "cornice" });
    } else if (BRACKET.test(lab) && lastCornice && lastCornice.brackets === false) {
      lastCornice.brackets = { qty: r.qty ?? 0, veids: r.veids, price: Math.round((r.price ?? 0) * 100) };
      map.find((x) => items[x.item] === lastCornice)!.rows!.push(r);
    } else if (/^aukla|^slīdposm/i.test(lab) && lastCornice && !lastCornice.runners && Math.abs((r.qty ?? 0) - (map.find((x) => items[x.item] === lastCornice)!.rows![0].qty ?? 0)) < 0.011) {
      lastCornice.runners = true;
      map.find((x) => items[x.item] === lastCornice)!.rows!.push(r);
    } else if (MECH.test(lab)) {
      mechRows.push(r);
      items.push({ type: "extra", name: lab, veids: r.veids, qty: r.qty ?? 0, price: Math.round((r.price ?? 0) * 100), discountPct: (r.disc ?? 0) * 100 });
      passthrough++;
    } else if (BLIND.test(lab) && !/audums/i.test(lab)) {
      items.push({ type: "blind", blind: blindType(lab), veids: r.veids, qty: r.qty ?? 1, price: Math.round((r.price ?? 0) * 100), discountPct: (r.disc ?? 0) * 100 });
      map.push({ item: items.length - 1, rows: [r], kind: "blind" });
    } else {
      items.push({ type: "extra", name: lab, veids: r.veids, qty: r.qty ?? 0, price: Math.round((r.price ?? 0) * 100), discountPct: (r.disc ?? 0) * 100 });
      passthrough++;
    }
  }
  return { pos: { title: g.room, windows: g.windows ?? 1, multiply: g.mult, openings: list, items }, map, mechRows, passthrough };
}

// ------------------------------------------------------------------ causes

function fabricCause(u: Unit, mine: SmartLine | undefined): string {
  const f = u.a.qf.replace(/\s|\$/g, "");
  if (!f) return "sheet: число вписано руками";
  if (/^=\(D\d+\+[\d.]+\)\*[\d.]+$/.test(f)) return mine && /полотнами/.test(mine.why) ? "полотна: число полотен/припуск" : "раскрой: в листе полотнами, модель по ширине";
  if (mine && /полотнами/.test(mine.why)) return "раскрой: в листе по ширине, модель полотнами";
  if (Math.abs(u.a.qty! * 10 - Math.round(u.a.qty! * 10)) > 1e-6) return "лист не округлил до 0.1";
  const m = /\+([\d.]+)$/.exec(f);
  if (m && Number(m[1]) > 0.45) return "крупная ручная добавка (>0.45)";
  return "припуск/округление (+0.1 «с запасом»)";
}

// ------------------------------------------------------------------ run

const perSheet: { name: string; date: string | null; groups: number; groupsExact: number; groupsNear: number; total?: { mine: number; sheet: number } }[] = [];
const priceStats: Record<string, Stat> = {};
const pst = (k: string) => (priceStats[k] ??= { n: 0, exact: 0, near: 0, causes: {}, list: [] });

for (const s of sheets) {
  const rec = { name: s.name, date: s.date, groups: 0, groupsExact: 0, groupsNear: 0 } as (typeof perSheet)[number];
  let sheetMine = 0, sheetOk = true;
  for (const g of s.groups) {
    const b = build(g, true);
    if (!b.pos.items.length) continue;
    const r = suggestLines({ positions: [b.pos], montage: true }, catalog);
    const pr = r.positions[0];
    const ref = (row: number | string) => `${s.name}!${typeof row === "number" ? `H${row}` : row}`;
    for (const m of b.map) {
      const ls = pr.lines.filter((l) => l.item === m.item);
      if (m.kind.startsWith("curtain") && m.unit) {
        const u = m.unit;
        const byName = (n: string) => u.rows.find((x) => x.label === n);
        const fab = ls.find((l) => l.kind === "fabric");
        const tag = m.kind === "curtain_noref" ? "noref" : "";
        if (fab) {
          check("curtain.fabric" + (tag ? "_noref" : ""), fab.qty, u.a.qty!, 0.1, ref(u.a.row), () => fabricCause(u, fab));
          const it = b.pos.items[m.item] as CurtainItem;
          const role = it.role ?? familyOf(it.fabric)?.role ?? "curtain";
          const cut = /полотнами/.test(fab.why) ? "drops" : "width";
          const recent = (s.date ?? "") >= "2026-09-01" ? ".since_2026-09" : "";
          check(`fabric_by.${role === "tulle" ? "tulle" : role === "velvet" ? "velvet" : "dense"}.${cut}`, fab.qty, u.a.qty!, 0.1, ref(u.a.row), () => fabricCause(u, fab));
          if (recent) check(`fabric_by.all${recent}`, fab.qty, u.a.qty!, 0.1, ref(u.a.row), () => fabricCause(u, fab));
        }
        const w = byName("Darbs"), t = byName("Lenta"), h = byName("Furnitūra");
        const wl = ls.find((l) => l.kind === "work"), tl = ls.find((l) => l.kind === "tape"), hl = ls.find((l) => l.kind === "hooks");
        const fabOk = fab && Math.abs(fab.qty - u.a.qty!) < 0.0051;
        if (w?.qty && wl) check("curtain.work" + (tag ? "_noref" : ""), wl.qty, w.qty, 0.1, ref(w.row), () => {
          const f = w.qf.replace(/\s|\$/g, "");
          if (!f) return "sheet: число вписано руками";
          if (!fabOk) return "следствие: метры ткани";
          const mm = /^=\(D\d+\*([\d.]+)\)\+\(H(\d+)\*([\d.]+)\)$/.exec(f);
          if (!mm) return "другая форма формулы";
          if (Number(mm[2]) === u.a.row) return "лист берёт ткань, а не ленту (QA)";
          const p = Number(mm[3]);
          const myP = /× ?(\d)|\×(\d)/.exec(wl.why);
          return /лента [\d.]+×(\d+)/.exec(wl.why)?.[1] !== String(p) ? `проходы: лист ${p}` : "края/высота";
        });
        if (t?.qty && tl) check("curtain.tape" + (tag ? "_noref" : ""), tl.qty, t.qty, 0.1, ref(t.row), () => {
          const f = t.qf.replace(/\s|\$/g, "");
          if (!f) return "sheet: число вписано руками";
          if (/^=H\d+$/.test(f)) return "лист: лента = ткань (старые листы)";
          if (!fabOk) return "следствие: метры ткани";
          return "другая форма формулы";
        });
        if (h?.qty && hl) check("curtain.hooks" + (tag ? "_noref" : ""), hl.qty, h.qty, 0.5, ref(h.row), () => {
          const f = h.qf.replace(/\s|\$/g, "");
          if (!f) return "sheet: число вписано руками";
          if (/^=H\d+$/.test(f)) return "лист: копия крючков другого блока";
          return "другая ширина/множитель";
        });
        // line sums with the sheet's prices
        for (const [sheetRow, mine] of [[u.a, fab], [w, wl], [t, tl], [h, hl]] as const) {
          if (!sheetRow?.sum || !mine) continue;
          check("sum.curtain_line", mine.sum / 100, sheetRow.sum, 1, ref(sheetRow.row), () => "следствие: количество");
        }
      } else if (m.kind === "roman" && m.unit) {
        const u = m.unit;
        const fab = ls.find((l) => l.kind === "roman_fabric");
        if (fab) check("roman.fabric", fab.qty, u.a.qty!, 0.1, ref(u.a.row), () => (!u.a.qf ? "sheet: число вписано руками" : `припуск в листе ${/\+([\d.]+)/.exec(u.a.qf)?.[1] ?? "?"}`));
        const ws = u.rows.filter((x) => x.label === "Darbs" && x.qty);
        const wls = ls.filter((l) => l.kind === "roman_work");
        if (ws.length && wls.length) check("roman.work", rq(wls.reduce((a, l) => a + l.qty, 0)), rq(ws.reduce((a, x) => a + (x.qty ?? 0), 0)), 0.1, ref(ws[0].row), () => {
          if (/\*/.test(u.a.qf.replace(/D\d+\*D\d+/g, "")) && /\(D\d+\*\d/.test(ws.map((x) => x.qf).join(" "))) return "смешанная строка: римская + шторы одной тканью";
          if (ws.some((x) => !x.qf)) return "sheet: число вписано руками";
          if (ws.some((x) => /\*\s*[23]\s*$/.test(x.qf))) return "двойная/подкладка ×2";
          if (!wls.length || ws.length !== wls.length) return "другое число штор в строке";
          return "другие размеры";
        });
      } else if (m.kind === "cornice" && m.rows) {
        const rail = ls.find((l) => l.kind === "rail");
        const sr = m.rows[0];
        if (rail) check("cornice.rail", rail.qty, sr.qty!, 0.1, ref(sr.row), () => "другая длина");
        const run = ls.find((l) => l.kind === "runners");
        const sRun = m.rows.find((x) => /^aukla|^slīdposm/i.test(x.label));
        if (run && sRun) check("cornice.runners", run.qty, sRun.qty!, 0.1, ref(sRun.row));
      }
    }
    // roman mechanisms: price from the Tkalns matrix
    for (const mr of b.mechRows) {
      const mm = /(\d+[.,]?\d*)\s*[xX×]\s*(\d+[.,]?\d*)/.exec(mr.veids);
      if (!mm || !mr.price || (mr.disc ?? 0) > 0) continue;
      const mech = romanMechanism(Number(mm[1].replace(",", ".")), Number(mm[2].replace(",", ".")));
      if (!mech) { st("roman.mechanism_price").causes["вне матрицы"] = (st("roman.mechanism_price").causes["вне матрицы"] ?? 0) + 1; continue; }
      check("roman.mechanism_price", mech.price / 100, mr.price, 1, ref(mr.row), () => {
        const ratio = mr.price! / (mech.cell * 2.42);
        if (Math.abs(mr.price! - Math.ceil(mech.cell * 2.42 * 1.05)) < 0.01) return "период +5% (×2.541)";
        if (Number(mm[2].replace(",", ".")) > 2.5) return "высота > 2.5 м (ручная надбавка)";
        return ratio > 1 ? `выше формулы (+${Math.round((ratio - 1) * 100)}%)` : `ниже формулы (${Math.round((ratio - 1) * 100)}%)`;
      });
    }
    // montage
    const sheetMont = g.montage?.v ?? 0;
    const myMont = (pr.montage?.sum ?? 0) / 100;
    if (sheetMont || myMont) check("montage", myMont, sheetMont, 1, `${s.name}!montage@${g.row}`, () => {
      const f = (g.montage?.f ?? "").replace(/\s|\$/g, "");
      const d = rq(sheetMont - myMont);
      if (!f) return sheetMont ? "лист: число вписано руками" : "лист: монтаж не взят";
      if (/^=[\d.+*]+$/.test(f)) return "лист: число вписано формулой без ссылок";
      if (d > 0 && Math.abs(d / 25 - Math.round(d / 25)) < 1e-6 && /16/.test(f)) return "надбавка +25×n (жалюзи в группе со шторами)";
      if (d > 0 && /\+\d+$/.test(f)) return "фикс. надбавка (подъём/доступ/жалюзи)";
      if (/\*6/.test(f)) return "6 €/м на существующий карниз";
      if (/\*10/.test(f)) return "10 €/м шины (+6 €/м шторы)";
      if (/\*(25|30|35)/.test(f)) return "жалюзи: ставка/кол-во штук";
      return d > 0 ? "лист больше модели" : "лист меньше модели";
    });
    // group total (sheet prices)
    if (g.total !== null && g.total !== undefined) {
      rec.groups++;
      const ok = check("group.total", pr.total / 100, g.total, 1, `${s.name}!K${g.row + 1}`, () => "см. строки группы");
      if (ok) rec.groupsExact++;
      if (Math.abs(pr.total / 100 - g.total) <= 1) rec.groupsNear++;
      sheetMine += pr.total;
    } else sheetOk = false;

    // run Q2: fabric metres as in the sheet (the person typed them) → tape, sewing, hooks rules alone
    {
      const b2 = build(g, true, true);
      const r2 = suggestLines({ positions: [b2.pos] }, catalog).positions[0];
      if (g.total !== null && g.total !== undefined) check("group.total_given_fabric", r2.total / 100, g.total, 1, `${s.name}!K${g.row + 1}`, () => "см. строки группы");
      if (g.total !== null && g.total !== undefined) {
        // and with the sheet's own montage (a hand-typed / fixed add-on the person says)
        const b3 = build(g, true, true);
        b3.pos.montage = { price: Math.round((g.montage?.v ?? 0) * 100) };
        const r3 = suggestLines({ positions: [b3.pos] }, catalog).positions[0];
        check("group.total_given_fabric_montage", r3.total / 100, g.total, 1, `${s.name}!K${g.row + 1}`, () => {
          const bad = r3.lines.find((l) => l.kind === "tape" || l.kind === "work" || l.kind === "hooks");
          return bad ? "лента/пошив/крючки" : "прочее";
        });
      }
      for (const m of b2.map) {
        if (!m.unit || m.kind !== "curtain") continue;
        const ls = r2.lines.filter((l) => l.item === m.item);
        const u = m.unit;
        const w = u.rows.find((x) => x.label === "Darbs"), t = u.rows.find((x) => x.label === "Lenta");
        const wl = ls.find((l) => l.kind === "work"), tl = ls.find((l) => l.kind === "tape");
        const tOk = !t?.qty || !tl || Math.abs(tl.qty - t.qty) < 0.0051;
        if (t?.qty && tl) check("given_fabric.tape", tl.qty, t.qty, 0.1, `${s.name}!H${t.row}`, () => {
          const f = t.qf.replace(/\s|\$/g, "");
          if (!f) return "sheet: число вписано руками";
          if (/^=H\d+$/.test(f)) return "лист: лента = ткань (старые листы)";
          if (/^=\(?H\d+\+[\d.]+\)?$/.test(f)) return `лист: ткань + ${/\+([\d.]+)/.exec(f)?.[1]}`;
          return "другая форма формулы";
        });
        if (w?.qty && wl) check("given_fabric.work", wl.qty, w.qty, 0.1, `${s.name}!H${w.row}`, () => {
          const f = w.qf.replace(/\s|\$/g, "");
          if (!f) return "sheet: число вписано руками";
          if (!tOk) return "следствие: метры ленты";
          const mm = /^=\(D\d+\*([\d.]+)\)\+\(H\d+\*([\d.]+)\)$/.exec(f);
          if (!mm) return /\*2$|\*1\.5$/.test(f) ? "подкладка: множитель" : "другая форма формулы";
          return `края по высоте: лист ${mm[1]}`;
        });
      }
    }

    // run P: default prices
    const bp = build(g, false);
    if (bp.pos.items.length) {
      const rp = suggestLines({ positions: [bp.pos] }, catalog).positions[0];
      for (const m of bp.map) {
        if (!m.unit || !m.kind.startsWith("curtain")) continue;
        const ls = rp.lines.filter((l) => l.item === m.item);
        const pairs: [string, Row | undefined, SmartLine | undefined][] = [
          ["price.fabric", m.unit.a, ls.find((l) => l.kind === "fabric")],
          ["price.work", m.unit.rows.find((x) => x.label === "Darbs"), ls.find((l) => l.kind === "work")],
          ["price.tape", m.unit.rows.find((x) => x.label === "Lenta"), ls.find((l) => l.kind === "tape")],
          ["price.hooks", m.unit.rows.find((x) => x.label === "Furnitūra"), ls.find((l) => l.kind === "hooks")],
        ];
        for (const [k, sr, ml] of pairs) {
          if (!sr?.price || !ml) continue;
          const recent = (s.date ?? "") >= "2026-09-01";
          for (const key of [k, ...(recent ? [k + "_since_2026-09"] : [])]) {
            const ps = pst(key);
            ps.n++;
            const eff = sr.price * (1 - (sr.disc ?? 0));
            const mine = (ml.price / 100) * (1 - ml.discountPct / 100);
            if (Math.abs(eff - mine) < 0.005) { ps.exact++; ps.near++; }
            else { if (Math.abs(eff - mine) <= 1) ps.near++; const c = ml.needs === "price" ? "нет цены в каталоге" : "другая цена"; ps.causes[c] = (ps.causes[c] ?? 0) + 1; if (ps.list.length < 3000) ps.list.push(`${s.name}!I${sr.row} ${m.unit.a.veids}: mine ${mine} sheet ${eff}`); }
          }
        }
      }
    }
  }
  // delivery by address
  const d17 = Number(s.D17);
  if (s.D7 && Number.isFinite(d17) && d17 > 0) {
    const z = zoneOf(s.D7);
    if (z === "riga" || z === "near") {
      const recent = (s.date ?? "") >= "2026-09-01";
      check(recent ? "delivery.zone_since_2026-09" : "delivery.zone_before_2026-09", z === "riga" ? 20 : 30, d17, 0, `${s.name}!D17 (${s.D7})`, () => `зона ${z}, лист ${d17}`);
    }
  }
  if (sheetOk && s.K12 !== null && !BAD_SHEETS.has(s.si) && rec.groups) {
    const dv = Number.isFinite(d17) ? d17 : 0;
    const usesD17 = /D17/.test(s.K12f);
    rec.total = { mine: sheetMine / 100 + (usesD17 ? dv : 0), sheet: s.K12 };
    check("sheet.total", rec.total.mine, rec.total.sheet, 1, `${s.name}!K12`, () => "см. группы");
  }
  perSheet.push(rec);
}

// ------------------------------------------------------------------ report

const pct = (a: number, n: number) => (n ? `${Math.round((a / n) * 1000) / 10}%` : "—");
const tableOf = (S: Record<string, Stat>, nearLabel: (k: string) => string) =>
  Object.entries(S).sort(([a], [b]) => a.localeCompare(b)).map(([k, s]) => {
    const causes = Object.entries(s.causes).sort((a, b) => b[1] - a[1]).map(([c, n]) => `${c} ${n}`).join("; ");
    return `| ${k} | ${s.n} | ${s.exact} (${pct(s.exact, s.n)}) | ${s.near} (${pct(s.near, s.n)}) ${nearLabel(k)} | ${causes} |`;
  }).join("\n");
const near = (k: string) => (/sum|total|montage|price|delivery/.test(k) ? "±1 €" : /hooks/.test(k) ? "±0.5 шт" : "±0.1 м");
console.log("| правило | n | точно | близко | причины расхождений |\n|---|---|---|---|---|");
console.log(tableOf(stats, near));
console.log("\nЦены по умолчанию (run P, эффективная цена = цена × (1 − скидка)):\n| правило | n | точно | ±1 € | причины |\n|---|---|---|---|---|");
console.log(tableOf(priceStats, () => ""));
const withGroups = perSheet.filter((p) => p.groups);
const allExact = withGroups.filter((p) => p.groupsExact === p.groups).length;
const allNear = withGroups.filter((p) => p.groupsNear === p.groups).length;
console.log(`\nЛистов с группами: ${withGroups.length}; все группы точно до цента: ${allExact} (${pct(allExact, withGroups.length)}); все группы ±1 €: ${allNear} (${pct(allNear, withGroups.length)})`);
if (listRule) for (const l of (stats[listRule] ?? priceStats[listRule])?.list ?? []) console.log(l);
if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify({ stats, priceStats, perSheet }, null, 1));
