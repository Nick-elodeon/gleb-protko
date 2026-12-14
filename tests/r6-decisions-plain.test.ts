/**
 * Round 6 (14.12): the data-retention card and «Пороги одобрения» in plain words — «Решение требует кода, если включена 2FA»,
 * «отчёт №1», «72 позиции», «КП выше, €» → «Нужен код подтверждения из приложения», «Отчёт», «72 записи», «Коммерческое
 * предложение дороже, €». Old stored cards are rewritten on the way to the screen; lint-copy keeps the words out.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { plainTitle, plainPreview } from "@/lib/decisions/plain-title";
import { t } from "@/i18n";
// @ts-expect-error — plain ESM script without types
import { decisionsPlainHit, lintRetiredApprovalJson, lintSource } from "../scripts/lint-copy.mjs";

describe("stored texts of a card in plain words", () => {
  it("the old retention card", () => {
    expect(plainTitle("Хранение данных: к удалению 72 позиции (отчёт №1)")).toBe("Хранение данных: к удалению 72 записи");
    expect(plainTitle("Решение требует кода, если включена 2FA.")).toBe("Нужен код подтверждения из приложения.");
    expect(plainTitle("Решение подтверждается кодом из приложения, если вход с кодом включён.")).toBe("Нужен код подтверждения из приложения.");
    expect(plainTitle("к удалению 1 позиция, 5 позиций, 21 позиция")).toBe("к удалению 1 запись, 5 записей, 21 запись");
    expect(plainTitle("Откройте отчёт №3")).toBe("Откройте отчёт");
  });
  it("«КП» becomes «коммерческое предложение»", () => {
    expect(plainTitle("Скидка попадёт в КП.")).toBe("Скидка попадёт в коммерческом предложении.");
    expect(plainTitle("Отправить КП №7 клиенту")).toBe("Отправить коммерческое предложение №7 клиенту");
    expect(plainTitle("КПП Рига")).toBe("КПП Рига");
  });
  it("preview text and rows too", () => {
    expect(plainPreview({ text: "Решение требует кода, если включена 2FA", rows: [["Всего", "72 позиции"]] })).toEqual({ text: "Нужен код подтверждения из приложения.", rows: [["Всего", "72 записи"]] });
  });
  it("the new retention card says it plainly at the source", () => {
    const src = readFileSync("src/lib/data/retention.ts", "utf8");
    expect(src).not.toMatch(/отчёт №|"позиция"|2FA/);
    expect(src).toMatch(/Нужен код подтверждения из приложения/);
  });
  it("the thresholds form", () => {
    expect(t("decisions.policyForm.kpVyshe")).toBe("Коммерческое предложение дороже, €");
  });
});

describe("lint-copy bans «2FA», «КП», «отчёт №» in the decisions texts", () => {
  it("hits", () => {
    expect(decisionsPlainHit("Решение требует кода, если включена 2FA")).toMatch(/2FA/);
    expect(decisionsPlainHit("КП выше, €")).toMatch(/КП/);
    expect(decisionsPlainHit("отчёт №1")).toMatch(/отчёт №/);
    expect(decisionsPlainHit("КПП и 2FAX")).toBeNull();
  });
  it("in the RU decisions file and in the decisions code; not in other files", () => {
    expect(lintRetiredApprovalJson("src/messages/ru/decisions.json", '{\n  "a.b": "КП выше, €"\n}')).toHaveLength(1);
    expect(lintRetiredApprovalJson("src/messages/ru/today.json", '{\n  "a.b": "КП {number}"\n}')).toHaveLength(0);
    expect(lintSource("src/components/approvals/x.tsx", 'export const A = () => <p>Нужна 2FA</p>;\n').some((v: { rule: string }) => v.rule === "approval-word")).toBe(true);
    expect(lintSource("src/lib/approvals/x.ts", 'export const a = "Отправить КП";\n').length).toBeGreaterThan(0);
  });
  it("the RU decisions file is clean", () => {
    expect(lintRetiredApprovalJson("src/messages/ru/decisions.json", readFileSync("src/messages/ru/decisions.json", "utf8"))).toEqual([]);
  });
});
