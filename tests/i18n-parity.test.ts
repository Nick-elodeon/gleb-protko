/** П10 (волна 2): словари i18n (03-spec §9): паритет ключей и параметров ru ↔ lv, нет кириллицы в lv, ключи в коде и в словаре совпадают, список LV на вычитку актуален. */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
// @ts-expect-error: .mjs без типов
import { ROOT, SECTIONS, CY, loadMessages, placeholders, icuProblems, usedKeys, lvReviewList, DYNAMIC_PREFIXES } from "../scripts/i18n-lib.mjs";
import { format } from "@/i18n/core";

const { ru, lv, dup } = loadMessages() as { ru: Record<string, string>; lv: Record<string, string>; dup: string[] };

describe("словари: структура", () => {
  it("есть пара файлов ru/lv на каждый раздел, это плоские словари со строками", () => {
    for (const lang of ["ru", "lv"]) for (const s of SECTIONS as string[]) {
      const p = path.join(ROOT, "src/messages", lang, `${s}.json`);
      expect(fs.existsSync(p), p).toBe(true);
      const d = JSON.parse(fs.readFileSync(p, "utf8")) as Record<string, unknown>;
      for (const [k, v] of Object.entries(d)) { expect(typeof v, `${lang}/${s}: ${k}`).toBe("string"); expect(k.split(".").length, `ключ ${k}: раздел.экран.элемент`).toBeGreaterThanOrEqual(2); }
    }
  });
  it("ключ живёт ровно в одном файле, а файл — в своём разделе", () => {
    expect(dup).toEqual([]);
    for (const lang of ["ru", "lv"]) for (const s of SECTIONS as string[]) {
      const d = JSON.parse(fs.readFileSync(path.join(ROOT, "src/messages", lang, `${s}.json`), "utf8")) as Record<string, string>;
      for (const k of Object.keys(d)) expect(k.startsWith(`${s}.`) || s === "common" || /^(common|nav|shell|today|decisions|autopilot|bot|clients|orders|tasks|bookings)\./.test(k), `${s}: ${k}`).toBe(true);
    }
  });
  it("строки целые: скобки закрыты, у plural есть other, в ru нет пустых", () => {
    for (const [k, v] of Object.entries(ru)) { expect(v.length, k).toBeGreaterThan(0); expect(icuProblems(v), k).toBeNull(); }
    for (const [k, v] of Object.entries(lv)) { expect(v.length, k).toBeGreaterThan(0); expect(icuProblems(v), k).toBeNull(); }
  });
});

describe("паритет ru ↔ lv", () => {
  it("в lv нет ключей, которых нет в ru; параметры совпадают с ru", () => {
    for (const [k, v] of Object.entries(lv)) {
      expect(k in ru, `${k} есть в lv, нет в ru`).toBe(true);
      expect(placeholders(v), `${k}: параметры`).toEqual(placeholders(ru[k]));
    }
  });
  it("в lv нет кириллицы", () => {
    for (const [k, v] of Object.entries(lv)) expect(CY.test(v), `${k}: ${v}`).toBe(false);
  });
  it("любую строку можно подставить в обоих языках без пропусков", () => {
    for (const [k, v] of Object.entries(ru)) {
      const params = Object.fromEntries((placeholders(v) as string[]).map((n, i) => [n, i + 1]));
      for (const loc of ["ru", "lv"] as const) { const out = format(loc === "ru" ? v : lv[k] ?? v, loc, params); expect(out, `${loc}:${k}`).not.toMatch(/\{\w+\}/); expect(out.trim().length, `${loc}:${k}`).toBeGreaterThan(0); }
    }
  });
});

describe("ключи в коде и словарь", () => {
  const used = usedKeys() as Map<string, Set<string>> & { candidates: Map<string, Set<string>> };
  it("каждый ключ, который просит код, есть в ru", () => {
    const miss = [...used.keys()].filter((k) => !(k in ru)).map((k) => `${k} (${[...used.get(k)!][0]})`);
    expect(miss).toEqual([]);
  });
  it("в ru нет ключей, которые никто не просит", () => {
    const orphan = Object.keys(ru).filter((k) => !used.has(k) && !used.candidates.has(k) && !(DYNAMIC_PREFIXES as string[]).some((p) => k.startsWith(p)));
    expect(orphan).toEqual([]);
  });
});

describe("список LV на вычитку", () => {
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, "src/messages/lv-review.json"), "utf8")) as { draft: Record<string, string>; missing: string[]; counts: Record<string, number> };
  it("совпадает с тем, чего нет в lv (там показывается RU) и что есть как черновик", () => {
    const fresh = lvReviewList(ROOT, file.draft) as typeof file;
    expect(file.missing).toEqual(fresh.missing);
    expect(Object.keys(file.draft).sort()).toEqual(Object.keys(fresh.draft).sort());
    expect(file.counts).toEqual(fresh.counts);
  });
  it("ключ без LV не оставляет пустого места: берётся RU", async () => {
    const { tr } = await import("@/i18n/core");
    for (const k of file.missing.slice(0, 200)) expect(tr("lv", k, Object.fromEntries((placeholders(ru[k]) as string[]).map((n) => [n, 1]))).length, k).toBeGreaterThan(0);
  });
});
