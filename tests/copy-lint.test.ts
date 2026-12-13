/**
 * П10: self-test линта текстов (scripts/lint-copy.mjs, 03-spec §11.4) и словаря терминов (lib/copy/terms.ts).
 */
import { describe, it, expect } from "vitest";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { TERMS, TIP_RU_MAX, TIP_LV_MAX, tipDictionary, termLabel, termTip, numLabel } from "@/lib/copy/terms";
import { tipText } from "@/components/ui/info-tip";

const lint = (await import(/* @vite-ignore */ pathToFileURL(resolve(__dirname, "../scripts/lint-copy.mjs")).href)) as {
  lintSource: (file: string, src: string) => { line: number; rule: string; msg: string }[];
  lintRetiredApprovalJson: (file: string, src: string) => { line: number; rule: string; msg: string }[];
  retiredApprovalHit: (text: string) => string | null;
};
const OWNER = "src/components/today/x.tsx";
const rules = (src: string, file = OWNER) => lint.lintSource(file, src).map((v) => v.rule);
const wrap = (jsx: string) => `export const X = () => (\n  <div>\n    ${jsx}\n  </div>\n);\n`;

describe("lint-copy", () => {
  it("кнопка: 24 знака проходят, 25 нет", () => {
    expect(rules(wrap(`<Button>${"а".repeat(24)}</Button>`))).toEqual([]);
    expect(rules(wrap(`<Button>${"а".repeat(25)}</Button>`))).toContain("button-len");
    expect(rules(wrap(`<a className="btn btn-primary" href="/">${"б".repeat(30)}</a>`))).toContain("button-len");
  });
  it("строка на экране ≤90, заголовок ≤40", () => {
    expect(rules(wrap(`<p>${"слово ".repeat(14).trim()}</p>`))).toEqual([]);
    expect(rules(wrap(`<p>${"слово ".repeat(16).trim()}</p>`))).toContain("line-len");
    expect(rules(wrap(`<h2>${"Очень длинный заголовок ".repeat(2)}</h2>`))).toContain("heading-len");
  });
  it("«?»: ≤240", () => {
    expect(rules(wrap(`<InfoTip text="${"а ".repeat(120).trim()}" />`))).toEqual([]);
    expect(rules(wrap(`<InfoTip text="${"а ".repeat(130).trim()}" />`))).toContain("tip-len");
  });
  it("жаргон у владельца ловится, у не-владельческих файлов нет", () => {
    for (const w of ["CTR", "Лаборатория", "гипотеза", "апрув", "Джарвис", "лид", "Оба", "Нужно ваше действие", "Нужно ваше решение", "ROAS", "LTV", "Cash/Accrual", "токен"]) {
      expect(rules(wrap(`<span>Показать ${w} сегодня</span>`)), w).toContain("jargon");
    }
    expect(rules(wrap(`<span>Лидер продаж, обе стороны</span>`))).toEqual([]);
    expect(rules(wrap(`<span>CTR</span>`), "src/lib/ads/other.tsx")).toEqual([]);
  });
  it("имена переменных окружения на экране", () => {
    expect(rules(wrap(`<code>META_ADS_ACCESS_TOKEN</code>`))).toContain("env-name");
    expect(rules(wrap(`<span>Слово</span>`))).toEqual([]);
    expect(rules(wrap(`<span title="Задайте TELEGRAM_BOT_TOKEN">Ок</span>`))).toContain("env-name");
  });
  it("uppercase и text-[Npx]", () => {
    expect(rules(wrap(`<span className="uppercase tracking-wide">Тест</span>`))).toContain("uppercase");
    expect(rules(wrap(`<span className="text-[11px] text-ink">Тест</span>`))).toContain("text-px");
    expect(rules(wrap(`<span className="text-small normal-case">Тест</span>`))).toEqual([]);
  });
  it("тост ≤6 слов; пункт меню ≤16", () => {
    expect(rules(`toast.success("Счёт отправлен");`, "src/x.ts")).toEqual([]);
    expect(rules(`toast.success("Счёт успешно отправлен клиенту на почту сегодня");`, "src/x.ts")).toContain("toast-len");
    expect(rules(`{ label: "Сегодня" }`, "src/components/nav-config.ts")).toEqual([]);
    expect(rules(`{ label: "Заказы и сделки · HomeStory" }`, "src/components/nav-config.ts")).toContain("menu-len");
  });
  it("исключения: allow, off/on, disable-file; комментарии не проверяются", () => {
    expect(rules(wrap(`{/* lint-copy-allow */}\n    <span>CTR</span>`))).toEqual([]);
    expect(rules(wrap(`{/* lint-copy-off */}\n    <code>META_ADS_ACCESS_TOKEN</code>\n    {/* lint-copy-on */}`))).toEqual([]);
    expect(rules(`// lint-copy-disable-file\n` + wrap(`<span>CTR</span>`))).toEqual([]);
    expect(rules(wrap(`{/* CTR, ROAS в комментарии */}\n    <span>Ок</span>`))).toEqual([]);
  });
  it("номер строки совпадает", () => {
    const v = lint.lintSource(OWNER, wrap(`<span>Ок</span>\n    <span>Тут CTR</span>`));
    expect(v[0].line).toBe(4);
  });
});

describe("lint-copy: one approval verb in content (redesign 13.12)", () => {
  const CONTENT = "src/app/(app)/content/plan/x.tsx";
  it("«Утвердить», «утверждена», «На согласование» in content code are errors; «утверждение» (a claim) is not", () => {
    expect(rules(wrap(`<button className="btn-primary">Утвердить план</button>`), CONTENT)).toContain("approval-word");
    expect(rules(`const s = "Версия утверждена";`, "src/lib/content/x.ts")).toContain("approval-word");
    expect(rules(`const s = "На согласование";`, "src/components/content/x.tsx")).toContain("approval-word");
    expect(rules(`const s = "утверждение без подтверждения";`, "src/lib/content/x.ts")).not.toContain("approval-word");
    expect(rules(wrap(`<button className="btn-primary">Одобрить план</button>`), CONTENT)).not.toContain("approval-word");
    // other sections keep their words (quotes, orders)
    expect(rules(`const s = "КП на утверждение";`, "src/components/quote/x.tsx")).not.toContain("approval-word");
  });
  it("the RU messages of content and decisions carry none of the retired words", async () => {
    const { readFileSync } = await import("node:fs");
    for (const f of ["src/messages/ru/content.json", "src/messages/ru/decisions.json"]) expect(lint.lintRetiredApprovalJson(f, readFileSync(f, "utf8"))).toEqual([]);
    expect(lint.lintRetiredApprovalJson("src/messages/ru/content.json", '{\n  "a.b": "План утверждён"\n}\n').map((v) => v.line)).toEqual([2]);
  });
  it("round 2: the old words of the section are errors too («Создать план идей», «Сделать материал», «Фото-пост», «На проверке»…)", () => {
    for (const old of ["Создать план идей", "Сделать материал", "Фото-пост", "На проверке", "Сухой прогон", "Лидер плана", "загрузить здесь (запасной путь)", "Лента 4:5"]) {
      expect(rules(`const s = "${old}";`, "src/components/content/x.tsx"), old).toContain("approval-word");
      expect(lint.retiredApprovalHit(old), old).toBeTruthy();
    }
    for (const ok of ["Предложить идеи на неделю", "Сделать пост", "Фото", "Ждёт одобрения", "Для ленты, 4:5", "Загрузить с компьютера"]) expect(lint.retiredApprovalHit(ok), ok).toBeNull();
  });
});

describe("terms", () => {
  const keys = Object.keys(TERMS) as (keyof typeof TERMS)[];
  it("76 терминов глоссария, у каждого RU и LV", () => {
    expect(keys.length).toBe(76);
    for (const k of keys) {
      expect(TERMS[k].ru, k).toBeTruthy(); expect(TERMS[k].lv, k).toBeTruthy();
      expect(TERMS[k].tipRu.length, k).toBeLessThanOrEqual(TIP_RU_MAX);
      expect(TERMS[k].tipLv.length, k).toBeLessThanOrEqual(TIP_LV_MAX);
    }
  });
  it("LV без кириллицы (кроме имён собственных не бывает)", () => {
    for (const k of keys) expect(/[А-Яа-яЁё]/.test(TERMS[k].lv + TERMS[k].tipLv), k).toBe(false);
  });
  it("InfoTip находит подсказки по id (term.* и num.*)", () => {
    expect(tipText("term.ctr")).toBe(TERMS.ctr.tipRu);
    expect(tipText("num.received")?.length).toBeGreaterThan(10);
    expect(tipDictionary("lv")["term.cpl"]).toBe(TERMS.cpl.tipLv);
    expect(termLabel("cpl")).toBe("Цена заявки");
    expect(termLabel("cpl", "lv")).toBe("Pieteikuma cena");
    expect(termLabel("lead")).toBe("Заявка");
    expect(numLabel("adSpend")).toBe("Потрачено на рекламу");
  });
});
