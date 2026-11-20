import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
// @ts-expect-error: .mjs без типов
import { placeholders } from "../scripts/i18n-lib.mjs";

/** Приоритетные разделы: в LV переведено всё, параметры те же, подписи кнопок/вкладок/меню влезают (RU + 30 %). */
const SECTIONS = ["common", "nav", "shell", "today", "decisions", "autopilot", "bot", "clients", "orders", "tasks", "bookings"];
const dir = (l: string, s: string) => JSON.parse(fs.readFileSync(path.join(__dirname, "../src/messages", l, `${s}.json`), "utf8")) as Record<string, string>;
const isMenu = (k: string, a: string) => (k.startsWith("nav.") && a.length <= 24) || k.startsWith("bot.btn.");
const lim = (n: number, f: number, s: number) => Math.max(Math.ceil(n * f), n + s);

describe("lv-coverage", () => {
  for (const s of SECTIONS) {
    const ru = dir("ru", s), lv = dir("lv", s);
    it(`${s}: все ключи переведены, не пустые`, () => {
      expect(Object.keys(ru).filter((k) => !(k in lv))).toEqual([]);
      expect(Object.keys(lv).filter((k) => !(k in ru))).toEqual([]);
      expect(Object.keys(lv).filter((k) => !lv[k].trim())).toEqual([]);
    });
    it(`${s}: параметры LV = RU`, () => {
      expect(Object.keys(ru).filter((k) => placeholders(lv[k] ?? "").join() !== placeholders(ru[k]).join())).toEqual([]);
    });
    it(`${s}: подписи кнопок, вкладок и меню помещаются`, () => {
      const bad: string[] = [];
      for (const k in ru) {
        const a = ru[k].trim(), b = (lv[k] ?? "").trim();
        if (/plural|\{/.test(a) && !isMenu(k, a)) continue;
        if (isMenu(k, a)) { if (b.length > lim(a.length, 1.3, 5)) bad.push(k); }
        else if (a.length <= 24 && !/[.!?:]$/.test(a) && b.length > lim(a.length, 1.6, 8)) bad.push(k);
      }
      expect(bad).toEqual([]);
    });
  }
});
