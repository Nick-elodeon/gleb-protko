/** W3-fx п.6: у каждой миграции из журнала есть снапшот, цепочка id → prevId цела, последний снапшот знает колонки 0027 (иначе drizzle-kit generate пересоздаст их). */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";

type Snap = { id: string; prevId: string; tables: Record<string, { columns: Record<string, unknown> }> };
const journal = JSON.parse(readFileSync("drizzle/meta/_journal.json", "utf8")) as { entries: { idx: number; tag: string }[] };
const snap = (idx: number) => JSON.parse(readFileSync(`drizzle/meta/${String(idx).padStart(4, "0")}_snapshot.json`, "utf8")) as Snap;

describe("снапшоты drizzle", () => {
  it("снапшот на каждую миграцию журнала, цепочка prevId не рвётся", () => {
    for (const e of journal.entries) expect(existsSync(`drizzle/meta/${String(e.idx).padStart(4, "0")}_snapshot.json`), e.tag).toBe(true);
    for (const e of journal.entries.slice(1)) expect(snap(e.idx).prevId, e.tag).toBe(snap(e.idx - 1).id);
  });
  it("последний снапшот содержит колонки 0027 (PIN и отписка)", () => {
    const last = snap(journal.entries[journal.entries.length - 1].idx);
    for (const c of ["tg_pin_hash", "tg_pin_set_at", "tg_pin_verified_at", "tg_pin_fails", "tg_pin_locked_until"]) expect(last.tables["public.users"].columns, c).toHaveProperty(c);
    for (const c of ["unsubscribed_at", "unsubscribed_via"]) expect(last.tables["public.contacts"].columns, c).toHaveProperty(c);
  });
});
