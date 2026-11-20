/** П10 (волна 2): ратчет кириллицы (03-spec §9): число русских строковых литералов в `src/` (кроме `src/messages/`) только убывает. */
import { describe, expect, it } from "vitest";
// @ts-expect-error: .mjs без типов
import { cyrillicCounts } from "../scripts/i18n-lib.mjs";
// @ts-expect-error: .mjs без типов
import { compare, readBaseline } from "../scripts/cyrillic-baseline.mjs";

describe("ратчет кириллицы", () => {
  const cur = cyrillicCounts() as { total: number; files: Record<string, number> };
  const base = readBaseline() as { total: number; files: Record<string, number> };
  const { grew, shrunk } = compare(cur, base) as { grew: { file: string; was: number; now: number }[]; shrunk: { file: string; was: number; now: number }[] };

  it("не выросло ни в одном файле, новых файлов с русскими литералами нет (новый текст — в src/messages, через t())", () => {
    expect(grew.map((g) => `${g.file}: ${g.was} → ${g.now}`)).toEqual([]);
    expect(cur.total).toBeLessThanOrEqual(base.total);
  });
  it("улучшение зафиксировано: node scripts/cyrillic-baseline.mjs --write", () => {
    expect(shrunk.map((g) => `${g.file}: ${g.was} → ${g.now}`)).toEqual([]);
    expect(cur.total).toBe(base.total);
  });
  it("экраны, вынесенные в словари, без русских литералов: оболочка, меню, журнал ИИ, карточка решения и лента", () => {
    const left = Object.keys(cur.files).filter((f) => /^src\/(components\/(shell|approvals|autopilot)\/|components\/nav|app\/\(app\)\/(autopilot|decisions)\/)/.test(f));
    expect(left).toEqual([]);
  });
});
